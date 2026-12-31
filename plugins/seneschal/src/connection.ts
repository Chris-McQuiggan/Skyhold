/**
 * Keeps the panel connected to Seneschal, and Seneschal up to date with what voice can do here.
 * A lost connection is made again with a growing wait. What only a person can put right is not
 * tried again: another certificate, a revoked pairing, versions that do not fit
 * (docs/plugins/seneschal.md, Failure behaviour). What the panel can show is said on connecting,
 * so when that changes the connection is made again at once.
 */
import {
	hubReasons,
	type HealthReason,
	type PluginContext,
	type ProbeCode,
	type VoiceState,
} from "@skyhold/sdk";
import { SecureSocketError } from "@skyhold/sdk/secure-socket";
import type { Answer } from "./action";
import { updatesFor } from "./offer";
import type { Settings } from "./settings";
import {
	openSurface,
	PROTOCOLS,
	REFUSED,
	SurfaceError,
	type Hello,
	type Named,
	type Surface,
} from "./surface";
import { reason } from "./text";

const SENESCHAL = "Seneschal";

export interface Times {
	/** The wait before connecting again, by attempt. */
	backoff: (attempt: number) => number;
	/**
	 * The least time between two rounds of updates: up to four each, where Seneschal takes ten a
	 * second.
	 */
	betweenUpdatesMs: number;
	/** Seneschal waits 5 s for an answer. What takes longer is answered, and goes on. */
	answerWithinMs: number;
}

export const TIMES: Times = {
	backoff: (attempt) => Math.min(60_000, 1000 * 2 ** attempt),
	betweenUpdatesMs: 500,
	answerWithinMs: 4000,
};

/** Why connecting failed: in words, by kind, and whether only a person can put it right. */
export interface Problem {
	code: ProbeCode;
	why: HealthReason;
	final?: true;
}

export function problemOf(error: unknown): Problem {
	if (error instanceof SecureSocketError)
		switch (error.problem) {
			case "certificate":
				return {
					code: "certificate",
					why: reason("otherCertificate"),
					final: true,
				};
			case "refused":
				return error.status === 401
					? { code: "auth", why: reason("revoked"), final: true }
					: {
							code: "error",
							why: reason("unexpected", { detail: `HTTP ${error.status}` }),
						};
			case "timeout":
			case "unreachable":
				return { code: error.problem, why: hubReasons.unavailable(SENESCHAL) };
		}
	if (error instanceof SurfaceError) {
		if (error.code === REFUSED.version && Array.isArray(error.data?.protocols))
			return {
				code: "invalid",
				why: versionReason(error.data.protocols.map(String)),
				final: true,
			};
		if (error.code === REFUSED.connected)
			return { code: "error", why: reason("alreadyConnected") };
		return {
			code: "error",
			why: reason("unexpected", { detail: error.message.slice(0, 120) }),
		};
	}
	return { code: "unreachable", why: hubReasons.unavailable(SENESCHAL) };
}

/** Which of the two has to be updated: the one whose newest version is the older. */
function versionReason(theirs: string[]): HealthReason {
	const order = new Intl.Collator("en", { numeric: true }).compare;
	const newest = (versions: string[]) =>
		[...versions].sort(order).at(-1) ?? "?";
	const versions = { theirs: newest(theirs), ours: newest(PROTOCOLS) };
	return reason(
		order(versions.theirs, versions.ours) > 0
			? "updateSkyhold"
			: "updateSeneschal",
		versions,
	);
}

export interface ConnectionOptions {
	ctx: Pick<PluginContext, "health" | "log">;
	settings: Settings;
	token: string;
	/** Who this display is and what it can do, as it is now. */
	hello: () => Hello;
	times: Times;
	/** What voice can do here now. */
	state: () => VoiceState;
	/** Carry out a request of Seneschal's, for the person who asked if it says who that was. */
	invoke: (
		command: string,
		args: Record<string, unknown>,
		person?: string,
	) => Promise<Answer>;
	/** Carry out what was offered. */
	accept: (offer: string) => Promise<Answer>;
	/** It is connected: say how it is. */
	well: () => void;
	/** Seneschal says something that needs no answer. */
	notice: (method: string, params: Record<string, unknown>) => void;
	/** The connection is gone, and with it whatever was going on. */
	gone: () => void;
}

