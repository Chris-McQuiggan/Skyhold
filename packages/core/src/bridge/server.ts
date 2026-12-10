/**
 * Serves one client over a BridgePort. The channel is fixed by whoever creates the session
 * (the shell creates "ui" sessions for its own renderer); a client cannot choose its channel.
 */

import type { Channel, CommandRegistry } from "../commands/registry";
import type { EventBus } from "../events";
import type { Logger } from "../log";
import type { QueryService } from "../plugins/queries";
import type { StateTree } from "../state";
import {
	BRIDGE_PROTOCOL_VERSION,
	parseClientMessage,
	type BridgePort,
	type ServerMessage,
} from "./protocol";

export interface BridgeSessionOptions {
	instanceId: string;
	channel: Channel;
	source: string;
	state: StateTree;
	events: EventBus;
	commands: CommandRegistry;
	/** Capability queries (ADR-020); served to the `ui` channel only. */
	queries?: QueryService;
	log: Logger;
}

export class BridgeSession {
	private readonly subscriptions = new Map<string, () => void>();
	/** Aborted on close, so this session's queued queries leave the queue (ADR-020). */
	private readonly gone = new AbortController();
	private readonly offEvents: () => void;
	private closed = false;

	constructor(
		private readonly port: BridgePort,
		private readonly options: BridgeSessionOptions,
	) {
		port.onMessage((raw) => this.receive(raw));
		this.offEvents = options.events.on("*", (event) =>
			this.send({ kind: "event", event }),
		);
		this.send({
			kind: "hello",
			protocol: BRIDGE_PROTOCOL_VERSION,
			instanceId: options.instanceId,
		});
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.gone.abort();
		this.offEvents();
		for (const off of this.subscriptions.values()) off();
		this.subscriptions.clear();
		this.port.close();
	}

	private send(message: ServerMessage): void {
		if (this.closed) return;
		try {
			this.port.post(message);
		} catch (error) {
			this.options.log.warn("Bridge client went away", { error });
			this.close();
		}
	}

	private receive(raw: unknown): void {
		const message = parseClientMessage(raw);
		if (!message) {
			this.send({ kind: "error", message: "Malformed message" });
			return;
		}
		switch (message.kind) {
			case "subscribe": {
				if (this.subscriptions.has(message.path)) {
					this.send({
						kind: "state",
						path: message.path,
						value: this.options.state.get(message.path),
					});
					return;
				}
				try {
					const off = this.options.state.subscribe(
						message.path,
						(value, path) => this.send({ kind: "state", path, value }),
					);
					this.subscriptions.set(message.path, off);
				} catch (error) {
					this.send({ kind: "error", message: (error as Error).message });
				}
				return;
			}
			case "unsubscribe":
				this.subscriptions.get(message.path)?.();
				this.subscriptions.delete(message.path);
				return;
			case "invoke": {
				const { channel, source } = this.options;
				void this.options.commands
					.invoke(message.commandId, message.args, { channel, source })
					.then((result) =>
						this.send({ kind: "result", id: message.id, result }),
					);
				return;
			}
			case "query": {
				const { queries, channel } = this.options;
				const { id, capability, query, params, widgetId } = message;
				if (!queries || channel !== "ui") {
					this.send({
						kind: "queryResult",
						id,
						ok: false,
						error: {
							code: "not-allowed",
							message: "Queries are not available here",
						},
					});
					return;
				}
				void queries
					.query(capability, query, params, this.gone.signal, widgetId)
					.then((outcome) =>
						this.send({ kind: "queryResult", id, ...outcome }),
					);
				return;
			}
		}
	}
}
