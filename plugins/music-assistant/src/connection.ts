/**
 * The connection to Music Assistant's WebSocket API, which the plugin's parts share: connecting
 * and reconnecting with a growing wait, a keep-alive that drops a hung server, and commands whose
 * failures become a `PluginError` (docs/plugins/music-assistant.md, Failure behaviour).
 */
import {
	PluginError,
	keepAlive,
	hubReasons,
	type PluginContext,
} from "@skyhold/sdk";
import {
	MaClient,
	MaError,
	tokenExpiry,
	type MaEvent,
	type SocketFactory,
} from "./client";
import type { Settings } from "./settings";

export interface MaDeps {
	socket?: SocketFactory;
	fetch?: typeof fetch;
	now?: () => number;
	/** Delay before reconnecting, by attempt. */
	backoff?: (attempt: number) => number;
	cache?: boolean;
	/** How often to ping, and how long to wait for the answer (tests shorten them). */
	keepAlive?: { everyMs: number; timeoutMs: number };
}

const DAY_S = 24 * 60 * 60;

export const wsUrl = (url: string) => `${url.replace(/^http/, "ws")}/ws`;

/** Said with health while the token has less than 30 days left. */
function tokenWarning(token: string, now: number): string | undefined {
	const left = tokenExpiry(token, now);
	return left !== null && left > 0 && left < 30 * DAY_S
		? `The Music Assistant token expires in ${Math.ceil(left / DAY_S)} days`
		: undefined;
}

export class Connection {
	ctx: PluginContext | null = null;
	settings: Settings | null = null;
	token = "";
	/** The token was refused, or the server's schema is not supported: no reconnecting. */
	down = false;
	/** Every event the server sends. */
	onEvent: (e: MaEvent) => void = () => {};
	/** Connected: read what the server has now. A failure drops the connection. */
	onOpen: (c: MaClient) => Promise<void> = () => Promise.resolve();
	readonly now: () => number;
	private client: MaClient | null = null;
	private stopped = false;
	private attempt = 0;
	private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
	private stopPing: () => void = () => {};
	private readonly backoff: (attempt: number) => number;

	constructor(readonly deps: MaDeps) {
		this.now = deps.now ?? Date.now;
		this.backoff =
			deps.backoff ?? ((n: number) => Math.min(60_000, 1000 * 2 ** n));
	}

	/** The settings, parsed when the plugin started. */
	get s(): Settings {
		return this.settings!;
	}

	async cmd<T>(
		command: string,
		args: Record<string, unknown> = {},
	): Promise<T> {
		if (!this.client || this.down)
			throw new PluginError("unavailable", "Music Assistant is not connected");
		try {
			return await this.client.command<T>(command, args);
		} catch (error) {
			const e = error as MaError;
			this.ctx?.log("warn", "Music Assistant command failed", {
				command,
				kind: e.kind,
				code: e.code,
			});
			throw new PluginError(
				e.kind === "command" ? "refused" : "unavailable",
				"Music Assistant could not do that",
			);
		}
	}

	async connect(): Promise<void> {
		const { ctx, settings } = this;
		if (this.stopped || this.down || !settings || !ctx) return;
		const c = new MaClient(wsUrl(settings.url), this.token, this.deps.socket);
		c.onEvent((e) => this.onEvent(e));
		try {
			await c.connect();
		} catch (error) {
			const e = error as MaError;
			if (e.kind === "auth" || e.kind === "schema") {
				this.down = true;
				// Its message says what was refused; shown as the plugin wrote it.
				ctx.health("down", e);
				return;
			}
			ctx.health("degraded", hubReasons.unavailable("Music Assistant"));
			return this.scheduleReconnect();
		}
		this.client = c;
		this.attempt = 0;
		// A hung server keeps the socket open: ping, and drop it when it stops answering.
		this.stopPing();
		this.stopPing = keepAlive({
			connected: () => this.client === c,
			ping: () => c.command("players/all"),
			...this.deps.keepAlive,
			onDead: () => {
				this.ctx?.log(
					"warn",
					"Music Assistant stopped answering; reconnecting",
				);
				c.drop();
			},
		});
		c.onClose(() => {
			if (this.client !== c) return;
			this.stopPing();
			this.client = null;
			this.ctx?.health("degraded", "Reconnecting to Music Assistant");
			this.scheduleReconnect();
		});
		try {
			await this.onOpen(c);
			const warning = tokenWarning(this.token, this.now());
			// Nothing is out of date before the token has expired.
			ctx.health(warning ? "degraded" : "ok", warning, "display", []);
			ctx.log("info", "Connected to Music Assistant", {
				version: String(c.info?.server_version ?? "").slice(0, 20),
			});
		} catch {
			c.close();
		}
	}

	stop(): void {
		this.stopped = true;
		this.stopPing();
		clearTimeout(this.reconnectTimer);
		this.client?.close();
	}

	private scheduleReconnect(): void {
		if (this.stopped || this.down) return;
		clearTimeout(this.reconnectTimer);
		this.reconnectTimer = setTimeout(
			() => void this.connect(),
			this.backoff(this.attempt++),
		);
	}
}
