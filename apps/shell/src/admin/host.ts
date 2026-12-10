/**
 * The admin host (ADR-031, admin remote design "Architecture"), in the shell's main process. It
 * owns sign-in, sessions, the audit log and the operations dispatcher. The admin server (a
 * separate utility process) forwards each request here with the session id from its cookie and
 * the client's address; it holds no state and never sees the password hash.
 */
import { validate, type DocumentStore, type Logger } from "@skyhold/core";
import { ConfigFile } from "../config-file";
import { parseJsonc, type HostConfig } from "../config";
import { AdminAccount, sameSecret } from "./account";
import { AuditLog } from "./audit";
import { SignInBackoff } from "./backoff";
import type { AdminSettings } from "./config";
import { diffConfig } from "./config-change";
import {
	AdminError,
	passwordChangeRequired,
	reauthRequired,
	unauthenticated,
} from "./errors";
import type { Download } from "./contract";
import { createOperations, type OpContext, type Operation } from "./operations";
import type {
	HostRequest,
	HostResponse,
	RequestContext,
	WatchTopic,
} from "./protocol";
import type { AdminServices } from "./services";
import { SessionStore, type AdminSession } from "./sessions";

export interface AdminHostOptions {
	services: AdminServices;
	documents: DocumentStore;
	settings: () => AdminSettings;
	log: Logger;
	now?: () => number;
	/** PBKDF2 iterations; lower only in tests. */
	iterations?: number;
}

const str = (v: unknown, max: number): string | null =>
	typeof v === "string" && v.length <= max ? v : null;

export class AdminHost {
	readonly account: AdminAccount;
	readonly sessions: SessionStore;
	readonly backoff: SignInBackoff;
	readonly audit: AuditLog;
	private readonly operations: Map<string, Operation>;
	private readonly now: () => number;

	constructor(private readonly o: AdminHostOptions) {
		this.now = o.now ?? Date.now;
		this.account = new AdminAccount(
			o.documents,
			() => {
				const v = o.services.env[o.settings().initialPasswordFromEnv];
				return v ? v : undefined;
			},
			{ now: this.now, ...(o.iterations ? { iterations: o.iterations } : {}) },
		);
		this.sessions = new SessionStore(
			o.settings().sessionIdleMinutes * 60_000,
			this.now,
		);
		this.backoff = new SignInBackoff(this.now);
		this.audit = new AuditLog(o.documents, this.now);
		this.operations = createOperations(o.services, {
			account: this.account,
			sessions: this.sessions,
			audit: this.audit,
			changeUsername: (next, ctx) => this.changeUsername(next, ctx),
		});
	}

	/** Operation names, for tests and the GUI. */
	operationNames(): string[] {
		return [...this.operations.keys()].sort();
	}

	/** Why the remote cannot run, or null (ADR-031 decision 1). */
	offReason(): "disabled" | "no-password" | null {
		if (!this.o.settings().enabled) return "disabled";
		if (!this.account.canSignIn) return "no-password";
		return null;
	}

	settingsChanged(): void {
		this.sessions.setIdleMinutes(this.o.settings().sessionIdleMinutes);
	}

	async handle(ctx: RequestContext, req: HostRequest): Promise<HostResponse> {
		try {
			return await this.dispatch(ctx, req);
		} catch (error) {
			if (error instanceof AdminError)
				return {
					ok: false,
					status: error.status,
					code: error.code,
					message: error.message,
					...(error.details ? { details: error.details } : {}),
					...(error.status === 401 ? { clearSession: true } : {}),
				};
			this.o.log.error("Admin request failed", {
				kind: req.kind,
				op: req.kind === "op" ? req.op : undefined,
				error,
			});
			return {
				ok: false,
				status: 500,
				code: "internal",
				message: "Something went wrong; see the log",
			};
		}
	}

	private async dispatch(
		ctx: RequestContext,
		req: HostRequest,
	): Promise<HostResponse> {
		if (req.kind === "login") return this.login(ctx, req);
		if (req.kind === "healthz") {
			const overall = this.o.services.health().overall;
			return { ok: true, result: { status: overall } };
		}
		const session = this.sessions.use(ctx.sessionId);
		if (!session) throw unauthenticated();
		switch (req.kind) {
			case "logout":
				this.sessions.revoke(session.id);
				this.record(ctx, "account.logout", "ok");
				return { ok: true, clearSession: true };
			case "session":
				return {
					ok: true,
					result: {
						username: this.o.settings().username,
						mustChangePassword: session.mustChangePassword,
						reauthValid: this.sessions.reauthValid(session),
					},
				};
			case "password":
				return this.changePassword(ctx, session, req);
			case "reauth":
				return this.reauth(ctx, session, req);
			case "op":
				return this.runOperation(ctx, session, req.op, req.args);
			case "upload":
				return this.upload(ctx, session, req.data);
			default:
				throw new AdminError("bad-request", "Unknown request", 400);
		}
	}

