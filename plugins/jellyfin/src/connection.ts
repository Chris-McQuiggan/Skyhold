/**
 * The connection to one Jellyfin server as one user (D9), which the plugin's parts share: the
 * API, the signed-in user and their libraries, and how a failed request becomes health and a
 * `PluginError` (docs/plugins/jellyfin.md, Failure behaviour).
 */
import {
	PluginError,
	RestError,
	failureFields,
	type PluginContext,
	healthReason,
} from "@skyhold/sdk";
import type { JellyfinApi } from "./api";
import { access, type JItem, type JUser } from "./mapping";
import type { Settings } from "./settings";

export interface JellyfinDeps {
	fetch?: typeof fetch;
	now?: () => number;
	setInterval?: (fn: () => void, ms: number) => unknown;
	clearInterval?: (handle: unknown) => void;
	/** The WebSocket constructor; null to poll only (tests). */
	WebSocket?: typeof WebSocket | null;
	/** Disk caches and the stored device id; off in tests that do not need them. */
	disk?: boolean;
	timeZone?: string;
}

export class Connection {
	api: JellyfinApi | null = null;
	ctx: PluginContext | null = null;
	settings: Settings | null = null;
	user: JUser | null = null;
	/** The user's libraries (Jellyfin's views). */
	views: JItem[] = [];
	/** The token was refused: nothing more is asked of Jellyfin. */
	down = false;
	/** Outside a kids user's access schedule, Jellyfin refuses every request. */
	notAllowed = false;
	/** Access became "not allowed now": what the hub shows says so. */
	onNotAllowed = (): void => {};
	/** The token was refused: stop asking. */
	onTokenRefused = (): void => {};
	readonly now: () => number;
	/** Health was degraded by a failed query; the next answer puts it back to ok. */
	private queryFailed = false;

	constructor(readonly deps: JellyfinDeps) {
		this.now = deps.now ?? Date.now;
	}

	/** The settings, parsed when the plugin started. */
	get s(): Settings {
		return this.settings!;
	}

	kids(): boolean {
		return this.settings?.presentation === "kids";
	}

	userId(): string {
		return this.user?.Id ?? "";
	}

	/** The user's access schedule now: always allowed for a user without one. */
	access(): ReturnType<typeof access> {
		return access(
			this.user?.Policy?.AccessSchedules,
			this.now(),
			this.deps.timeZone,
		);
	}

	logError(what: string, error: unknown): void {
		this.ctx?.log("warn", `${what} failed`, failureFields(error));
	}

	/** Turn a Jellyfin failure into health and a `PluginError` for the caller. */
	fail(error: unknown, what: string): never {
		if (error instanceof PluginError) throw error;
		this.logError(what, error);
		if (error instanceof RestError && error.kind === "auth") {
			this.authFailed();
			throw new PluginError(
				this.notAllowed ? "not-allowed" : "unavailable",
				this.notAllowed ? "Not allowed now" : "Jellyfin refused the token",
			);
		}
		if (error instanceof RestError && error.kind === "not-found")
			throw new PluginError("not-found", "Not found in Jellyfin");
		if (error instanceof RestError && error.kind === "forbidden")
			throw new PluginError("not-allowed", "Jellyfin does not allow that");
		this.queryFailed = true;
		if (error instanceof RestError && error.kind === "timeout") {
			this.ctx?.health("degraded", "Jellyfin is slow to answer");
			throw new PluginError("unavailable", "Jellyfin did not answer in time");
		}
		this.ctx?.health("degraded", "Jellyfin unavailable");
		throw new PluginError("unavailable", "Jellyfin could not answer");
	}

	/** A query's requests, stopped before the core stops waiting for the answer. */
	async call<T>(what: string, run: (a: JellyfinApi) => Promise<T>): Promise<T> {
		if (!this.api || this.down)
			throw new PluginError("unavailable", "Jellyfin is not connected");
		if (this.notAllowed)
			throw new PluginError("not-allowed", "Not allowed now");
		let result: T;
		try {
			// Stops before the core stops waiting, so Jellyfin is not left working for nobody.
			result = await run(this.api.withTimeout(this.s.queryTimeoutSec * 1000));
		} catch (error) {
			return this.fail(error, what);
		}
		if (this.queryFailed) {
			this.queryFailed = false;
			this.ctx?.health("ok");
		}
		return result;
	}

	/**
	 * A refused token: outside a kids user's access schedule Jellyfin refuses every request, which
	 * is "not allowed now", not a revoked token (docs/plugins/jellyfin.md, Failure behaviour).
	 */
	authFailed(): void {
		if (this.user?.Policy?.AccessSchedules?.length && !this.access().allowed) {
			if (!this.notAllowed) {
				this.notAllowed = true;
				this.ctx?.health("ok");
				this.onNotAllowed();
			}
			return;
		}
		this.down = true;
		this.onTokenRefused();
		this.ctx?.health(
			"down",
			healthReason(
				"tokenRefused",
				"Jellyfin refused the access token (signed out or the device was removed): sign in again",
			),
		);
	}
}
