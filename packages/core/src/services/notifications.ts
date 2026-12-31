/**
 * Notifications (design 4.4, ADR-038): urgency, presentation order, deduplication by key,
 * timeouts, downgrade of unanswered interrupts, and the notification center's history.
 *
 * Every notification times out by default. Its expiry is set when it is raised, from its own
 * `timeoutMs` or the policy's default for its urgency, and is kept when an interrupt is
 * downgraded: a doorbell becomes a notice after 2 minutes and still ends 10 minutes after the
 * ring. The administrator may set an urgency to never time out (a null default); a sender's own
 * `timeoutMs` still applies.
 *
 * State:
 * - `notifications.active`: every active notification, newest first;
 * - `notifications.presented`: what the UI shows now: toasts (info), notices, the current alarm
 *   and the current interrupt, with how many interrupts are queued behind it;
 * - `notifications.history`: every notification that has ended, newest first, until it is
 *   archived (at most 100, archived by themselves after 7 days), and how many ended without
 *   anyone dismissing or acting on them since the center was last opened. Info toasts raised
 *   from the UI are feedback to the person at the screen and are not kept. Neither are timer
 *   alarms, which show until dismissed (ADR-044), nor interrupts if the administrator says so.
 *   A repeated interrupt (one visitor ringing again) keeps one entry, its latest.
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
	/** It is a reminder (ADR-051). Only the hub's own reminders say this; no command takes it. */
	reminder?: NoticedReminder;
}

export interface NoticedReminder {
	/** When it was for (epoch ms). */
	at: number;
	/** Whom it is for. */
	person?: string;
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
	/**
	 * When it times out (epoch ms), or null when it does not. Kept when an interrupt is
	 * downgraded.
	 */
	expiresAt: number | null;
}

/** How a notification ended: `expired` and `replaced` mean nobody dismissed or acted on it. */
export type EndReason = "dismissed" | "acted" | "expired" | "replaced";

/** An ended notification in the notification center (ADR-038). */
export interface NotificationRecord {
	id: string;
	key?: string;
	/** The urgency it was raised with: a downgraded doorbell is still an interrupt here. */
	urgency: Urgency;
	title: string;
	body?: string;
	source: string;
	raisedAt: number;
	endedAt: number;
	ended: EndReason;
	/** When an unanswered interrupt became a notice. */
	downgradedAt?: number;
	reminder?: NoticedReminder;
	/** Nobody dismissed or acted on it: it counts toward the badge until the center is opened. */
	unattended: boolean;
	/** The center has been opened since it ended. */
	seen: boolean;
}

export interface NotificationHistory {
	items: NotificationRecord[];
	/** Unattended entries not yet seen: the badge on Apps and the center's button. */
	unseen: number;
}

/** The persisted history (the `notification-history` document). */
export interface NotificationHistoryDocument {
	items: NotificationRecord[];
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
	/**
	 * Default lifetime per urgency in ms (by default rising with severity, but any order is
	 * honoured); an interrupt's counts from the
	 * ring, through its downgrade. Set by the administrator (`notifications` in config.jsonc).
	 */
	defaultTimeoutMs: Record<Urgency, number | null>;
	/** MQTT client sources (`mqtt:<clientId>`) allowed to raise alarm and interrupt. */
	mqttAlarmAllowlist: string[];
	/** Also allow them from unidentified MQTT clients (ADR-018). Off by default. */
	allowUnidentifiedAlarms: boolean;
	/** The most entries the notification center keeps; the oldest are archived first. */
	historyLimit: number;
	/** Entries older than this are archived by themselves. */
	historyMaxAgeMs: number;
	maxActive: number;
	/** Keep ended interrupts, such as the doorbell, in the notification center (ADR-044). */
	keepInterrupts: boolean;
}

export const DEFAULT_NOTIFICATION_POLICY: NotificationPolicy = {
	defaultTimeoutMs: {
		info: 5_000,
		notice: 5 * 60_000,
		alarm: 10 * 60_000,
		interrupt: 10 * 60_000,
	},
	mqttAlarmAllowlist: [],
	allowUnidentifiedAlarms: false,
	historyLimit: 100,
	historyMaxAgeMs: 7 * 24 * 60 * 60_000,
	maxActive: 50,
	keepInterrupts: true,
};

/**
 * An interrupt raised again under the same key this soon after the last one ended is the same
 * event: another press, or a second route delivering it after someone dismissed the first.
 */
const SAME_EVENT_MS = 60_000;

/** A finished timer's alarm (`Core.raiseTimerAlarm`). The timer itself stays until dismissed. */
export const isTimerAlarm = (n: { key?: string; source: string }): boolean =>
	n.source === "core:timers" && !!n.key?.startsWith("timer:");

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

export class NotificationService {
	private readonly active = new Map<string, ActiveNotification>();
	private readonly timers = new Map<string, unknown>();
	private history: NotificationRecord[] = [];
	private persistHistory: ((doc: NotificationHistoryDocument) => void) | null =
		null;
	/** Archives the oldest entry when it reaches the maximum age. */
	private ageTimer: unknown = undefined;
	private counter = 0;
	/** Quiet the notifications that sound; false when none does. Set by the core. */
	silence: () => boolean = () => false;