	private async login(
		ctx: RequestContext,
		req: Extract<HostRequest, { kind: "login" }>,
	): Promise<HostResponse> {
		const waiting = this.waiting(
			ctx,
			"Too many failed sign-ins; wait and try again",
		);
		if (waiting) {
			this.record(ctx, "account.login", "refused", "backoff");
			return waiting;
		}
		const username = str(req.username, 256) ?? "";
		const password = str(req.password, 4096) ?? "";
		const expected = this.o.settings().username;
		const result = await this.account.verify(password);
		const nameOk = sameSecret(username, expected);
		if (!nameOk || (result !== "ok" && result !== "initial")) {
			this.backoff.fail(ctx.address);
			this.o.log.warn("Admin sign-in failed", {
				address: ctx.address,
				username: username.slice(0, 64),
			});
			this.record(
				ctx,
				"account.login",
				"refused",
				`username "${username.slice(0, 64)}"`,
			);
			return {
				ok: false,
				status: 401,
				code: "wrong-credentials",
				message: "The username or password is not right",
			};
		}
		this.backoff.succeed(ctx.address);
		const session = this.sessions.create(
			ctx.address,
			ctx.userAgent,
			result === "initial",
		);
		this.o.log.info("Admin signed in", { address: ctx.address });
		this.record(ctx, "account.login", "ok");
		return {
			ok: true,
			setSession: session.id,
			result: { mustChangePassword: session.mustChangePassword },
		};
	}

	private async changePassword(
		ctx: RequestContext,
		session: AdminSession,
		req: Extract<HostRequest, { kind: "password" }>,
	): Promise<HostResponse> {
		const current = str(req.current, 4096);
		const next = str(req.next, 4096);
		if (current === null || next === null)
			throw new AdminError(
				"invalid-args",
				"Enter the current and new password",
			);
		const waiting = this.waiting(
			ctx,
			"Too many wrong passwords; wait and try again",
		);
		if (waiting) return waiting;
		const result = await this.account.verify(current);
		if (result !== "ok" && result !== "initial") {
			this.backoff.fail(ctx.address);
			this.record(ctx, "account.changePassword", "refused", "wrong password");
			throw new AdminError(
				"wrong-password",
				"The current password is not right",
				403,
			);
		}
		try {
			await this.account.setPassword(next, this.o.settings().username);
		} catch (error) {
			this.record(ctx, "account.changePassword", "refused", "weak password");
			throw error;
		}
		session.mustChangePassword = false;
		this.sessions.markReauth(session);
		const others = this.sessions.revokeAll(session.id);
		this.o.log.info("Admin password changed", { signedOut: others });
		this.record(ctx, "account.changePassword", "ok", `signed out ${others}`);
		return { ok: true, result: { signedOut: others } };
	}

	private async reauth(
		ctx: RequestContext,
		session: AdminSession,
		req: Extract<HostRequest, { kind: "reauth" }>,
	): Promise<HostResponse> {
		if (session.mustChangePassword) throw passwordChangeRequired();
		const waiting = this.waiting(
			ctx,
			"Too many wrong passwords; wait and try again",
		);
		if (waiting) return waiting;
		const result = await this.account.verify(str(req.password, 4096) ?? "");
		if (result !== "ok") {
			this.backoff.fail(ctx.address);
			this.record(ctx, "account.reauth", "refused");
			throw new AdminError("wrong-password", "That password is not right", 403);
		}
		this.backoff.succeed(ctx.address);
		this.sessions.markReauth(session);
		return { ok: true };
	}

	private async runOperation(
		ctx: RequestContext,
		session: AdminSession,
		name: string,
		args: unknown,
	): Promise<HostResponse> {
		if (session.mustChangePassword) throw passwordChangeRequired();
		const op = this.operations.get(name);
		if (!op) {
			this.record(ctx, name.slice(0, 64), "refused", "unknown operation");
			throw new AdminError("unknown-operation", "No such operation", 404);
		}
		const a = (args ?? {}) as Record<string, unknown>;
		const valid = validate(op.args, a);
		if (!valid.ok) {
			this.record(ctx, name, "refused", "invalid arguments");
			throw new AdminError("invalid-args", "The request is not valid", 400, {
				problems: valid.errors.map((e) => `${e.path || "/"} ${e.message}`),
			});
		}
		const needs =
			typeof op.reauth === "function"
				? op.reauth(a, this.o.services)
				: op.reauth === true;
		if (needs && !this.sessions.reauthValid(session)) {
			this.record(ctx, name, "refused", "re-auth required");
			throw reauthRequired();
		}
		const opCtx: OpContext = {
			address: ctx.address,
			peer: ctx.peer,
			viaProxy: ctx.viaProxy,
			userAgent: ctx.userAgent,
			session,
		};
		const audit = op.audit !== false;
		try {
			const result = await op.run(a, opCtx);
			if (audit || opCtx.audit) this.record(ctx, name, "ok", opCtx.detail);
			if (result && typeof result === "object" && "download" in result)
				return { ok: true, download: (result as Download).download };
			return { ok: true, result };
		} catch (error) {
			if (audit)
				this.record(
					ctx,
					name,
					error instanceof AdminError ? "refused" : "failed",
					error instanceof AdminError ? error.code : "internal",
				);
			throw error;
		}
	}

