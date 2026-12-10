/**
 * Notifications (design 4.4): urgency, presentation order, deduplication by key, timeouts,
 * downgrade of unanswered interrupts, and the missed list.
 *
 * State:
 * - `notifications.active`: every active notification, newest first;
 * - `notifications.presented`: what the UI shows now: toasts (info), notices, the current alarm
 *   and the current interrupt, with how many interrupts are queued behind it;
 * - `notifications.missed`: info toasts that self-dismissed and notices or alarms that ended
 *   without anyone acting, the last 20 within 24 hours, with an unseen count. Info toasts raised
 *   from the UI are feedback to the person at the screen and never missed.
 *
 * Media pausing, wipe mode and camera content are applied by their owners on the events this
 * service emits (`notification.raised`, `.updated`, `.ended`, `.downgraded`).
 */

import type { Clock } from "../clock";
import {
	CommandError,
	type CallContext,
	type CommandRegistry,
} from "../commands/registry";
import type { EventBus } from "../events";
import type { JsonSchema } from "../schema";
import type { StateTree } from "../state";

export const URGENCIES = ["info", "notice", "alarm", "interrupt"] as const;
export type Urgency = (typeof URGENCIES)[number];

export interface NotificationAction {
	id: string;
	label: string;
	commandId: string;
	args?: unknown;
}

export interface NotificationInput {
	key?: string;
	urgency: Urgency;
	title: string;
	body?: string;
	content?: { kind: "camera" | "widget" | "none"; ref?: string };
	actions?: NotificationAction[];
	timeoutMs?: number;
	interruptPolicy?: {
		pauseMedia: boolean;
		resumeOnDismiss: boolean;
		downgradeAfterMs?: number;
	};
}

export interface ActiveNotification extends NotificationInput {
	id: string;
	source: string;
	/** The channel that raised it. */
	channel: CallContext["channel"];
	raisedAt: number;
	updatedAt: number;
	/** Set when an unanswered interrupt became a notice. */
	downgradedAt?: number;
}

export interface MissedNotification {
	id: string;
	urgency: Urgency;
	title: string;
	body?: string;
	source: string;
	raisedAt: number;
	endedAt: number;
}

export interface PresentedNotifications {
	toasts: ActiveNotification[];
	notices: ActiveNotification[];
	alarm: ActiveNotification | null;
	alarmsWaiting: number;
	interrupt: ActiveNotification | null;
	interruptsWaiting: number;
}

export interface NotificationPolicy {
	/** Default lifetime per urgency in ms; null means until dismissed. */
	defaultTimeoutMs: Record<Urgency, number | null>;
	/** MQTT client sources (`mqtt:<clientId>`) allowed to raise alarm and interrupt. */
	mqttAlarmAllowlist: string[];
	/** Also allow them from unidentified MQTT clients (ADR-018). Off by default. */
	allowUnidentifiedAlarms: boolean;
	missedLimit: number;
	missedMaxAgeMs: number;
	maxActive: number;
}

export const DEFAULT_NOTIFICATION_POLICY: NotificationPolicy = {
	defaultTimeoutMs: {
		info: 5_000,
		notice: null,
		alarm: 10 * 60_000,
		interrupt: null,
	},
	mqttAlarmAllowlist: [],
	allowUnidentifiedAlarms: false,
	missedLimit: 20,
	missedMaxAgeMs: 24 * 60 * 60_000,
	maxActive: 50,
};

const RANK: Record<Urgency, number> = {
	info: 0,
	notice: 1,
	alarm: 2,
	interrupt: 3,
};

const ACTION_SCHEMA: JsonSchema = {
	type: "object",
	additionalProperties: false,
	required: ["id", "label", "commandId"],
	properties: {
		id: { type: "string", minLength: 1, maxLength: 32 },
		label: { type: "string", minLength: 1, maxLength: 40 },
		commandId: { type: "string", minLength: 1, maxLength: 128 },
		args: {},
	},
};

