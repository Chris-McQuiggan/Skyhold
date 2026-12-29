/**
 * Timers (design 4.5). A timer stores an absolute end time, so it survives restarts and other
 * instances can show it. Published at `timers.items`; the MQTT bridge publishes each one
 * retained at `skyhold/<id>/timers/<timerId>`.
 *
 * Transitions are persisted immediately (ADR-009). A finished timer stays `finished` until it
 * is dismissed; the alarm itself (sound, notification) is raised by its consumers on the
 * `timer.finished` event.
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
	durationMs: number;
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
}

export interface RecentTimer {
	label?: string;
	durationMs: number;
}

export const MAX_RECENT = 6;

export const MAX_TIMERS = 20;
export const MAX_DURATION_MS = 24 * 60 * 60_000;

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
	private onChange: ((doc: TimersDocument) => void) | null = null;

	constructor(
		private readonly instanceId: string,
		private readonly state: StateTree,
		private readonly events: EventBus,
		private readonly clock: Clock,
		private readonly log: Logger,
	) {
		this.publish();
	}

	setPersistence(onChange: (doc: TimersDocument) => void): void {
		this.onChange = onChange;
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
		const id = `t-${now.toString(36)}-${(++this.counter).toString(36)}`;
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
		this.timers.set(id, timer);
		this.schedule(timer);
		if (options.remember !== false) this.remember(timer.label, durationMs);
		this.commit();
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
		const remainingMs = Math.max(0, (t.endsAt ?? 0) - this.clock.now());
		const paused: Timer = { ...t, state: "paused", remainingMs };
		delete paused.endsAt;
		this.unschedule(id);
		this.timers.set(id, paused);
		this.commit();
	}

	resume(id: string): void {
		const t = this.require(id);
		if (t.state !== "paused")
			throw new CommandError("not-paused", "That timer is not paused");
		const resumed: Timer = {
			...t,
			state: "running",
			endsAt: this.clock.now() + (t.remainingMs ?? 0),
		};
		delete resumed.remainingMs;
		this.timers.set(id, resumed);
		this.schedule(resumed);
		this.commit();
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

	private remove(id: string, reason: "cancelled" | "dismissed"): void {
		const t = this.require(id);
		this.unschedule(id);
		this.timers.delete(id);
		this.commit();
		this.events.emit(`timer.${reason}`, { timerId: id, label: t.label });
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
		this.unschedule(t.id);
		const finished: Timer = { ...t, state: "finished" };
		this.timers.set(t.id, finished);
		this.commit();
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
		this.onChange?.({ timers: [...this.timers.values()], recent: this.recent });
	}

	private publish(): void {
		this.state.batch(() => {
			this.state.set("timers.items", Object.fromEntries(this.timers));
			this.state.set("timers.recent", this.recent);
		});
	}
}