	/** `backup.inspect`: an uploaded backup file (re-auth; ADR-031 "Restoring a backup"). */
	private async upload(
		ctx: RequestContext,
		session: AdminSession,
		data: Uint8Array,
	): Promise<HostResponse> {
		if (session.mustChangePassword) throw passwordChangeRequired();
		if (!this.sessions.reauthValid(session)) {
			this.record(ctx, "backup.inspect", "refused", "re-auth required");
			throw reauthRequired();
		}
		try {
			const result = await this.o.services.backup.inspect(data);
			this.record(ctx, "backup.inspect", "ok");
			return { ok: true, result };
		} catch (error) {
			const code = (error as { code?: string }).code ?? "invalid";
			this.record(ctx, "backup.inspect", "refused", code);
			if ((error as Error).name === "BackupError")
				throw new AdminError(
					code,
					(error as Error).message,
					code === "too-large" ? 413 : 400,
				);
			throw error;
		}
	}

	private async changeUsername(next: string, ctx: OpContext): Promise<void> {
		const file = this.o.services.configFile;
		const snap = file.read();
		let config: HostConfig = {};
		if (snap.exists) {
			try {
				config = parseJsonc(snap.text) as HostConfig;
			} catch {
				throw new AdminError(
					"invalid-config",
					"config.jsonc is not valid; fix it before changing the username",
				);
			}
		}
		const updated: HostConfig = {
			...config,
			admin: { ...config.admin, username: next },
		};
		file.write(ConfigFile.render(updated), snap.revision);
		await this.o.services.applyConfig(updated, diffConfig(config, updated));
		this.sessions.revokeAll(ctx.session.id);
	}

	/**
	 * Server-Sent Events topics: `health` (a snapshot on each change), `logs` (each new entry) and
	 * `session` (ends the stream when the session expires). Returns a stop function, or an error.
	 */
	watch(
		ctx: RequestContext,
		topics: WatchTopic[],
		emit: (topic: WatchTopic, data: unknown) => void,
		end: () => void,
	): { stop(): void } | HostResponse {
		const session = this.sessions.use(ctx.sessionId);
		if (!session)
			return {
				ok: false,
				status: 401,
				code: "not-signed-in",
				message: "Sign in first",
			};
		if (session.mustChangePassword)
			return {
				ok: false,
				status: 403,
				code: "password-change-required",
				message: "Change the initial password first",
			};
		const offs: Array<() => void> = [];
		if (topics.includes("health")) {
			let timer: ReturnType<typeof setTimeout> | null = null;
			const send = () => {
				timer = null;
				emit("health", this.o.services.health());
			};
			send();
			offs.push(
				this.o.services.onHealth(() => {
					timer ??= setTimeout(send, 1000);
				}),
			);
			offs.push(() => timer && clearTimeout(timer));
		}
		if (topics.includes("logs"))
			offs.push(this.o.services.logs.onEntry((e) => emit("logs", e)));
		// End the stream when the session ends (expiry, sign-out, revocation).
		const check = setInterval(() => {
			if (!this.sessions.use(session.id, false)) {
				stop();
				end();
			}
		}, 15_000);
		const stop = () => {
			clearInterval(check);
			for (const off of offs.splice(0)) off();
		};
		return { stop };
	}

	/** The answer while this address waits after wrong passwords; null when it may try now. */
	private waiting(ctx: RequestContext, message: string): HostResponse | null {
		const wait = this.backoff.waitMs(ctx.address);
		return wait > 0
			? {
					ok: false,
					status: 429,
					code: "too-many-attempts",
					message,
					retryAfterMs: wait,
				}
			: null;
	}

	private record(
		ctx: RequestContext,
		op: string,
		outcome: "ok" | "refused" | "failed",
		detail?: string,
	): void {
		this.audit.add({
			address: ctx.address,
			op,
			outcome,
			...(detail ? { detail } : {}),
		});
	}
}