	constructor(
		private readonly state: StateTree,
		private readonly events: EventBus,
		private readonly clock: Clock,
		private policy: NotificationPolicy = DEFAULT_NOTIFICATION_POLICY,
	) {
		this.publish();
	}

	/** Applies to notifications raised from now on; those showing keep their expiry. */
	setPolicy(patch: Partial<NotificationPolicy>): void {
		this.policy = { ...this.policy, ...patch };
		this.publish();
	}

	/** The saved history, at start-up. Entries that are too old are archived at once. */
	restore(doc: NotificationHistoryDocument): void {
		this.history = doc.items
			.filter((r) => isRecord(r) && !isTimerAlarm(r))
			.sort((a, b) => b.endedAt - a.endedAt);
		this.publish();
	}

	setPersistence(save: (doc: NotificationHistoryDocument) => void): void {
		this.persistHistory = save;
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
		registry.register<Record<string, never>, void>({
			commandId: "notify.silence",
			// "Stop" for the doorbell or an alarm notification: its sound ends and it stays on
			// screen, so that nobody loses the camera picture (ADR-047).
			exposure: ["ui", "voice"],
			args: { type: "object", additionalProperties: false, properties: {} },
			handler: () => {
				if (!this.silence())
					throw new CommandError("nothing-sounding", "Nothing is sounding");
			},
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
		registry.register<{ id?: string }, void>({
			commandId: "notify.archive",
			// From the notification center on the device only (ADR-038): one entry, or without an
			// id every entry.
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				properties: { id: { type: "string", minLength: 1 } },
			},
			handler: ({ id }) => this.archive(id),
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
				// An update starts the timeout again, except an interrupt's, which counts from the ring.
				expiresAt:
					existing.urgency === "interrupt" && input.urgency === "interrupt"
						? existing.expiresAt
						: this.expiryFrom(now, input),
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
		if (input.urgency === "interrupt" && input.key)
			this.forgetEarlier(input.key, now);
		if (this.active.size >= this.policy.maxActive) this.evictOldestLow();
		const id = `n-${now.toString(36)}-${(++this.counter).toString(36)}`;
		const notification: ActiveNotification = {
			...input,
			id,
			source: ctx.source,
			channel: ctx.channel,
			raisedAt: now,
			updatedAt: now,
			expiresAt: this.expiryFrom(now, input),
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

	/** The one that shows under a key, if any. */
	activeWith(key: string): ActiveNotification | undefined {
		return [...this.active.values()].find((n) => n.key === key);
	}

	/**
	 * Somebody saw to what is under a key, elsewhere: it goes, and one in the center that nobody had
	 * answered no longer counts as that.
	 */
	attend(key: string): void {
		const showing = this.activeWith(key);
		if (showing) this.end(showing.id, "acted");
		if (!this.history.some((r) => r.key === key && r.unattended)) return;
		this.history = this.history.map((r) =>
			r.key === key && r.unattended
				? { ...r, ended: "acted", unattended: false, seen: true }
				: r,
		);
		this.changedHistory();
	}

	/** Nobody can answer what is under a key any more: it ends as if its time were up. */
	lapse(key: string): void {
		const showing = this.activeWith(key);
		if (showing) this.end(showing.id, "expired");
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
				if (n.urgency === "info" && !this.timers.has(n.id)) {
					// Its timeout starts once it can be seen.
					const shown = {
						...n,
						expiresAt: this.expiryFrom(this.clock.now(), n),
					};
					this.active.set(n.id, shown);
					this.arm(shown, true);
				}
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
		if (this.ageTimer !== undefined) this.clock.clearTimeout(this.ageTimer);
		this.ageTimer = undefined;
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
		if (!this.history.some((r) => !r.seen)) return;
		this.history = this.history.map((r) => (r.seen ? r : { ...r, seen: true }));
		this.changedHistory();
	}

	/** Archive one ended notification, or all of them: they leave the center for good. */
	private archive(id?: string): void {
		if (id !== undefined && !this.history.some((r) => r.id === id))
			throw new CommandError("not-found", "No such notification");
		this.history =
			id === undefined ? [] : this.history.filter((r) => r.id !== id);
		this.changedHistory();
	}

	/**
	 * When a notification shown from `now` times out: its own `timeoutMs`, else the default for its
	 * urgency, or null when the administrator set that urgency to never time out.
	 */
	private expiryFrom(
		now: number,
		n: { urgency: Urgency; timeoutMs?: number },
	): number | null {
		const timeout = n.timeoutMs ?? this.policy.defaultTimeoutMs[n.urgency];
		return timeout === null ? null : now + timeout;
	}

	/**
	 * Start or restart the notification's timer: an interrupt's downgrade while that is due before
	 * its expiry, otherwise its expiry.
	 */
	private arm(n: ActiveNotification, fresh: boolean): void {
		const previous = this.timers.get(n.id);
		if (previous !== undefined) this.clock.clearTimeout(previous);
		this.timers.delete(n.id);
		const now = this.clock.now();
		if (n.urgency === "interrupt") {
			const after = n.interruptPolicy?.downgradeAfterMs;
			const at = after === undefined ? undefined : n.raisedAt + after;
			if (
				at !== undefined &&
				(n.expiresAt === null || at < n.expiresAt) &&
				(fresh || n.downgradedAt === undefined)
			) {
				this.timers.set(
					n.id,
					this.clock.setTimeout(() => this.downgrade(n.id), at - now),
				);
				return;
			}
		}
		// A toast raised during wipe mode waits to be seen before its timeout starts.
		if (this.held && n.urgency === "info") return;
		const expiresAt = n.expiresAt;
		if (expiresAt === null) return;
		this.timers.set(
			n.id,
			this.clock.setTimeout(
				() => this.end(n.id, "expired"),
				Math.max(0, expiresAt - now),
			),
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
		// It still ends when the interrupt would have.
		this.arm(downgraded, false);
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
		// An info toast raised from the screen confirms what the person there just did (for
		// example "The photo frame now shows Sam"), so it is not kept.
		const feedback = n.urgency === "info" && n.channel === "ui";
		const interrupt = n.urgency === "interrupt" || n.downgradedAt !== undefined;
		const kept =
			!feedback &&
			!isTimerAlarm(n) &&
			(!interrupt || this.policy.keepInterrupts);
		if (kept) this.record(n, reason);
		else this.publish();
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

	private record(n: ActiveNotification, reason: EndReason): void {
		const unattended = reason === "expired" || reason === "replaced";
		const entry: NotificationRecord = {
			id: n.id,
			// A downgraded interrupt is kept as what it was raised as.
			urgency: n.downgradedAt !== undefined ? "interrupt" : n.urgency,
			title: n.title,
			source: n.source,
			raisedAt: n.raisedAt,
			endedAt: this.clock.now(),
			ended: reason,
			unattended,
			// Only an unattended one waits to be seen; the rest never count toward the badge.
			seen: !unattended,
		};
		if (n.key !== undefined) entry.key = n.key;
		if (n.body !== undefined) entry.body = n.body;
		if (n.downgradedAt !== undefined) entry.downgradedAt = n.downgradedAt;
		if (n.reminder) entry.reminder = n.reminder;
		this.history = [entry, ...this.history];
		this.changedHistory();
	}

	/** An interrupt that repeats takes over its earlier entry: one event, one entry. */
	private forgetEarlier(key: string, now: number): void {
		const kept = this.history.filter(
			(r) =>
				r.key !== key ||
				r.urgency !== "interrupt" ||
				now - r.endedAt > SAME_EVENT_MS,
		);
		if (kept.length === this.history.length) return;
		this.history = kept;
		this.changedHistory();
	}

	private changedHistory(): void {
		this.publish();
		this.persistHistory?.({ items: this.history });
	}

	/** Archive entries past the limit or the maximum age; true when any went. */
	private prune(): boolean {
		const oldest = this.clock.now() - this.policy.historyMaxAgeMs;
		const kept = this.history
			.filter((r) => r.endedAt > oldest)
			.slice(0, this.policy.historyLimit);
		const pruned = kept.length !== this.history.length;
		this.history = kept;
		return pruned;
	}

	/** Wake when the oldest entry reaches the maximum age, to archive it. */
	private scheduleAgeing(): void {
		if (this.ageTimer !== undefined) this.clock.clearTimeout(this.ageTimer);
		this.ageTimer = undefined;
		const last = this.history[this.history.length - 1];
		if (!last) return;
		this.ageTimer = this.clock.setTimeout(
			() => {
				this.ageTimer = undefined;
				this.publish();
			},
			Math.max(
				1_000,
				last.endedAt + this.policy.historyMaxAgeMs - this.clock.now() + 1,
			),
		);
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
		if (this.prune()) this.persistHistory?.({ items: this.history });
		this.scheduleAgeing();
		this.state.batch(() => {
			this.state.set(
				"notifications.active",
				[...this.active.values()].sort(
					(a, b) =>
						RANK[b.urgency] - RANK[a.urgency] || b.raisedAt - a.raisedAt,
				),
			);
			this.state.set("notifications.presented", this.presented());
			this.state.set("notifications.history", {
				items: this.history,
				unseen: this.history.filter((r) => r.unattended && !r.seen).length,
			} satisfies NotificationHistory);
		});
	}
}

const END_REASONS: readonly EndReason[] = [
	"dismissed",
	"acted",
	"expired",
	"replaced",
];

/** A saved entry this build can show; others are dropped on restore. */
function isRecord(v: unknown): v is NotificationRecord {
	if (!v || typeof v !== "object") return false;
	const r = v as Partial<NotificationRecord>;
	return (
		typeof r.id === "string" &&
		typeof r.title === "string" &&
		typeof r.source === "string" &&
		typeof r.raisedAt === "number" &&
		typeof r.endedAt === "number" &&
		typeof r.unattended === "boolean" &&
		typeof r.seen === "boolean" &&
		URGENCIES.includes(r.urgency as Urgency) &&
		END_REASONS.includes(r.ended as EndReason)
	);
}