export const NOTIFICATION_SCHEMA: JsonSchema = {
	type: "object",
	additionalProperties: false,
	required: ["urgency", "title"],
	properties: {
		key: { type: "string", minLength: 1, maxLength: 128 },
		urgency: { type: "string", enum: [...URGENCIES] },
		title: { type: "string", minLength: 1, maxLength: 80 },
		body: { type: "string", maxLength: 500 },
		content: {
			type: "object",
			additionalProperties: false,
			required: ["kind"],
			properties: {
				kind: { type: "string", enum: ["camera", "widget", "none"] },
				ref: { type: "string", maxLength: 256 },
			},
		},
		actions: { type: "array", maxItems: 3, items: ACTION_SCHEMA },
		timeoutMs: { type: "integer", minimum: 1000, maximum: 24 * 60 * 60_000 },
		interruptPolicy: {
			type: "object",
			additionalProperties: false,
			required: ["pauseMedia", "resumeOnDismiss"],
			properties: {
				pauseMedia: { type: "boolean" },
				resumeOnDismiss: { type: "boolean" },
				downgradeAfterMs: {
					type: "integer",
					minimum: 1000,
					maximum: 24 * 60 * 60_000,
				},
			},
		},
	},
};

type EndReason = "dismissed" | "acted" | "expired" | "replaced";

export class NotificationService {
	private readonly active = new Map<string, ActiveNotification>();
	private readonly timers = new Map<string, unknown>();
	private missed: MissedNotification[] = [];
	private unseen = 0;
	private counter = 0;

	constructor(
		private readonly state: StateTree,
		private readonly events: EventBus,
		private readonly clock: Clock,
		private policy: NotificationPolicy = DEFAULT_NOTIFICATION_POLICY,
	) {
		this.publish();
	}

	setPolicy(patch: Partial<NotificationPolicy>): void {
		this.policy = { ...this.policy, ...patch };
	}

