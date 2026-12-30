/**
 * Timers (design 4.5). A timer stores an absolute end time, so it survives restarts and other
 * instances can show it. Published at `timers.items`; the MQTT bridge publishes each one
 * retained at `skyhold/<id>/timers/<timerId>`.
 *
 * Transitions are persisted immediately (ADR-009). A finished timer stays `finished` until it
 * is dismissed; the alarm itself (sound, notification) is raised by its consumers on the
 * `timer.finished` event.
 *
 * These are the timers that the hub counts and rings for, whichever source they are kept on
 * (ADR-049): `timer-list.ts` is told of each change made here, and makes those made on the list.
 */

import type { Clock } from "../clock";
import {
	CommandError,
	type CallContext,
	type CommandRegistry,
} from "../commands/registry";
import type { EventBus } from "../events";
import type { Logger } from "../log";
import type { JsonSchema } from "../schema";
import type { StateTree } from "../state";
import type { TimerListDocument } from "./timer-list";

export type TimerState = "running" | "paused" | "finished";

export interface TimerOrigin {
	/** Hub instance that started it. */
	instanceId: string;
	widgetId?: string;
	/** Free-form step reference, for example a recipe step. */
	step?: string;
}

export interface Timer {
	id: string;
	label?: string;
	/** As it was set, whatever time it was given since. */
	durationMs: number;
	/** The longest that it ever had left, when that is more. */
	totalMs?: number;
	state: TimerState;
	/** Epoch ms when it finishes (running) or finished (finished). */
	endsAt?: number;
	/** Time left when paused. */
	remainingMs?: number;
	createdAt: number;
	origin: TimerOrigin;
}

export interface TimersDocument {
	timers: Timer[];
	/** Recently started timers, newest first, for one-tap starts. */
	recent?: RecentTimer[];
	/** The list that they are kept on, and what is known of them there (`timer-list.ts`). */
	list?: TimerListDocument;
}

/** How much time a timer has: until when it runs, or what is left of it. */
export type TimerTime = Pick<
	Timer,
	"state" | "endsAt" | "remainingMs" | "totalMs"
>;

/** What someone did with a timer here. One that has ended is told as it was before. */
export type TimerUse = "started" | "changed" | "ended";

export interface RecentTimer {
	label?: string;
	durationMs: number;
}

export const MAX_RECENT = 6;

export const MAX_TIMERS = 20;
export const MAX_DURATION_MS = 24 * 60 * 60_000;

/** What is left of a timer. */
export function timeLeft(
	t: { state: string; endsAt?: number; remainingMs?: number },
	now: number,
): number {
	if (t.state === "running") return Math.max(0, (t.endsAt ?? 0) - now);
	return t.state === "paused" ? (t.remainingMs ?? 0) : 0;
}

const timerIdArgs: JsonSchema = {
	type: "object",
	additionalProperties: false,
	required: ["timerId"],
	properties: { timerId: { type: "string", minLength: 1, maxLength: 64 } },
};

export class TimerService {
	private readonly timers = new Map<string, Timer>();
	private readonly handles = new Map<string, unknown>();
	private counter = 0;
	private recent: RecentTimer[] = [];
	private onChange: (() => void) | null = null;
	/** Someone used a timer here, which the list that it is on does not know; set by the core. */
	onUse: (timer: Timer, what: TimerUse) => void = () => {};

	constructor(
		private readonly instanceId: string,
		private readonly state: StateTree,
		private readonly events: EventBus,
		private readonly clock: Clock,
		private readonly log: Logger,
	) {
		this.publish();
	}

	setPersistence(onChange: () => void): void {
		this.onChange = onChange;
	}

	document(): TimersDocument {
		return { timers: [...this.timers.values()], recent: this.recent };
	}

	/** Restore after a restart; timers that ended while the app was off finish now. */
	restore(doc: TimersDocument): void {
		for (const t of doc.timers) {
			if (
				!t ||
				typeof t.id !== "string" ||
				!["running", "paused", "finished"].includes(t.state)
			)
				continue;
			this.timers.set(t.id, { ...t });
		}
		for (const t of this.timers.values())
			if (t.state === "running") this.schedule(t);
		this.recent = (doc.recent ?? [])
			.filter(
				(r) => r && typeof r.durationMs === "number" && r.durationMs >= 1000,
			)
			.slice(0, MAX_RECENT);
		this.publish();
	}

	get(id: string): Timer | undefined {
		return this.timers.get(id);
	}

	list(): Timer[] {
		return [...this.timers.values()].sort(
			(a, b) => this.sortKey(a) - this.sortKey(b),
		);
	}

	dispose(): void {
		for (const h of this.handles.values()) this.clock.clearTimeout(h);
		this.handles.clear();
	}

