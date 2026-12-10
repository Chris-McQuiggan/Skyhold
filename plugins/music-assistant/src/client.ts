/**
 * Music Assistant WebSocket client (docs/plugins/music-assistant.md#api), hand-written against
 * the 2.10 server: `server_info` on connect, the `auth` command with the token, commands with a
 * `message_id`, results possibly split into `partial` messages, and events. Uses the WebSocket
 * built into Node.js; tests pass their own socket. Never logs the token or payloads.
 */
import { checkedWebSocket } from "@skyhold/sdk";

/** The parts of a WebSocket this client uses. */
export interface SocketLike {
	send(data: string): void;
	close(): void;
	onopen: (() => void) | null;
	onmessage: ((event: { data: unknown }) => void) | null;
	onclose: (() => void) | null;
	onerror: ((event: unknown) => void) | null;
}

export type SocketFactory = (url: string) => SocketLike;

/** Only to a host the manifest allows (ADR-035). */
export const defaultSocket: SocketFactory = (url) =>
	checkedWebSocket(url) as unknown as SocketLike;

export interface ServerInfo {
	server_version: string;
	schema_version: number;
	min_supported_schema_version: number;
	onboard_done?: boolean;
}

export class MaError extends Error {
	constructor(
		readonly kind: "auth" | "schema" | "closed" | "command" | "timeout",
		message: string,
		readonly code?: number,
	) {
		super(message);
		this.name = "MaError";
	}
}

/** API schema version of Music Assistant 2.10.13, the minimum supported. */
export const MINIMUM_SCHEMA = 65;
const COMMAND_TIMEOUT_MS = 15_000;

export interface MaEvent {
	event: string;
	object_id?: string;
	data?: unknown;
}

export class MaClient {
	private socket: SocketLike | null = null;
	private nextId = 1;
	private readonly pending = new Map<
		string,
		{
			resolve: (v: unknown) => void;
			reject: (e: Error) => void;
			parts: unknown[];
			timer: ReturnType<typeof setTimeout>;
		}
	>();
	private eventListeners: Array<(e: MaEvent) => void> = [];
	private closeListeners: Array<() => void> = [];
	info: ServerInfo | null = null;

	constructor(
		private readonly url: string,
		private readonly token: string,
		private readonly factory: SocketFactory = defaultSocket,
	) {}

	onEvent(l: (e: MaEvent) => void): void {
		this.eventListeners.push(l);
	}

	onClose(l: () => void): void {
		this.closeListeners.push(l);
	}

	/** Connect, check the schema version, and authenticate. */
	connect(): Promise<ServerInfo> {
		return new Promise((resolve, reject) => {
			let settled = false;
			const fail = (e: MaError) => {
				if (settled) return;
				settled = true;
				this.socket?.close();
				reject(e);
			};
			const socket = this.factory(this.url);
			this.socket = socket;
			socket.onerror = () =>
				fail(new MaError("closed", "Cannot reach Music Assistant"));
			socket.onclose = () => {
				fail(new MaError("closed", "Music Assistant closed the connection"));
				for (const [, p] of this.pending) {
					clearTimeout(p.timer);
					p.reject(new MaError("closed", "Connection lost"));
				}
				this.pending.clear();
				if (this.socket === socket) {
					this.socket = null;
					this.closeListeners.forEach((l) => l());
				}
			};
			socket.onmessage = (event) => {
				let m: Record<string, unknown>;
				try {
					m = JSON.parse(String(event.data)) as Record<string, unknown>;
				} catch {
					return;
				}
				if (!this.info && typeof m.schema_version === "number") {
					this.info = m as unknown as ServerInfo;
					if (m.schema_version < MINIMUM_SCHEMA)
						return fail(
							new MaError(
								"schema",
								`Music Assistant ${String(m.server_version).slice(0, 20)} is too old; 2.10.13 or later is needed`,
							),
						);
					void this.command("auth", { token: this.token }).then(
						() => {
							if (settled) return;
							settled = true;
							resolve(this.info!);
						},
						(e: MaError) =>
							fail(
								new MaError(
									"auth",
									"Music Assistant rejected the access token",
									e.code,
								),
							),
					);
					return;
				}
				this.receive(m);
			};
		});
	}

	private receive(m: Record<string, unknown>): void {
		if (typeof m.event === "string") {
			this.eventListeners.forEach((l) => l(m as unknown as MaEvent));
			return;
		}
		const id = String(m.message_id ?? "");
		const p = this.pending.get(id);
		if (!p) return;
		if ("error_code" in m) {
			this.pending.delete(id);
			clearTimeout(p.timer);
			p.reject(
				new MaError(
					"command",
					String(m.details ?? "Command failed").slice(0, 200),
					Number(m.error_code),
				),
			);
			return;
		}
		if (m.partial === true) {
			if (Array.isArray(m.result)) p.parts.push(...m.result);
			return;
		}
		this.pending.delete(id);
		clearTimeout(p.timer);
		p.resolve(
			p.parts.length && Array.isArray(m.result)
				? [...p.parts, ...m.result]
				: p.parts.length
					? p.parts
					: m.result,
		);
	}

	command<T = unknown>(
		command: string,
		args: Record<string, unknown> = {},
	): Promise<T> {
		const socket = this.socket;
		if (!socket) return Promise.reject(new MaError("closed", "Not connected"));
		const id = String(this.nextId++);
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new MaError("timeout", "Music Assistant did not answer"));
			}, COMMAND_TIMEOUT_MS);
			this.pending.set(id, {
				resolve: resolve as (v: unknown) => void,
				reject,
				parts: [],
				timer,
			});
			socket.send(JSON.stringify({ message_id: id, command, args }));
		});
	}

	close(): void {
		const s = this.socket;
		this.socket = null;
		s?.close();
	}

	/**
	 * Give up on a connection that stopped answering: close it and report it closed now, since a
	 * hung socket may take minutes to say so itself.
	 */
	drop(): void {
		const s = this.socket;
		if (!s) return;
		this.socket = null;
		for (const [, p] of this.pending) {
			clearTimeout(p.timer);
			p.reject(new MaError("closed", "Connection lost"));
		}
		this.pending.clear();
		s.close();
		this.closeListeners.forEach((l) => l());
	}
}

/** Seconds until a JWT's `exp`, or null when the token is not a JWT with an expiry. */
export function tokenExpiry(token: string, nowMs: number): number | null {
	const part = token.split(".")[1];
	if (!part) return null;
	try {
		const json = JSON.parse(
			Buffer.from(
				part.replace(/-/g, "+").replace(/_/g, "/"),
				"base64",
			).toString("utf8"),
		) as {
			exp?: unknown;
		};
		return typeof json.exp === "number" ? json.exp - nowMs / 1000 : null;
	} catch {
		return null;
	}
}
