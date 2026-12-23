/**
 * MQTT bridge (design 6, ADR-005): the core as an MQTT 5 client of an external broker.
 *
 * Topics, under `<base>/<instanceId>/` (the base topic is `skyhold` unless configured):
 * - `status`              online | offline, retained; the connect options set the last will;
 * - `state/<path>`        retained JSON for each mirrored state path (an allowlist);
 * - `timers/<timerId>`    retained JSON; an empty retained payload removes a timer;
 * - `cmd/<commandId>`     JSON arguments; the result goes to the MQTT 5 response topic with
 *                         the request's correlation data, and a pending request's final result
 *                         follows on the same response topic;
 * - `event/<type>`        selected events, not retained;
 * - `notify`              a Notification; an adapter to `notify.raise`, same checks.
 *
 * Every request runs through the command registry as the `mqtt` channel, so exposure,
 * validation and local confirmation apply exactly as for `cmd/`. Payloads are size-limited and
 * requests are rate-limited.
 *
 * Client identity (ADR-018): MQTT does not tell a subscriber who published a message. Requests
 * under `from/<client>/` are identified by the broker's ACL; all others have the source `mqtt`
 * and match no allowlist entry, so their alarms and interrupts are rejected by default.
 */

import type { CommandRegistry, CommandResult } from "../commands/registry";
import type { EventBus } from "../events";
import type { Logger } from "../log";
import { message, type HealthMessage } from "../services/health-text";
import type { StateTree } from "../state";
import {
	discoveryPayload,
	discoveryTopic,
	HA_SUMMARY_SOURCES,
	haCommand,
	haSummary,
} from "./discovery";

export interface MqttPublishOptions {
	qos?: 0 | 1 | 2;
	retain?: boolean;
	properties?: {
		responseTopic?: string;
		correlationData?: Buffer | Uint8Array;
		contentType?: string;
	};
}

export interface MqttMessagePacket {
	properties?: {
		responseTopic?: string;
		correlationData?: Buffer | Uint8Array;
	};
}

/** The part of an mqtt.js `MqttClient` the bridge uses (kept narrow for tests). */
export interface MqttClientLike {
	connected: boolean;
	publish(topic: string, payload: string, options: MqttPublishOptions): unknown;
	subscribe(topic: string | string[], options: { qos: 0 | 1 | 2 }): unknown;
	on(event: "connect", listener: () => void): unknown;
	on(event: "close", listener: () => void): unknown;
	on(
		event: "message",
		listener: (
			topic: string,
			payload: Buffer,
			packet: MqttMessagePacket,
		) => void,
	): unknown;
	end(force?: boolean, options?: object, done?: () => void): unknown;
}

/** How long to wait for a broker to see a goodbye before connecting again anyway. */
const GOODBYE_MS = 3_000;

export interface MqttBridgeOptions {
	instanceId: string;
	client: MqttClientLike;
	state: StateTree;
	events: EventBus;
	commands: CommandRegistry;
	log: Logger;
	/** State paths mirrored retained under `state/` (design 6); default `DEFAULT_MIRROR`. */
	mirror?: string[];
	/** Events published under `event/`. */
	events_?: string[];
	maxPayloadBytes?: number;
	/** Requests allowed per window. */
	rateLimit?: { requests: number; windowMs: number };
	now?: () => number;
	onConnectionChange?: (connected: boolean) => void;
	/** Home Assistant discovery (design 6); on unless `enabled` is false. */
	homeAssistant?: { enabled?: boolean; prefix?: string };
	/** First part of every topic; `skyhold` unless the administrator chose another. */
	baseTopic?: string;
	/** Reported in the discovery device and origin. */
	version?: string;
}

export const DEFAULT_MIRROR = ["display", "settings.core.locale"];
export const DEFAULT_PUBLISHED_EVENTS = [
	"widget.opened",
	"widget.closed",
	"layout.applied",
	"timer.started",
	"timer.finished",
	"notification.raised",
	"notification.ended",
	"display.woke",
	"display.slept",
];