	registerCommands(registry: CommandRegistry): void {
		registry.register<
			{ durationMs: number; label?: string; origin?: Partial<TimerOrigin> },
			{ timerId: string }
		>({
			commandId: "timer.start",
			exposure: ["ui", "mqtt"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["durationMs"],
				properties: {
					durationMs: {
						type: "integer",
						minimum: 1000,
						maximum: MAX_DURATION_MS,
					},
					label: { type: "string", maxLength: 40 },
					origin: {
						type: "object",
						additionalProperties: false,
						properties: {
							widgetId: { type: "string", maxLength: 128 },
							step: { type: "string", maxLength: 64 },
						},
					},
				},
			},
			handler: (args, ctx) => ({
				timerId: this.start(args.durationMs, args.label, args.origin, ctx),
			}),
		});
		for (const [name, fn] of [
			["pause", (id: string) => this.pause(id)],
			["resume", (id: string) => this.resume(id)],
			["cancel", (id: string) => this.remove(id, "cancelled")],
			["dismiss", (id: string) => this.dismiss(id)],
		] as const) {
			registry.register<{ timerId: string }, void>({
				commandId: `timer.${name}`,
				// "Stop" ends a timer that rings (ADR-047); the rest follow ADR-049.
				exposure: name === "dismiss" ? ["ui", "mqtt", "voice"] : ["ui", "mqtt"],
				args: timerIdArgs,
				handler: ({ timerId }) => fn(timerId),
			});
		}
		registry.register<{ timerId: string; label: string }, void>({
			commandId: "timer.label",
			// Not in the v1 exposure table, so UI-only (design 4.5: label added afterwards).
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["timerId", "label"],
				properties: {
					timerId: { type: "string", minLength: 1 },
					label: { type: "string", maxLength: 40 },
				},
			},
			handler: ({ timerId, label }) => this.relabel(timerId, label),
		});
		registry.register<{ timerId: string; byMs: number }, void>({
			commandId: "timer.extend",
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["timerId", "byMs"],
				properties: {
					timerId: { type: "string", minLength: 1, maxLength: 64 },
					byMs: { type: "integer", minimum: 1000, maximum: MAX_DURATION_MS },
				},
			},
			handler: ({ timerId, byMs }) => this.extend(timerId, byMs),
		});
	}

	start(
		durationMs: number,
		label: string | undefined,
		origin: Partial<TimerOrigin> | undefined,
		ctx: CallContext,
		options: { remember?: boolean } = {},
	): string {
		if (this.timers.size >= MAX_TIMERS)
			throw new CommandError("too-many-timers", `At most ${MAX_TIMERS} timers`);
		const now = this.clock.now();
		const id = this.nextId();
		const timer: Timer = {
			id,
			durationMs,
			state: "running",
			endsAt: now + durationMs,
			createdAt: now,
			origin: { ...origin, instanceId: this.instanceId },
		};
		const trimmed = label?.trim();
		if (trimmed) timer.label = trimmed;
		if (options.remember !== false) this.remember(timer.label, durationMs);
		this.onUse(timer, "started");
		this.put(timer);
		this.events.emit("timer.started", {
			timerId: id,
			label: timer.label,
			durationMs,
			source: ctx.source,
		});
		return id;
	}

	pause(id: string): void {
		const t = this.require(id);
		if (t.state !== "running")
			throw new CommandError("not-running", "That timer is not running");
		this.change(t, "paused", timeLeft(t, this.clock.now()));
	}

	resume(id: string): void {
		const t = this.require(id);
		if (t.state !== "paused")
			throw new CommandError("not-paused", "That timer is not paused");
		this.change(t, "running", timeLeft(t, this.clock.now()));
	}

	/** Give a timer that has not finished more time. */
	extend(id: string, byMs: number): void {
		const t = this.require(id);
		if (t.state === "finished")
			throw new CommandError("finished", "That timer has finished");
		const leftMs = timeLeft(t, this.clock.now()) + byMs;
		if (leftMs > MAX_DURATION_MS)
			throw new CommandError("too-long", "A timer runs for a day at most");
		this.change(t, t.state, leftMs);
	}

	dismiss(id: string): void {
		const t = this.require(id);
		if (t.state !== "finished")
			throw new CommandError(
				"not-finished",
				"Only a finished timer can be dismissed",
			);
		this.remove(id, "dismissed");
	}

	relabel(id: string, label: string): void {
		const t = this.require(id);
		const next: Timer = { ...t };
		const trimmed = label.trim();
		if (trimmed) next.label = trimmed;
		else delete next.label;
		this.timers.set(id, next);
		this.commit();
	}

	/** One that was started on the list (ADR-049), which may have finished since. */
	adopt(
		timer: Omit<Timer, "id" | "origin"> & { origin?: TimerOrigin },
		source: string,
		options: { remember: boolean; isNew: boolean },
	): string {
		const id = this.nextId();
		const taken: Timer = {
			origin: { instanceId: this.instanceId },
			...timer,
			id,
		};
		if (options.remember) this.remember(taken.label, taken.durationMs);
		if (taken.state === "finished") this.finish(taken);
		else {
			this.put(taken);
			if (options.isNew)
				this.events.emit("timer.started", {
					timerId: id,
					label: taken.label,
					durationMs: taken.durationMs,
					source,
				});
		}
		return id;
	}

	/**
	 * Give a timer the time that it has on the list. One that has finished here runs again when it was
	 * given more there, and stops ringing.
	 */
	follow(id: string, time: TimerTime): void {
		const t = this.require(id);
		const { endsAt: _until, remainingMs: _left, totalMs: _total, ...rest } = t;
		if (time.state === "finished") return this.finish({ ...rest, ...time });
		this.put({ ...rest, ...time });
		if (t.state === "finished")
			this.events.emit("timer.restarted", { timerId: id, label: t.label });
	}

	/** It was cancelled on the list, or somebody stopped it ringing there. */
	end(id: string): void {
		const { state } = this.require(id);
		this.drop(id, state === "finished" ? "dismissed" : "cancelled");
	}

	/** It is no longer one to show here, though it runs on where it is. */
	letGo(id: string): void {
		this.unschedule(id);
		this.timers.delete(id);
		this.commit();
	}

	private remove(id: string, reason: "cancelled" | "dismissed"): void {
		const t = this.require(id);
		this.timers.delete(id);
		this.onUse(t, "ended");
		this.drop(id, reason, t.label);
	}

	private drop(
		id: string,
		reason: "cancelled" | "dismissed",
		label = this.timers.get(id)?.label,
	): void {
		this.letGo(id);
		this.events.emit(`timer.${reason}`, { timerId: id, label });
	}

	private nextId(): string {
		return `t-${this.clock.now().toString(36)}-${(++this.counter).toString(36)}`;
	}

	/** Someone changed how much time a timer has. */
	private change(t: Timer, state: "running" | "paused", leftMs: number): void {
		const { endsAt: _until, remainingMs: _left, ...rest } = t;
		// In whole seconds, as people count, whatever moment they pressed.
		const total = Math.ceil(leftMs / 1000) * 1000;
		const next: Timer = {
			...rest,
			state,
			...(total > (t.totalMs ?? t.durationMs) ? { totalMs: total } : {}),
			...(state === "running"
				? { endsAt: this.clock.now() + leftMs }
				: { remainingMs: leftMs }),
		};
		this.onUse(next, "changed");
		this.put(next);
	}

	/** Keep a timer as it is now, and wait for its end while it runs. */
	private put(t: Timer): void {
		this.timers.set(t.id, t);
		if (t.state === "running") this.schedule(t);
		else this.unschedule(t.id);
		this.commit();
	}

	private require(id: string): Timer {
		const t = this.timers.get(id);
		if (!t) throw new CommandError("unknown-timer", "No such timer");
		return t;
	}

	private schedule(t: Timer): void {
		this.unschedule(t.id);
		const delay = Math.max(0, (t.endsAt ?? 0) - this.clock.now());
		// Long delays are re-armed in steps, so a suspended host or clock change is caught up.
		const step = Math.min(delay, 60_000);
		this.handles.set(
			t.id,
			this.clock.setTimeout(() => {
				const current = this.timers.get(t.id);
				if (!current || current.state !== "running") return;
				if (this.clock.now() >= (current.endsAt ?? 0)) this.finish(current);
				else this.schedule(current);
			}, step),
		);
	}

	private unschedule(id: string): void {
		const h = this.handles.get(id);
		if (h !== undefined) this.clock.clearTimeout(h);
		this.handles.delete(id);
	}

	private finish(t: Timer): void {
		this.put({ ...t, state: "finished" });
		this.log.info("Timer finished", { timerId: t.id });
		this.events.emit("timer.finished", {
			timerId: t.id,
			label: t.label,
			endsAt: t.endsAt,
		});
	}

	private sortKey(t: Timer): number {
		if (t.state === "finished") return -1e15 + (t.endsAt ?? 0);
		if (t.state === "running") return t.endsAt ?? 0;
		return 1e15 + (t.remainingMs ?? 0);
	}

	/** Recent timers, newest first, one entry per label and duration. */
	private remember(label: string | undefined, durationMs: number): void {
		const key = (r: RecentTimer) => `${r.label ?? ""}|${r.durationMs}`;
		const entry: RecentTimer = label ? { label, durationMs } : { durationMs };
		this.recent = [
			entry,
			...this.recent.filter((r) => key(r) !== key(entry)),
		].slice(0, MAX_RECENT);
	}

	private commit(): void {
		this.publish();
		this.onChange?.();
	}

	private publish(): void {
		this.state.batch(() => {
			this.state.set("timers.items", Object.fromEntries(this.timers));
			this.state.set("timers.recent", this.recent);
		});
	}
}