	registerCommands(registry: CommandRegistry): void {
		registry.register<NotificationInput, { id: string; updated: boolean }>({
			commandId: "notify.raise",
			exposure: ["ui", "mqtt", "plugin"],
			args: NOTIFICATION_SCHEMA,
			handler: (input, ctx) => this.raise(input, ctx),
		});
		registry.register<{ id?: string; key?: string }, void>({
			commandId: "notify.dismiss",
			exposure: ["ui", "mqtt"],
			args: {
				type: "object",
				additionalProperties: false,
				properties: {
					id: { type: "string", minLength: 1 },
					key: { type: "string", minLength: 1 },
				},
			},
			handler: ({ id, key }) => this.dismiss(id, key),
		});
		registry.register<{ id: string; actionId: string }, unknown>({
			commandId: "notify.act",
			// Runs a notification's action from the device. UI-only: not in the v1 table.
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["id", "actionId"],
				properties: { id: { type: "string" }, actionId: { type: "string" } },
			},
			handler: ({ id, actionId }, ctx) => this.act(registry, id, actionId, ctx),
		});
		registry.register<Record<string, never>, void>({
			commandId: "notify.seen",
			exposure: ["ui"],
			args: { type: "object", additionalProperties: false, properties: {} },
			handler: () => this.markSeen(),
		});
	}

	raise(
		input: NotificationInput,
		ctx: CallContext,
	): { id: string; updated: boolean } {
		if (
			ctx.channel === "mqtt" &&
			(input.urgency === "alarm" || input.urgency === "interrupt") &&
			!this.policy.mqttAlarmAllowlist.includes(ctx.source) &&
			!(this.policy.allowUnidentifiedAlarms && ctx.source === "mqtt")
		) {
			throw new CommandError(
				"not-allowlisted",
				"This MQTT client may only raise info and notice",
			);
		}
		const now = this.clock.now();
		const existing = input.key
			? [...this.active.values()].find((n) => n.key === input.key)
			: undefined;
		if (existing?.downgradedAt !== undefined && input.urgency === "interrupt") {
			// The earlier ring went unanswered; this is a new one, and alerts again.
			this.end(existing.id, "replaced");
		} else if (existing) {
			// Same key updates in place: no new alert, no second copy (design 4.4).
			const updated: ActiveNotification = {
				...existing,
				...input,
				updatedAt: now,
			};
			this.active.set(existing.id, updated);
			this.arm(updated, false);
			this.publish();
			this.events.emit("notification.updated", {
				id: existing.id,
				key: input.key,
				urgency: updated.urgency,
			});
			return { id: existing.id, updated: true };
		}
		if (this.active.size >= this.policy.maxActive) this.evictOldestLow();
		const id = `n-${now.toString(36)}-${(++this.counter).toString(36)}`;
		const notification: ActiveNotification = {
			...input,
			id,
			source: ctx.source,
			channel: ctx.channel,
			raisedAt: now,
			updatedAt: now,
		};
		this.active.set(id, notification);
		this.arm(notification, true);
		this.publish();
		this.events.emit("notification.raised", {
			id,
			urgency: input.urgency,
			key: input.key,
			source: ctx.source,
			...(input.interruptPolicy
				? { pauseMedia: input.interruptPolicy.pauseMedia }
				: {}),
		});
		return { id, updated: false };
	}

	dismiss(id?: string, key?: string): void {
		const target = id
			? this.active.get(id)
			: [...this.active.values()].find((n) => n.key === key);
		if (!target) throw new CommandError("not-active", "No such notification");
		this.end(target.id, "dismissed");
	}

	/** Dismiss by key if active; used by owners such as timers. Returns false if none. */
	dismissKey(key: string): boolean {
		const target = [...this.active.values()].find((n) => n.key === key);
		if (!target) return false;
		this.end(target.id, "dismissed");
		return true;
	}

	private held = false;

	/**
	 * While held (wipe mode, design 7.3), toasts and notices wait: they are not presented and
	 * info toasts do not time out. Alarms and interrupts are unaffected; they end wipe mode.
	 */
	setHeld(held: boolean): void {
		if (held === this.held) return;
		this.held = held;
		if (!held)
			for (const n of this.active.values())
				if (n.urgency === "info" && !this.timers.has(n.id)) this.arm(n, true);
		this.publish();
	}

	presented(): PresentedNotifications {
		const all = [...this.active.values()].sort(
			(a, b) => b.raisedAt - a.raisedAt,
		);
		const interrupts = all
			.filter((n) => n.urgency === "interrupt")
			.sort((a, b) => a.raisedAt - b.raisedAt);
		const alarms = all
			.filter((n) => n.urgency === "alarm")
			.sort((a, b) => a.raisedAt - b.raisedAt);
		return {
			toasts: this.held
				? []
				: all.filter((n) => n.urgency === "info").slice(0, 3),
			notices: this.held ? [] : all.filter((n) => n.urgency === "notice"),
			alarm: alarms[0] ?? null,
			alarmsWaiting: Math.max(0, alarms.length - 1),
			interrupt: interrupts[0] ?? null,
			interruptsWaiting: Math.max(0, interrupts.length - 1),
		};
	}

	dispose(): void {
		for (const t of this.timers.values()) this.clock.clearTimeout(t);
		this.timers.clear();
	}

	private async act(
		registry: CommandRegistry,
		id: string,
		actionId: string,
		ctx: CallContext,
	): Promise<unknown> {
		const n = this.active.get(id);
		const action = n?.actions?.find((a) => a.id === actionId);
		if (!n || !action)
			throw new CommandError(
				"not-active",
				"That action is no longer available",
			);
		// The action's command passes its own exposure and confirmation checks (design 6).
		const result = await registry.invoke(
			action.commandId,
			action.args ?? {},
			ctx,
		);
		if (result.status === "ok" && this.active.has(id)) this.end(id, "acted");
		return result;
	}

	private markSeen(): void {
		this.unseen = 0;
		this.publish();
	}

	/** Start or restart the notification's timeout or downgrade timer. */
	private arm(n: ActiveNotification, fresh: boolean): void {
		const previous = this.timers.get(n.id);
		if (previous !== undefined) this.clock.clearTimeout(previous);
		this.timers.delete(n.id);
		if (n.urgency === "interrupt") {
			const after = n.interruptPolicy?.downgradeAfterMs;
			if (after !== undefined && (fresh || n.downgradedAt === undefined))
				this.timers.set(
					n.id,
					this.clock.setTimeout(
						() => this.downgrade(n.id),
						after - (this.clock.now() - n.raisedAt),
					),
				);
			return;
		}
		const timeout = n.timeoutMs ?? this.policy.defaultTimeoutMs[n.urgency];
		if (timeout === null || timeout === undefined) return;
		// A toast raised during wipe mode waits to be seen before its timeout starts.
		if (this.held && n.urgency === "info") return;
		this.timers.set(
			n.id,
			this.clock.setTimeout(() => this.end(n.id, "expired"), timeout),
		);
	}

	/** An unanswered interrupt becomes a notice that records when it happened (design 4.4). */
	private downgrade(id: string): void {
		const n = this.active.get(id);
		if (!n || n.urgency !== "interrupt") return;
		const downgraded: ActiveNotification = {
			...n,
			urgency: "notice",
			downgradedAt: this.clock.now(),
		};
		this.active.set(id, downgraded);
		this.timers.delete(id);
		this.publish();
		this.events.emit("notification.downgraded", { id, key: n.key });
	}

	private end(id: string, reason: EndReason): void {
		const n = this.active.get(id);
		if (!n) return;
		const t = this.timers.get(id);
		if (t !== undefined) this.clock.clearTimeout(t);
		this.timers.delete(id);
		this.active.delete(id);
		const missed = reason === "expired" || reason === "replaced";
		// An info toast raised from the screen confirms what the person there just did (for
		// example "The photo frame now shows Sam"), so it is never missed.
		const feedback = n.urgency === "info" && n.channel === "ui";
		if (missed && n.urgency !== "interrupt" && !feedback) this.addMissed(n);
		this.publish();
		this.events.emit("notification.ended", {
			id,
			key: n.key,
			reason,
			urgency: n.urgency,
			...(n.interruptPolicy
				? { resumeMedia: n.interruptPolicy.resumeOnDismiss }
				: {}),
		});
	}

	private addMissed(n: ActiveNotification): void {
		const now = this.clock.now();
		const entry: MissedNotification = {
			id: n.id,
			urgency: n.urgency,
			title: n.title,
			source: n.source,
			raisedAt: n.raisedAt,
			endedAt: now,
		};
		if (n.body !== undefined) entry.body = n.body;
		this.missed = [entry, ...this.missed]
			.filter((m) => now - m.endedAt <= this.policy.missedMaxAgeMs)
			.slice(0, this.policy.missedLimit);
		this.unseen = Math.min(this.unseen + 1, this.missed.length);
	}

	/** Keep the active set bounded: drop the oldest info, then notice. */
	private evictOldestLow(): void {
		for (const urgency of ["info", "notice"] as const) {
			const oldest = [...this.active.values()]
				.filter((n) => n.urgency === urgency)
				.sort((a, b) => a.raisedAt - b.raisedAt)[0];
			if (oldest) {
				this.end(oldest.id, "replaced");
				return;
			}
		}
		throw new CommandError(
			"too-many-notifications",
			"Too many active notifications",
		);
	}

	private publish(): void {
		const now = this.clock.now();
		this.missed = this.missed.filter(
			(m) => now - m.endedAt <= this.policy.missedMaxAgeMs,
		);
		this.unseen = Math.min(this.unseen, this.missed.length);
		this.state.batch(() => {
			this.state.set(
				"notifications.active",
				[...this.active.values()].sort(
					(a, b) =>
						RANK[b.urgency] - RANK[a.urgency] || b.raisedAt - a.raisedAt,
				),
			);
			this.state.set("notifications.presented", this.presented());
			this.state.set("notifications.missed", {
				items: this.missed,
				unseen: this.unseen,
			});
		});
	}
}
