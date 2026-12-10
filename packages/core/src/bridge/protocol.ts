/**
 * Client bridge contract (design 3.3): the renderer talks to the core over a typed IPC bridge
 * with the same shape as the MQTT contract: subscribe to state paths, invoke commands, receive
 * events. The transport (Electron MessagePort, a test pair, later the admin remote) only has to
 * implement `BridgePort`.
 *
 * Version 1. Messages are JSON values.
 */

import type { CommandResult } from "../commands/registry";
import type { CoreEvent } from "../events";
import type { QueryOutcome } from "../plugins/queries";

export const BRIDGE_PROTOCOL_VERSION = 1;

export type ClientMessage =
	| { kind: "subscribe"; path: string }
	| { kind: "unsubscribe"; path: string }
	| { kind: "invoke"; id: number; commandId: string; args?: unknown }
	| {
			kind: "query";
			id: number;
			capability: string;
			query: string;
			params?: unknown;
			/** The widget the query is for: its source mapping applies (ADR-029). */
			widgetId?: string;
	  };

export type ServerMessage =
	| { kind: "hello"; protocol: number; instanceId: string }
	| { kind: "state"; path: string; value: unknown }
	| { kind: "result"; id: number; result: CommandResult }
	| ({ kind: "queryResult"; id: number } & QueryOutcome)
	| { kind: "event"; event: CoreEvent }
	| { kind: "error"; message: string };

export interface BridgePort {
	post(message: ServerMessage | ClientMessage): void;
	onMessage(listener: (message: unknown) => void): void;
	close(): void;
}

/** Validate an inbound client message. Anything else is dropped. */
export function parseClientMessage(value: unknown): ClientMessage | null {
	if (!value || typeof value !== "object") return null;
	const m = value as Record<string, unknown>;
	switch (m.kind) {
		case "subscribe":
		case "unsubscribe":
			return typeof m.path === "string" && m.path.length <= 256
				? (m as ClientMessage)
				: null;
		case "invoke":
			return typeof m.id === "number" &&
				typeof m.commandId === "string" &&
				m.commandId.length <= 128
				? (m as ClientMessage)
				: null;
		case "query":
			return typeof m.id === "number" &&
				typeof m.capability === "string" &&
				m.capability.length <= 64 &&
				typeof m.query === "string" &&
				m.query.length <= 64 &&
				(m.widgetId === undefined ||
					(typeof m.widgetId === "string" && m.widgetId.length <= 128))
				? (m as ClientMessage)
				: null;
		default:
			return null;
	}
}
