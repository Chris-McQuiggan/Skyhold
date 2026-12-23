/**
 * Connecting to Audiobookshelf and keeping up with it (docs/plugins/audiobookshelf.md, Updates):
 * libraries and shelves on the refresh interval, the person's progress every minute while their
 * session is open, and reconnecting while the server is unreachable, from a minute, doubling, to
 * ten.
 */
import {
	RestError,
	type SpokenCategory,
	type SpokenLibraryState,
	hubReasons,
} from "@skyhold/sdk";
import { supported } from "./api";
import type { Connection } from "./connection";
import type { ALibrary } from "./mapping";

/** While a session is open, the person's progress is read this often. */
const PROGRESS_POLL_MS = 60_000;
const RETRY_MIN_MS = 60_000;
const RETRY_MAX_MS = 10 * 60_000;

export class Updates {
	private timers: unknown[] = [];
	private retry: unknown = null;
	private retryMs = RETRY_MIN_MS;
	private readonly every: (fn: () => void, ms: number) => unknown;
	private readonly stopEvery: (handle: unknown) => void;

	constructor(private readonly conn: Connection) {
		const { deps } = conn;
		this.every = deps.setInterval ?? ((fn, ms) => setInterval(fn, ms));
		this.stopEvery =
			deps.clearInterval ??
			((h) => clearInterval(h as ReturnType<typeof setInterval>));
	}

	async connect(): Promise<boolean> {
		const { conn } = this;
		const ctx = conn.ctx!;
		try {
			const status = await conn.api!.get<{
				app?: string;
				serverVersion?: string;
			}>("/status");
			if (!supported(status.serverVersion)) {
				conn.down = true;
				ctx.health(
					"down",
					hubReasons.unsupportedVersion(
						"Audiobookshelf",
						status.serverVersion ?? "(unknown version)",
						"2.37.1",
					),
				);
				return false;
			}
			await conn.refreshMe();
			await this.refreshLibraries();
			conn.connected = true;
			conn.unreachable = false;
			this.retryMs = RETRY_MIN_MS;
			conn.warnings();
			this.publish();
			conn.health();
			ctx.log("info", "Connected to Audiobookshelf", {
				version: status.serverVersion,
				libraries: conn.libraries.length,
			});
			await conn.sessions!.flush();
			return true;
		} catch (error) {
			conn.logError("Connecting to Audiobookshelf", error);
			if (error instanceof RestError && error.kind === "auth")
				conn.keyRejected();
			else {
				// Unreachable is never a rejected key: try again when the server returns.
				conn.unreachable = true;
				conn.health();
			}
			return false;
		}
	}

	schedule(): void {
		const { conn } = this;
		// Libraries, shelves and newest episodes on the refresh interval.
		this.timers.push(
			this.every(() => {
				if (conn.down || !conn.connected) return;
				void this.refresh();
			}, conn.s.refreshMinutes * 60_000),
		);
		// Progress from other devices while this person's session is open.
		this.timers.push(
			this.every(() => {
				if (conn.down || !conn.connected || !conn.sessions?.current()) return;
				void conn
					.refreshMe()
					.then(() => {
						if (conn.sessions?.hasPending()) return conn.sessions.flush();
					})
					.catch((error) => {
						if (error instanceof RestError && error.kind === "auth")
							conn.keyRejected();
					});
			}, PROGRESS_POLL_MS),
		);
	}

	/** Connect, or sync again, until the server answers; each wait is longer, to ten minutes. */
	scheduleRetry(): void {
		const { conn } = this;
		if (this.retry || conn.down || !conn.ctx) return;
		this.retry = this.every(async () => {
			if (conn.down) return;
			if (conn.connected) {
				try {
					await conn.refreshMe();
					await conn.sessions?.flush();
					conn.setReachable(true);
				} catch (error) {
					if (error instanceof RestError && error.kind === "auth")
						return conn.keyRejected();
					return;
				}
			} else if (!(await this.connect())) return;
			this.stopEvery(this.retry);
			this.retry = null;
		}, this.retryMs);
		this.retryMs = Math.min(RETRY_MAX_MS, this.retryMs * 2);
	}

	stop(): void {
		for (const t of this.timers) this.stopEvery(t);
		this.timers = [];
		if (this.retry) this.stopEvery(this.retry);
		this.retry = null;
	}

	private async refresh(): Promise<void> {
		const { conn } = this;
		try {
			await conn.refreshMe();
			await this.refreshLibraries();
			conn.warnings();
			this.publish();
			await conn.sessions?.flush();
			conn.setReachable(true);
		} catch (error) {
			conn.logError("Refreshing", error);
			if (error instanceof RestError && error.kind === "auth")
				conn.keyRejected();
			else if (error instanceof RestError && error.kind !== "http")
				conn.setReachable(false);
		}
	}

	private async refreshLibraries(): Promise<void> {
		const r = await this.conn.api!.get<{ libraries?: ALibrary[] }>(
			"/api/libraries",
		);
		this.conn.libraries = (r.libraries ?? [])
			.filter(
				(l) =>
					l &&
					typeof l.id === "string" &&
					/^[A-Za-z0-9._~-]{1,200}$/.test(l.id) &&
					(l.mediaType === "book" || l.mediaType === "podcast"),
			)
			.slice(0, 50);
	}

	private publish(): void {
		const { conn } = this;
		const { ctx, settings } = conn;
		if (!ctx || !settings) return;
		const categories: SpokenCategory[] = [
			...(conn.books().length
				? (["audiobook", "author", "series"] as SpokenCategory[])
				: []),
			...(conn.podcasts().length ? (["podcast"] as SpokenCategory[]) : []),
		];
		const state: SpokenLibraryState = {
			version: 1,
			owner: conn.owner(),
			categories,
			features: { search: categories.length > 0 },
			updatedAt: new Date(conn.now()).toISOString(),
		};
		ctx.publish("spoken.library", state);
	}
}
