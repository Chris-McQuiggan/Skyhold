/**
 * The connection to one person's Audiobookshelf user (D3, D6), which the plugin's parts share:
 * the API and key, the person with their progress, libraries, history and sessions, and how a
 * failure becomes health and a `PluginError` (docs/plugins/audiobookshelf.md, Failure behaviour).
 */
import {
	PluginError,
	RestError,
	failureFields,
	type PluginContext,
	healthReason,
	hubReasons,
	type HealthReason,
} from "@skyhold/sdk";
import { keyExpiry, type AbsApi } from "./api";
import type { History } from "./history";
import {
	progressMap,
	type ALibrary,
	type AUser,
	type ProgressMap,
} from "./mapping";
import type { Sessions } from "./sessions";
import type { Settings } from "./settings";

export interface AudiobookshelfDeps {
	fetch?: typeof fetch;
	now?: () => number;
	setInterval?: (fn: () => void, ms: number) => unknown;
	clearInterval?: (handle: unknown) => void;
	/** The cover cache; off in tests that do not need it. */
	disk?: boolean;
}

/** Progress read for a query may be this old. */
const ME_FRESH_MS = 30_000;
const EXPIRY_WARN_MS = 30 * 86_400_000;

export class Connection {
	api: AbsApi | null = null;
	key = "";
	ctx: PluginContext | null = null;
	settings: Settings | null = null;
	user: AUser | null = null;
	progress: ProgressMap = new Map();
	libraries: ALibrary[] = [];
	history: History | null = null;
	sessions: Sessions | null = null;
	/** The key was refused, or the server is too old: nothing is retried until settings change. */
	down = false;
	unreachable = false;
	connected = false;
	/** The server stopped answering: try again until it does. */
	onUnreachable = (): void => {};
	/** The key was refused: stop asking. */
	onKeyRejected = (): void => {};
	readonly now: () => number;
	private warning: HealthReason | null = null;
	private adminWarning = false;
	private expiryWarning = false;
	private meAt = 0;
	private meLoading: Promise<void> | null = null;

	constructor(readonly deps: AudiobookshelfDeps) {
		this.now = deps.now ?? Date.now;
	}

	/** The settings, parsed when the plugin started. */
	get s(): Settings {
		return this.settings!;
	}

	owner(): string {
		return this.user?.username?.slice(0, 200) || this.s.widgetName;
	}

	/** This instance's own book or episode; an id from another instance is refused. */
	own(id: string): string {
		const prefix = `${this.ctx!.instanceId}/`;
		if (!id.startsWith(prefix))
			throw new PluginError("not-found", "No such item");
		const item = id.slice(prefix.length);
		if (item.startsWith("author:") || item.startsWith("series:"))
			throw new PluginError("not-supported", "Only a book or an episode");
		return item;
	}

	books(): ALibrary[] {
		return this.libraries.filter((l) => l.mediaType === "book");
	}

	podcasts(): ALibrary[] {
		return this.libraries.filter((l) => l.mediaType === "podcast");
	}

	// ---- Health -------------------------------------------------------------------------------

	health(): void {
		const { ctx } = this;
		if (!ctx || this.down) return;
		if (this.unreachable)
			ctx.health("degraded", hubReasons.unavailable("Audiobookshelf"));
		else if (this.warning)
			ctx.health(
				this.expiryWarning ? "degraded" : "ok",
				this.warning,
				this.adminWarning ? "admin" : "display",
				[], // Nothing is out of date before the key has expired.
			);
		else ctx.health("ok");
	}

	setReachable(ok: boolean): void {
		if (ok === !this.unreachable) return;
		this.unreachable = !ok;
		this.health();
		if (!ok) this.onUnreachable();
	}

	/** 401: deactivated, deleted or expired key, or a disabled user. Only a new key helps. */
	keyRejected(): void {
		if (this.down) return;
		this.down = true;
		this.onKeyRejected();
		const owner = this.owner();
		this.ctx?.health(
			"down",
			healthReason(
				"keyRejected",
				`${owner}'s Audiobookshelf key no longer works: replace it on the admin remote (Credentials)`,
				{ owner },
			),
		);
	}