const TOPIC_COMMAND = /^[a-z][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+$/;

/**
 * A requester-chosen response topic may not contain wildcards, and may not point into Family
 * Hub's or Home Assistant's own trees (except `skyhold/<id>/reply/...`), so a client cannot
 * make the hub overwrite its status, timers or discovery configuration.
 */
export function isSafeResponseTopic(
	topic: string,
	root: string,
	reserved: string[] = [],
): boolean {
	if (
		!topic ||
		topic.length > 256 ||
		/[+#]/.test(topic) ||
		topic.includes(String.fromCharCode(0))
	)
		return false;
	if (topic.startsWith(`${root}/reply/`)) return true;
	// The default trees stay reserved: other hubs and Home Assistant may still use them.
	return (
		!topic.startsWith("$") &&
		![DEFAULT_BASE_TOPIC, DEFAULT_DISCOVERY_PREFIX, ...reserved].some((r) =>
			topic.startsWith(`${r}/`),
		)
	);
}

export const DEFAULT_BASE_TOPIC = "skyhold";
export const DEFAULT_DISCOVERY_PREFIX = "homeassistant";

/** A configurable base topic or discovery prefix: up to four plain levels, no wildcards. */
export const TOPIC_PREFIX_PATTERN =
	"^[A-Za-z0-9_-]{1,32}(/[A-Za-z0-9_-]{1,32}){0,3}$";

/**
 * Why a base topic and a discovery prefix cannot be used together, or undefined. One inside the
 * other would let response topics or Home Assistant's discovery reach into the other's tree.
 */
export function topicProblem(
	base = DEFAULT_BASE_TOPIC,
	prefix = DEFAULT_DISCOVERY_PREFIX,
): HealthMessage | undefined {
	return `${base}/`.startsWith(`${prefix}/`) ||
		`${prefix}/`.startsWith(`${base}/`)
		? message("problems.config.topics")
		: undefined;
}

/** Where a bridge publishes: what `stop` compares to find topics that are no longer used. */
export interface MqttTopics {
	baseTopic?: string;
	/** Null while discovery is off. */
	discoveryPrefix?: string | null;
}

export function topicRoot(
	instanceId: string,
	base = DEFAULT_BASE_TOPIC,
): string {
	if (!new RegExp(TOPIC_PREFIX_PATTERN).test(base))
		throw new Error("Invalid MQTT base topic");
	if (!/^[A-Za-z0-9_-]{1,64}$/.test(instanceId))
		throw new Error("Instance id must be 1-64 letters, digits, _ or -");
	return `${base}/${instanceId}`;
}

interface PendingReply {
	responseTopic: string;
	correlationData?: Buffer | Uint8Array;
}

export class MqttBridge {
	private readonly root: string;
	private readonly offs: Array<() => void> = [];
	private readonly pendingReplies = new Map<string, PendingReply>();
	private publishedTimers = new Set<string>();
	/** The summary as last published on this connection. */
	private summary = "";
	private readonly windows = new Map<
		string,
		{ start: number; count: number }
	>();
	private readonly maxPayloadBytes: number;
	private readonly rateLimit: { requests: number; windowMs: number };
	private readonly now: () => number;

	constructor(private readonly o: MqttBridgeOptions) {
		this.root = topicRoot(o.instanceId, o.baseTopic);
		this.maxPayloadBytes = o.maxPayloadBytes ?? 16_384;
		this.rateLimit = o.rateLimit ?? { requests: 20, windowMs: 10_000 };
		this.now = o.now ?? Date.now;
	}

	/** Last-will options for the connect call. */
	static will(instanceId: string, baseTopic?: string) {
		return {
			topic: `${topicRoot(instanceId, baseTopic)}/status`,
			payload: "offline",
			retain: true,
			qos: 1 as const,
		};
	}

	start(): void {
		const { client } = this.o;
		client.on("connect", () => this.onConnect());
		client.on("close", () => this.o.onConnectionChange?.(false));
		client.on(
			"message",
			(topic, payload, packet) => void this.onMessage(topic, payload, packet),
		);
		if (client.connected) this.onConnect();

		for (const path of this.o.mirror ?? DEFAULT_MIRROR) {
			this.offs.push(
				this.o.state.subscribe(
					path,
					(value) => this.publishState(path, value),
					{ immediate: false },
				),
			);
		}
		this.offs.push(
			this.o.state.subscribe("timers.items", (v) => this.publishTimers(v), {
				immediate: false,
			}),
		);
		if (this.haEnabled) {
			for (const path of HA_SUMMARY_SOURCES)
				this.offs.push(
					this.o.state.subscribe(path, () => this.publishSummary(), {
						immediate: false,
					}),
				);
		}
		const published = new Set(this.o.events_ ?? DEFAULT_PUBLISHED_EVENTS);
		this.offs.push(
			this.o.events.on("*", (event) => {
				if (published.has(event.type))
					this.publish(`event/${event.type}`, JSON.stringify(event), {
						qos: 0,
					});
			}),
		);
		this.offs.push(
			this.o.events.on("confirmation.resolved", (event) => {
				const { requestId, result } = event.data as {
					requestId: string;
					result: CommandResult;
				};
				const reply = this.pendingReplies.get(requestId);
				if (!reply) return;
				this.pendingReplies.delete(requestId);
				this.reply(reply, { ...result, requestId });
			}),
		);
	}

	/**
	 * Publish `offline` and disconnect. Given the topics the next connection uses, first clears the
	 * retained messages on those it leaves behind, so no stale hub or device remains. Resolves once
	 * the broker has the goodbye: a next connection with the same client id made sooner takes the
	 * session over, and the broker then publishes this one's last will (`offline`, retained) on
	 * the topic just cleared.
	 */
	stop(next?: MqttTopics): Promise<void> {
		for (const off of this.offs.splice(0)) off();
		const moved = !!next && this.o.client.connected && this.retire(next);
		if (!moved && this.o.client.connected)
			this.publish("status", "offline", { qos: 1, retain: true });
		return new Promise((resolve) => {
			const timer = setTimeout(resolve, GOODBYE_MS);
			this.o.client.end(false, {}, () => {
				clearTimeout(timer);
				resolve();
			});
		});
	}

	/** Clear retained messages the next topics do not replace; true when the root moves. */
	private retire(next: MqttTopics): boolean {
		const clear = { qos: 1 as const, retain: true };
		const nextPrefix =
			next.discoveryPrefix === undefined
				? DEFAULT_DISCOVERY_PREFIX
				: next.discoveryPrefix;
		const moved = topicRoot(this.o.instanceId, next.baseTopic) !== this.root;
		try {
			if (this.haEnabled && nextPrefix !== this.haPrefix)
				this.o.client.publish(
					discoveryTopic(this.haPrefix, this.o.instanceId),
					"",
					clear,
				);
		} catch (error) {
			this.o.log.warn("MQTT discovery clear failed", { error });
		}
		if (this.haEnabled && (moved || nextPrefix === null))
			this.publish("ha/state", "", clear);
		if (!moved) return false;
		for (const path of this.o.mirror ?? DEFAULT_MIRROR)
			this.publish(`state/${path}`, "", clear);
		for (const id of this.publishedTimers)
			this.publish(`timers/${id}`, "", clear);
		this.publish("status", "", clear);
		return true;
	}

	private onConnect(): void {
		const { client } = this.o;
		this.o.onConnectionChange?.(true);
		client.subscribe(
			[
				`${this.root}/cmd/+`,
				`${this.root}/notify`,
				`${this.root}/from/+/cmd/+`,
				`${this.root}/from/+/notify`,
			],
			{ qos: 1 },
		);
		this.publish("status", "online", { qos: 1, retain: true });
		if (this.haEnabled) {
			client.subscribe([`${this.root}/ha/+/+`, `${this.haPrefix}/status`], {
				qos: 1,
			});
			this.publishDiscovery();
			this.summary = "";
			this.publishSummary();
		}
		for (const path of this.o.mirror ?? DEFAULT_MIRROR)
			this.publishState(path, this.o.state.get(path));
		this.publishedTimers = new Set();
		this.publishTimers(this.o.state.get("timers.items"));
	}

	private publish(
		subtopic: string,
		payload: string,
		options: MqttPublishOptions,
	): void {
		if (!this.o.client.connected) return;
		try {
			this.o.client.publish(`${this.root}/${subtopic}`, payload, options);
		} catch (error) {
			this.o.log.warn("MQTT publish failed", { subtopic, error });
		}
	}

	private publishState(path: string, value: unknown): void {
		this.publish(`state/${path}`, JSON.stringify(value ?? null), {
			qos: 1,
			retain: true,
		});
	}

	private publishTimers(value: unknown): void {
		const timers = (value ?? {}) as Record<string, unknown>;
		for (const [id, timer] of Object.entries(timers))
			this.publish(`timers/${id}`, JSON.stringify(timer), {
				qos: 1,
				retain: true,
			});
		for (const id of this.publishedTimers) {
			if (!(id in timers))
				this.publish(`timers/${id}`, "", { qos: 1, retain: true });
		}
		this.publishedTimers = new Set(Object.keys(timers));
	}

	private async onMessage(
		topic: string,
		payload: Buffer,
		packet: MqttMessagePacket,
	): Promise<void> {
		if (this.haEnabled && topic === `${this.haPrefix}/status`) {
			// Home Assistant's birth message: send discovery again after it restarts.
			if (payload.toString("utf8") === "online") this.publishDiscovery();
			return;
		}
		if (this.haEnabled && topic.startsWith(`${this.root}/ha/`)) {
			await this.onHaMessage(topic.slice(`${this.root}/ha/`.length), payload);
			return;
		}
		// Identified ingress (ADR-018): the broker's ACL lets each user publish only under
		// from/<its own username>/, so that segment identifies the client.
		let client: string | null = null;
		let rest = topic.startsWith(`${this.root}/`)
			? topic.slice(this.root.length + 1)
			: "";
		const from = /^from\/([A-Za-z0-9_.-]{1,64})\/(.+)$/.exec(rest);
		if (from) {
			client = from[1]!;
			rest = from[2]!;
		}
		let commandId: string | null = null;
		if (rest === "notify") commandId = "notify.raise";
		else if (rest.startsWith("cmd/")) commandId = rest.slice(4);
		if (!commandId) return;
		const source = client ? `mqtt:${client}` : "mqtt";
		let replyTo = packet.properties?.responseTopic;
		if (
			replyTo &&
			!isSafeResponseTopic(replyTo, this.root, [
				this.o.baseTopic ?? DEFAULT_BASE_TOPIC,
				this.haPrefix,
			])
		) {
			this.o.log.warn("MQTT response topic refused", { commandId });
			replyTo = undefined;
		}
		const reply: PendingReply | null = replyTo
			? {
					responseTopic: replyTo,
					...(packet.properties?.correlationData
						? { correlationData: packet.properties.correlationData }
						: {}),
				}
			: null;
		const respond = (result: CommandResult) =>
			reply && this.reply(reply, result);

		if (!TOPIC_COMMAND.test(commandId)) {
			respond({
				status: "rejected",
				reason: "unknown-command",
				message: "Invalid command topic",
			});
			return;
		}
		if (!this.allow(source)) {
			this.o.log.warn("MQTT request rate-limited", { commandId, source });
			respond({
				status: "rejected",
				reason: "rate-limited",
				message: "Too many requests",
			});
			return;
		}
		if (payload.length > this.maxPayloadBytes) {
			this.o.log.warn("MQTT request too large", {
				commandId,
				bytes: payload.length,
			});
			respond({
				status: "rejected",
				reason: "invalid-args",
				message: "Payload too large",
			});
			return;
		}
		let args: unknown = {};
		if (payload.length > 0) {
			try {
				args = JSON.parse(payload.toString("utf8"));
			} catch {
				respond({
					status: "rejected",
					reason: "invalid-args",
					message: "Payload is not JSON",
				});
				return;
			}
		}
		const result = await this.o.commands.invoke(commandId, args, {
			channel: "mqtt",
			source,
		});
		if (result.status === "pending" && reply)
			this.pendingReplies.set(result.requestId, reply);
		respond(result);
	}

	private get haEnabled(): boolean {
		return this.o.homeAssistant?.enabled !== false;
	}

	private get haPrefix(): string {
		return this.o.homeAssistant?.prefix ?? DEFAULT_DISCOVERY_PREFIX;
	}

	private publishDiscovery(): void {
		if (!this.o.client.connected) return;
		const payload = discoveryPayload(
			this.o.instanceId,
			this.root,
			this.o.version ?? "0.0.0",
		);
		try {
			this.o.client.publish(
				discoveryTopic(this.haPrefix, this.o.instanceId),
				JSON.stringify(payload),
				{
					qos: 1,
					retain: true,
				},
			);
		} catch (error) {
			this.o.log.warn("MQTT discovery publish failed", { error });
		}
	}

	private publishSummary(): void {
		const text = JSON.stringify(haSummary(this.o.state));
		// Its sources change more often than it does, a playing position above all.
		if (text === this.summary || !this.o.client.connected) return;
		this.summary = text;
		this.publish("ha/state", text, { qos: 1, retain: true });
	}

	/** Adapter topics for Home Assistant switches and buttons (plain payloads). */
	private async onHaMessage(rest: string, payload: Buffer): Promise<void> {
		if (rest === "state") return; // our own summary
		const [entity = "", action = ""] = rest.split("/");
		if (!this.allow("mqtt")) {
			this.o.log.warn("MQTT request rate-limited", { entity });
			return;
		}
		if (payload.length > 64) return;
		const mapped = haCommand(
			entity,
			action,
			payload.toString("utf8"),
			this.o.state,
		);
		if (!mapped) return;
		const result = await this.o.commands.invoke(mapped.commandId, mapped.args, {
			channel: "mqtt",
			source: "mqtt",
		});
		if (result.status !== "ok")
			this.o.log.info("Home Assistant request not completed", {
				entity,
				result: result.status,
			});
	}

	/** Publish `result` on the requester's response topic; a deferred answer names its request. */
	private reply(
		reply: PendingReply,
		result: CommandResult & { requestId?: string },
	): void {
		if (!this.o.client.connected) return;
		const properties: MqttPublishOptions["properties"] = {
			contentType: "application/json",
		};
		if (reply.correlationData)
			properties.correlationData = reply.correlationData;
		try {
			// Response topics are chosen by the requester; they are published as given.
			this.o.client.publish(reply.responseTopic, JSON.stringify(result), {
				qos: 1,
				properties,
			});
		} catch (error) {
			this.o.log.warn("MQTT reply failed", { error });
		}
	}

	/** A rate limit per source: each identified client, plus one shared by unidentified ones. */
	private allow(source: string): boolean {
		const now = this.now();
		let window = this.windows.get(source);
		if (!window || now - window.start >= this.rateLimit.windowMs) {
			window = { start: now, count: 0 };
			this.windows.set(source, window);
		}
		window.count++;
		if (this.windows.size > 256) this.windows.clear();
		return window.count <= this.rateLimit.requests;
	}
}