/** One connection, and what Seneschal was told on it. */
interface Session {
	surface: Surface;
	hello: string;
	seq: number;
	told: Map<string, string>;
}

export class Connection {
	private session: Session | null = null;
	private attempt = 0;
	private retry: ReturnType<typeof setTimeout> | undefined;
	private stopped = false;
	/** The connection is being closed only to be made again. */
	private renewing = false;
	/** Something may have changed since the last round of updates, and a round is under way. */
	private changed = false;
	private telling = false;

	constructor(private readonly o: ConnectionOptions) {}

	async connect(): Promise<void> {
		if (this.stopped) return;
		const { ctx, settings, token, invoke, accept, notice } = this.o;
		const hello = this.o.hello();
		let surface: Surface;
		try {
			surface = await openSurface({
				settings,
				token,
				hello,
				requests: {
					"command.invoke": ({ command, arguments: args, person }) =>
						invoke(
							String(command),
							(args ?? {}) as Record<string, unknown>,
							(person as Named | null | undefined)?.id,
						),
					"offer.accept": ({ id }) => accept(String(id)),
				},
				onNotice: notice,
				onClose: (why) => this.lost(why),
			});
		} catch (error) {
			if (this.stopped) return;
			const { why, final } = problemOf(error);
			ctx.health(final ? "down" : "degraded", why);
			if (!final) this.again();
			return;
		}
		if (this.stopped) return surface.close();
		this.attempt = 0;
		this.session = {
			surface,
			hello: JSON.stringify(hello),
			seq: 0,
			told: new Map(),
		};
		this.o.well();
		ctx.log("info", "Connected to Seneschal", {
			version: String(surface.welcome.core).slice(0, 40),
		});
		// Where the panel is, as it says again whenever that changes.
		notice("display.place", surface.welcome.place ?? {});
		this.tell();
	}

	/** What voice can do here may have changed: tell Seneschal, if it has. */
	tell(): void {
		const { session } = this;
		if (session && session.hello !== JSON.stringify(this.o.hello())) {
			this.renewing = true;
			return session.surface.close();
		}
		this.changed = true;
		if (!this.telling) void this.tellAll();
	}

	/** Ask Seneschal for something, as somebody at the panel wants it. */
	async request(method: string, params: object): Promise<unknown> {
		if (!this.session) throw new Error("Seneschal is not connected");
		return this.session.surface.request(method, params);
	}

	stop(): void {
		this.stopped = true;
		clearTimeout(this.retry);
		this.session?.surface.close();
		this.session = null;
	}

	private lost(why: string): void {
		this.session = null;
		if (this.stopped) return;
		// Before its health: what is published after that would count as new.
		this.o.gone();
		if (this.renewing) {
			this.renewing = false;
			return void this.connect();
		}
		this.o.ctx.log("info", "The connection to Seneschal ended", { why });
		this.o.ctx.health("degraded", hubReasons.reconnecting(SENESCHAL));
		this.again();
	}

	private again(): void {
		this.retry = setTimeout(
			() => void this.connect(),
			this.o.times.backoff(this.attempt++),
		);
	}

	private async tellAll(): Promise<void> {
		this.telling = true;
		while (this.changed && this.session) {
			this.changed = false;
			await this.tellOnce(this.session);
			await new Promise((done) =>
				setTimeout(done, this.o.times.betweenUpdatesMs),
			);
		}
		this.telling = false;
	}

	/** Send each update that is not what Seneschal has already. */
	private async tellOnce(session: Session): Promise<void> {
		for (const [method, params] of Object.entries(updatesFor(this.o.state()))) {
			const text = JSON.stringify(params);
			if (session.told.get(method) === text) continue;
			try {
				await session.surface.request(method, {
					seq: ++session.seq,
					...params,
				});
				session.told.set(method, text);
			} catch (error) {
				// Told again after the next change, or once connected again.
				if (this.session === session)
					this.o.ctx.log("warn", "Seneschal did not take an update", {
						method,
						error: (error as Error).message,
					});
				return;
			}
		}
	}
}