	/** What health should say about the key: its expiry, or rights it should not have. */
	warnings(): void {
		const owner = this.owner();
		const userType = this.user?.type;
		this.adminWarning = userType === "admin" || userType === "root";
		this.expiryWarning = false;
		this.warning = null;
		const expires = keyExpiry(this.key);
		if (expires !== null && expires - this.now() <= EXPIRY_WARN_MS) {
			// A real problem for the household: shown on the panel, on its own, so an admin-only
			// note never hides it or pushes it past the host's reason limit.
			this.expiryWarning = true;
			this.adminWarning = false;
			const day = new Date(expires).toISOString().slice(0, 10);
			this.warning = healthReason(
				"keyExpires",
				`${owner}'s Audiobookshelf key expires on ${day}`,
				{ owner, day },
			);
		} else if (this.adminWarning)
			this.warning =
				userType === "root"
					? healthReason(
							"rootKey",
							`${owner}'s key acts as Audiobookshelf's root user; use a key for ${owner}'s own user`,
							{ owner },
						)
					: healthReason(
							"adminKey",
							`${owner}'s key has Audiobookshelf administrator rights; the hub needs only listening access, so a key for a user without them limits what a lost key could do`,
							{ owner },
						);
	}

	logError(what: string, error: unknown): void {
		this.ctx?.log("warn", `${what} failed`, failureFields(error));
	}

	/** Turn a failure into health and a `PluginError` for the caller. */
	fail(error: unknown, what: string): never {
		if (error instanceof PluginError) throw error;
		this.logError(what, error);
		if (error instanceof RestError) {
			switch (error.kind) {
				case "auth":
					this.keyRejected();
					throw new PluginError("unavailable", "The key no longer works");
				case "not-found":
					throw new PluginError("not-found", "Not found in Audiobookshelf");
				case "forbidden":
					throw new PluginError(
						"not-allowed",
						"Audiobookshelf does not allow that",
					);
				case "http":
					throw new PluginError(
						"provider-error",
						"Audiobookshelf could not answer",
					);
				case "unavailable":
				case "network":
				case "timeout":
					break;
			}
		}
		// Not reached, or no answer: Audiobookshelf is unavailable until it answers again.
		this.setReachable(false);
		throw new PluginError("unavailable", "Audiobookshelf unavailable");
	}

	/** A query's requests, stopped before the core stops waiting for the answer. */
	async call<T>(what: string, run: (a: AbsApi) => Promise<T>): Promise<T> {
		if (!this.api || this.down || !this.connected)
			throw new PluginError("unavailable", "Audiobookshelf is not connected");
		let result: T;
		try {
			// Stops before the core stops waiting, so the server is not left working for nobody.
			result = await run(this.api.withTimeout(this.s.queryTimeoutSec * 1000));
		} catch (error) {
			return this.fail(error, what);
		}
		this.setReachable(true);
		return result;
	}

	// ---- The person ---------------------------------------------------------------------------

	/** The person and their listening progress (`GET /api/me`), at most `maxAge` old. */
	async refreshMe(maxAge = 0): Promise<void> {
		if (this.meLoading) return this.meLoading;
		if (maxAge && this.now() - this.meAt < maxAge) return;
		this.meLoading = (async () => {
			const me = await this.api!.get<AUser>("/api/me");
			this.user = { ...me, mediaProgress: [] };
			if (me.id) this.history?.belongsTo(me.id);
			this.progress = progressMap(me.mediaProgress);
			this.meAt = this.now();
		})().finally(() => {
			this.meLoading = null;
		});
		return this.meLoading;
	}

	/** Progress for a query, at most `maxAge` old: stale progress is better than none. */
	fresh(maxAge = ME_FRESH_MS): Promise<void> {
		return this.refreshMe(maxAge).catch((error) => {
			if (error instanceof RestError && error.kind === "auth") throw error;
		});
	}
}
