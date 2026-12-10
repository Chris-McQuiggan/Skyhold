/**
 * Keeping up with Jellyfin: its WebSocket's change notifications, now and next on the minute,
 * the guide every half hour, and a poll that reopens the socket and notices when a kids user's
 * access schedule allows Jellyfin again.
 */
import type { Connection } from "./connection";
import { GUIDE_REFRESH_MS, type LiveTv } from "./live-tv";

const LIBRARY_POLL_MS = 5 * 60_000;
const RETRY_MS = 60_000;

export interface UpdateHooks {
	/** Library or user data changed in Jellyfin. */
	changed(): void;
	/** The user changed in Jellyfin: their policy or libraries. */
	refreshUser(): Promise<void>;
	/** Connect again, once the access schedule allows it. */
	connect(): Promise<boolean>;
}

export class Updates {
	private timers: unknown[] = [];
	private socket: WebSocket | null = null;
	private socketTimer: unknown = null;
	private readonly setEvery: (fn: () => void, ms: number) => unknown;
	private readonly stopEvery: (handle: unknown) => void;
	private readonly Socket: typeof WebSocket | undefined;

	constructor(
		private readonly conn: Connection,
		private readonly tv: LiveTv,
		private readonly hooks: UpdateHooks,
	) {
		const { deps } = conn;
		this.setEvery = deps.setInterval ?? ((fn, ms) => setInterval(fn, ms));
		this.stopEvery =
			deps.clearInterval ??
			((h) => clearInterval(h as ReturnType<typeof setInterval>));
		this.Socket =
			deps.WebSocket === undefined
				? (globalThis as { WebSocket?: typeof WebSocket }).WebSocket
				: (deps.WebSocket ?? undefined);
	}

	/** Run `fn` every `ms` until `stop`; `cancel` stops it sooner. */
	private every(fn: () => void, ms: number): unknown {
		const handle = this.setEvery(fn, ms);
		this.timers.push(handle);
		return handle;
	}

	private cancel(handle: unknown): void {
		this.stopEvery(handle);
		this.timers = this.timers.filter((t) => t !== handle);
	}

	openSocket(): void {
		const { api, down } = this.conn;
		if (!this.Socket || !api || down) return;
		try {
			const ws = new this.Socket(api.socketUrl());
			this.socket = ws;
			ws.onmessage = (e: MessageEvent) => {
				let m: { MessageType?: string; Data?: unknown };
				try {
					m = JSON.parse(String(e.data)) as typeof m;
				} catch {
					return;
				}
				switch (m.MessageType) {
					case "ForceKeepAlive": {
						const seconds = Math.max(10, Number(m.Data) || 60);
						if (this.socketTimer) this.stopEvery(this.socketTimer);
						this.socketTimer = this.setEvery(
							() =>
								ws.readyState === 1 &&
								ws.send(JSON.stringify({ MessageType: "KeepAlive" })),
							(seconds * 1000) / 2,
						);
						return;
					}
					case "LibraryChanged":
					case "UserDataChanged":
						return this.hooks.changed();
					case "UserUpdated":
						return void this.hooks
							.refreshUser()
							.catch((err) => this.conn.logError("Refreshing the user", err));
					case "TimerCreated":
					case "TimerCancelled":
					case "SeriesTimerCreated":
					case "SeriesTimerCancelled":
						return void this.tv
							.refreshGuide()
							.then(() => this.tv.publish())
							.catch((err) => this.conn.logError("Refreshing the guide", err));
					default:
						// Other notifications change nothing the hub shows.
						return;
				}
			};
			ws.onclose = () => {
				if (this.socketTimer) this.stopEvery(this.socketTimer);
				this.socketTimer = null;
				if (this.socket === ws) this.socket = null;
			};
			ws.onerror = () => {
				// Polling carries on; the next refresh retries the socket.
			};
		} catch (error) {
			this.conn.logError("Opening the socket", error);
		}
	}

	stop(): void {
		for (const t of this.timers) this.stopEvery(t);
		this.timers = [];
		if (this.socketTimer) this.stopEvery(this.socketTimer);
		this.socketTimer = null;
		this.socket?.close();
		this.socket = null;
	}

	schedule(): void {
		// Now and next on the minute, from the cached guide; no network.
		this.every(() => this.tv.available && this.tv.publish(), 60_000);
		this.every(() => this.tv.scheduledRefresh(), GUIDE_REFRESH_MS);
		this.every(() => {
			if (this.conn.down) return;
			if (this.conn.notAllowed) {
				// Try again once the schedule allows it.
				if (this.conn.access().allowed) void this.hooks.connect();
				return;
			}
			if (!this.socket) {
				this.openSocket();
				this.hooks.changed();
			}
		}, LIBRARY_POLL_MS);
	}

	/** After a failed start: connect again every minute until it works or cannot. */
	retry(): void {
		const handle = this.every(async () => {
			if (
				this.conn.down ||
				this.conn.notAllowed ||
				(await this.hooks.connect())
			)
				this.cancel(handle);
		}, RETRY_MS);
	}
}
