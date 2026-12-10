/**
 * The admin protocol between the admin server (utility process) and the admin host (main
 * process), over a dedicated MessagePort (ADR-031 decision 5). Four message types carry the
 * traffic: `request`, `response`, `watch` and `update` (plus `unwatch` and `end` to close a
 * watch). `init`, `listening` and `failed` set up and report the server.
 *
 * Passwords and credential values cross this port only inside a `request` from the browser,
 * once, and are never echoed back.
 */
import type { AdminSettings } from "./config";
import type { AdminEvents } from "./contract";

export interface RequestContext {
	/** The TCP peer address (the proxy, when there is one). */
	peer: string;
	/** The client address the rules apply to. */
	address: string;
	viaProxy: boolean;
	userAgent: string;
	/** From the session cookie. */
	sessionId?: string;
}

export type HostRequest =
	| { kind: "login"; username: unknown; password: unknown }
	| { kind: "logout" }
	| { kind: "session" }
	| { kind: "password"; current: unknown; next: unknown }
	| { kind: "reauth"; password: unknown }
	| { kind: "op"; op: string; args: unknown }
	/** A backup file for `backup.inspect` (POST /api/upload/backup, at most 100 MB). */
	| { kind: "upload"; name: "backup"; data: Uint8Array }
	| { kind: "healthz" };

export type HostResponse =
	| {
			ok: true;
			result?: unknown;
			setSession?: string;
			clearSession?: boolean;
			download?: { filename: string; contentType: string; body: Uint8Array };
	  }
	| {
			ok: false;
			status: number;
			code: string;
			message: string;
			details?: Record<string, unknown>;
			retryAfterMs?: number;
			clearSession?: boolean;
	  };

export type WatchTopic = keyof AdminEvents;

/** What the server needs to listen: settings plus the TLS pair read by the host. */
export interface ServerInit {
	settings: AdminSettings;
	/** PEM text, or null to serve plain HTTP (`tls: "off"`). */
	tls: { cert: string; key: string } | null;
	/** The admin GUI build directory. */
	staticRoot: string;
}

export type ServerToHost =
	| { type: "request"; id: number; ctx: RequestContext; request: HostRequest }
	| { type: "watch"; id: number; ctx: RequestContext; topics: WatchTopic[] }
	| { type: "unwatch"; id: number }
	| { type: "listening"; port: number }
	| { type: "failed"; code: string; message: string };

export type HostToServer =
	| { type: "init"; init: ServerInit }
	| { type: "response"; id: number; response: HostResponse }
	| { type: "update"; id: number; topic: WatchTopic; data: unknown }
	| { type: "end"; id: number; response?: HostResponse };
