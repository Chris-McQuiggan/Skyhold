/**
 * Client side of the bridge, usable by the renderer and in tests. It holds no authoritative
 * state: it caches the latest value of each subscribed path and forwards commands.
 */

import type { CommandResult } from "../commands/registry";
import type { CoreEvent } from "../events";
import type { QueryOutcome } from "../plugins/queries";
import type { BridgePort, ClientMessage, ServerMessage } from "./protocol";

type Listener = (value: unknown) => void;

export class BridgeClient {
	private nextId = 1;
	private readonly pending = new Map<number, (result: CommandResult) => void>();
	private readonly queries = new Map<number, (outcome: QueryOutcome) => void>();
	private readonly listeners = new Map<string, Set<Listener>>();
	private readonly values = new Map<string, unknown>();
	private readonly eventListeners = new Set<(event: CoreEvent) => void>();
	instanceId: string | null = null;

	constructor(private readonly port: BridgePort) {
		port.onMessage((raw) => this.receive(raw));
	}

	subscribe(path: string, listener: Listener): () => void {
		let set = this.listeners.get(path);
		const first = !set;
		if (!set) this.listeners.set(path, (set = new Set()));
		set.add(listener);
		if (first) this.post({ kind: "subscribe", path });
		else if (this.values.has(path)) listener(this.values.get(path));
		return () => {
			set.delete(listener);
			if (set.size === 0) {
				this.listeners.delete(path);
				this.values.delete(path);
				this.post({ kind: "unsubscribe", path });
			}
		};
	}

	invoke<R = unknown>(
		commandId: string,
		args?: unknown,
	): Promise<CommandResult<R>> {
		const id = this.nextId++;
		return new Promise((resolve) => {
			this.pending.set(id, resolve as (r: CommandResult) => void);
			this.post({ kind: "invoke", id, commandId, args });
		});
	}

	/**
	 * Ask a capability provider for on-demand data (ADR-020). `widgetId` is the widget asking:
	 * its source mapping decides which instance answers (ADR-029).
	 */
	query<R = unknown>(
		capability: string,
		query: string,
		params?: unknown,
		widgetId?: string,
	): Promise<{ ok: true; result: R } | Extract<QueryOutcome, { ok: false }>> {
		const id = this.nextId++;
		return new Promise((resolve) => {
			this.queries.set(id, resolve as (o: QueryOutcome) => void);
			this.post({
				kind: "query",
				id,
				capability,
				query,
				params,
				...(widgetId === undefined ? {} : { widgetId }),
			});
		});
	}

	onEvent(listener: (event: CoreEvent) => void): () => void {
		this.eventListeners.add(listener);
		return () => this.eventListeners.delete(listener);
	}

	private post(message: ClientMessage): void {
		this.port.post(message);
	}

	private receive(raw: unknown): void {
		const m = raw as ServerMessage | null | undefined;
		switch (m?.kind) {
			case "hello":
				this.instanceId = m.instanceId;
				return;
			case "state":
				this.values.set(m.path, m.value);
				for (const l of this.listeners.get(m.path) ?? []) l(m.value);
				return;
			case "result": {
				const resolve = this.pending.get(m.id);
				this.pending.delete(m.id);
				resolve?.(m.result);
				return;
			}
			case "queryResult": {
				const resolve = this.queries.get(m.id);
				this.queries.delete(m.id);
				const { kind: _kind, id: _id, ...outcome } = m;
				resolve?.(outcome);
				return;
			}
			case "event":
				for (const l of this.eventListeners) l(m.event);
				return;
			case "error":
				// A malformed message, or a path that cannot be subscribed: a fault in this client.
				console.warn("The core refused a bridge message", m.message);
				return;
			case undefined:
				return;
		}
	}
}

/** Two connected in-memory ports, for tests and for running the core in the same process. */
export function createPortPair(): [BridgePort, BridgePort] {
	const listeners: [Array<(m: unknown) => void>, Array<(m: unknown) => void>] =
		[[], []];
	let open = true;
	const make = (self: 0 | 1): BridgePort => ({
		post: (message) => {
			if (!open) throw new Error("Port closed");
			const copy = structuredClone(message);
			queueMicrotask(() =>
				listeners[self === 0 ? 1 : 0].forEach((l) => l(copy)),
			);
		},
		onMessage: (l) => listeners[self].push(l),
		close: () => {
			open = false;
		},
	});
	return [make(0), make(1)];
}
