import { randomBytes } from "node:crypto";
import type { SignInResult } from "@skyhold/core";
import { pluginScope } from "../../credentials/resolve";
import { AdminError } from "../errors";
import {
	afterCredentialChange,
	credentialError,
	currentConfig,
	INSTANCE,
	isHidden,
	NONE,
	obj,
	savedSettings,
	shownInstances,
	type OperationDeps,
	type OperationTable,
	type OpContext,
} from "./common";

/** A Quick Connect sign-in waiting for approval: held here, never sent to the browser. */
interface PendingSignIn {
	instanceId: string;
	pluginId: string;
	/** The plugin's secret for polling (for Jellyfin, the Quick Connect secret). */
	state: string;
	settings: Record<string, unknown>;
	sessionId: string;
	expiresAt: number;
}

const SIGN_IN_TTL_MS = 10 * 60_000;

const MAX_PENDING_SIGN_INS = 8;

/** Plugins that sign in as a user (ADR-031), and web widgets' site data (ADR-014). */
export function signInOperations({ services }: OperationDeps) {
	const pendingSignIns = new Map<string, PendingSignIn>();
	const signInInstance = (instanceId: string) => {
		const p = currentConfig(services).plugins?.find(
			(x) => x.instanceId === instanceId,
		);
		if (!p || isHidden(services, p.plugin))
			throw new AdminError("not-found", "No such plugin instance", 404);
		const methods = services.plugins.signInMethods?.(p.plugin) ?? [];
		if (!methods.length || !services.plugins.signIn)
			throw new AdminError(
				"not-supported",
				"This plugin is not signed in from here",
				400,
			);
		if (!services.credentials)
			throw new AdminError(
				"unavailable",
				"The credential store is not available",
				503,
			);
		return { p, methods, signIn: services.plugins.signIn };
	};
	/** Store what a finished sign-in returned and restart the instance. */
	const finishSignIn = async (
		instanceId: string,
		result: Extract<SignInResult, { status: "done" }>,
		ctx: OpContext,
	) => {
		const scope = pluginScope(instanceId);
		for (const [name, value] of Object.entries(result.credentials))
			await services
				.credentials!.set(scope, name, value)
				.catch(credentialError);
		ctx.detail = `${scope} signed in`;
		return {
			status: "done" as const,
			...(result.account ? { account: result.account } : {}),
			warnings: result.warnings ?? [],
			applied: await afterCredentialChange(services, scope),
		};
	};
	const sweepSignIns = () => {
		const now = Date.now();
		for (const [id, p] of pendingSignIns)
			if (p.expiresAt <= now) pendingSignIns.delete(id);
	};

	return {
		// --- Plugin sign-in (ADR-031) ----------------------------------------------
		"signIn.status": {
			args: NONE,
			audit: false,
			run: () => {
				const stored = new Set(
					(services.credentials?.list() ?? []).map((e) => e.scope),
				);
				return {
					instances: shownInstances(
						services,
						currentConfig(services).plugins,
					).flatMap((p) => {
						const methods = services.plugins.signInMethods?.(p.plugin) ?? [];
						return methods.length
							? [
									{
										instanceId: p.instanceId,
										plugin: p.plugin,
										methods,
										signedIn: stored.has(pluginScope(p.instanceId)),
									},
								]
							: [];
					}),
				};
			},
		},
		"signIn.start": {
			args: obj(
				{
					instanceId: INSTANCE,
					method: { type: "string", enum: ["quick-connect", "password"] },
					username: { type: "string", minLength: 1, maxLength: 200 },
					password: { type: "string", minLength: 1, maxLength: 1024 },
				},
				["instanceId", "method"],
			),
			// It ends in a credential change.
			reauth: true,
			run: async (
				args: {
					instanceId: string;
					method: "quick-connect" | "password";
					username?: string;
					password?: string;
				},
				ctx,
			) => {
				const { p, methods, signIn } = signInInstance(args.instanceId);
				if (!methods.includes(args.method))
					throw new AdminError(
						"not-supported",
						"Not offered for this plugin",
						400,
					);
				const settings = savedSettings(services, p);
				if (args.method === "password") {
					if (!args.username || !args.password)
						throw new AdminError(
							"invalid-args",
							"Enter the username and password",
							400,
						);
					const r = await signIn(p.plugin, p.instanceId, {
						settings,
						action: "password",
						username: args.username,
						password: args.password,
					});
					if (r.status === "done") return finishSignIn(p.instanceId, r, ctx);
					ctx.detail = `${pluginScope(p.instanceId)} sign-in refused`;
					return r.status === "failed"
						? { status: "failed", code: r.code, message: r.message }
						: { status: "failed", code: "error", message: "Signing in failed" };
				}
				const r = await signIn(p.plugin, p.instanceId, {
					settings,
					action: "quick-connect",
				});
				if (r.status !== "code")
					return r.status === "failed"
						? { status: "failed", code: r.code, message: r.message }
						: { status: "failed", code: "error", message: "Signing in failed" };
				sweepSignIns();
				if (pendingSignIns.size >= MAX_PENDING_SIGN_INS)
					throw new AdminError("busy", "Too many sign-ins waiting", 429);
				const signInId = randomBytes(18).toString("base64url");
				const ttl = Math.min(
					SIGN_IN_TTL_MS,
					Math.max(60_000, (r.expiresInSec ?? 600) * 1000),
				);
				pendingSignIns.set(signInId, {
					instanceId: p.instanceId,
					pluginId: p.plugin,
					state: r.state,
					settings,
					sessionId: ctx.session.id,
					expiresAt: Date.now() + ttl,
				});
				ctx.detail = `${pluginScope(p.instanceId)} Quick Connect started`;
				return {
					status: "code",
					signInId,
					code: r.code,
					expiresInSec: Math.round(ttl / 1000),
				};
			},
		},
		"signIn.poll": {
			args: obj(
				{ signInId: { type: "string", pattern: "^[A-Za-z0-9_-]{24}$" } },
				["signInId"],
			),
			// Recorded only when it finishes (finishSignIn sets the detail).
			audit: false,
			run: async ({ signInId }: { signInId: string }, ctx) => {
				sweepSignIns();
				const pending = pendingSignIns.get(signInId);
				if (!pending || pending.sessionId !== ctx.session.id)
					return {
						status: "failed",
						code: "expired",
						message: "The code has expired: start again",
					};
				const { signIn } = signInInstance(pending.instanceId);
				const r = await signIn(pending.pluginId, pending.instanceId, {
					settings: pending.settings,
					action: "poll",
					state: pending.state,
				});
				if (r.status === "pending") return { status: "pending" };
				pendingSignIns.delete(signInId);
				if (r.status === "done") {
					ctx.audit = true;
					return finishSignIn(pending.instanceId, r, ctx);
				}
				return r.status === "failed"
					? { status: "failed", code: r.code, message: r.message }
					: { status: "failed", code: "error", message: "Signing in failed" };
			},
		},
		"signIn.cancel": {
			args: obj(
				{ signInId: { type: "string", pattern: "^[A-Za-z0-9_-]{24}$" } },
				["signInId"],
			),
			audit: false,
			run: ({ signInId }: { signInId: string }, ctx) => {
				const pending = pendingSignIns.get(signInId);
				if (pending?.sessionId === ctx.session.id)
					pendingSignIns.delete(signInId);
				return { cancelled: true };
			},
		},
		"signIn.signOut": {
			args: obj({ instanceId: INSTANCE }, ["instanceId"]),
			reauth: true,
			run: async ({ instanceId }: { instanceId: string }, ctx) => {
				const { p, signIn } = signInInstance(instanceId);
				const scope = pluginScope(instanceId);
				const store = services.credentials!;
				const credentials = store.scope(scope);
				// Tell the service first, so the device leaves its list; then forget the token.
				if (Object.keys(credentials).length)
					await signIn(p.plugin, instanceId, {
						settings: savedSettings(services, p),
						action: "sign-out",
						credentials,
					}).catch(() => null);
				for (const name of Object.keys(credentials))
					await store.clear(scope, name).catch(credentialError);
				ctx.detail = `${scope} signed out`;
				return { applied: await afterCredentialChange(services, scope) };
			},
		},
		// --- Web widget sign-ins (ADR-014, ADR-031) ------------------------------
		"webData.status": {
			args: NONE,
			audit: false,
			run: () => ({ instances: services.web?.instances() ?? [] }),
		},
		"webData.clear": {
			args: obj({ instanceId: INSTANCE }, ["instanceId"]),
			// Signs an account out of the hub and cannot be undone.
			reauth: true,
			run: async ({ instanceId }: { instanceId: string }, ctx) => {
				const web = services.web;
				if (!web)
					throw new AdminError(
						"not-supported",
						"Web widgets are not available on this hub",
						400,
					);
				if (!web.instances().some((i) => i.instanceId === instanceId))
					throw new AdminError(
						"not-found",
						"No web widget instance with that id",
						404,
					);
				await web.clearSiteData(instanceId);
				ctx.detail = `${instanceId} signed out and site data cleared`;
				return { cleared: true };
			},
		},
	} satisfies Partial<OperationTable>;
}
