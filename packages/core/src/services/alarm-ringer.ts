/**
 * When alarms sound (design 4.4 and 4.5, ADR-044): a finished timer, or another active `alarm`
 * notification, rings for `ringForMs`, is quiet for `ringAgainAfterMs`, and rings again, until it
 * is dismissed. Each alarm keeps its own rhythm from when it started, so a new one rings at once
 * while an older one is quiet. A restart starts the rhythm again.
 *
 * State: `notifications.ringing`, what sounds now, or null. The renderer plays it. The visual
 * alarm does not depend on it: it shows throughout.
 */
import type { Clock } from "../clock";
import type { StateTree } from "../state";
import { isTimerAlarm } from "./notifications";

export interface AlarmRingPolicy {
	/** How long an alarm rings before it goes quiet; null until it is dismissed. */
	ringForMs: number | null;
	/** How long it is quiet before it rings again; null for never. */
	ringAgainAfterMs: number | null;
}

export const DEFAULT_ALARM_RING_POLICY: AlarmRingPolicy = {
	ringForMs: null,
	ringAgainAfterMs: 5 * 60_000,
};

/** Which volume it plays at (ADR-036): Alarms for timers, else Notifications. */
export interface AlarmRinging {
	category: "alarms" | "notifications";
}

/** Whether an alarm that started `elapsedMs` ago rings now, and in how long that changes. */
export function ringPhase(
	elapsedMs: number,
	{ ringForMs, ringAgainAfterMs }: AlarmRingPolicy,
): { ringing: boolean; changesInMs: number | null } {
	if (ringForMs === null) return { ringing: true, changesInMs: null };
	if (elapsedMs < ringForMs)
		return { ringing: true, changesInMs: ringForMs - elapsedMs };
	if (ringAgainAfterMs === null) return { ringing: false, changesInMs: null };
	const cycle = ringForMs + ringAgainAfterMs;
	const at = elapsedMs % cycle;
	return at < ringForMs
		? { ringing: true, changesInMs: ringForMs - at }
		: { ringing: false, changesInMs: cycle - at };
}

export class AlarmRinger {
	private readonly started = new Map<string, number>();
	private current: AlarmRinging | null = null;
	private timer: unknown = undefined;
	private readonly unsubscribe: Array<() => void>;
	/** An alarm that had gone quiet rings again. */
	onRingAgain: () => void = () => {};

	constructor(
		private readonly state: StateTree,
		private readonly clock: Clock,
		private policy: AlarmRingPolicy = DEFAULT_ALARM_RING_POLICY,
	) {
		this.state.set("notifications.ringing", null);
		this.unsubscribe = ["timers.items", "notifications.active"].map((path) =>
			state.subscribe(path, () => this.update()),
		);
	}

	/** Applies at once, to alarms already ringing too. */
	setPolicy(policy: AlarmRingPolicy): void {
		this.policy = policy;
		this.update();
	}

	ringing(): boolean {
		return this.current !== null;
	}

	dispose(): void {
		for (const off of this.unsubscribe) off();
		this.clock.clearTimeout(this.timer);
	}

	/** Every alarm that nobody has dismissed, by id. */
	private alarms(): Map<string, AlarmRinging["category"]> {
		const out = new Map<string, AlarmRinging["category"]>();
		for (const t of Object.values(this.state.get("timers.items") ?? {}))
			if (t.state === "finished") out.set(`timer:${t.id}`, "alarms");
		// A timer rings for as long as it is finished, not only while its notification lasts.
		for (const n of this.state.get("notifications.active") ?? [])
			if (n.urgency === "alarm" && !isTimerAlarm(n))
				out.set(n.id, "notifications");
		return out;
	}

	private update(): void {
		this.clock.clearTimeout(this.timer);
		this.timer = undefined;
		const now = this.clock.now();
		const alarms = this.alarms();
		for (const id of this.started.keys())
			if (!alarms.has(id)) this.started.delete(id);
		let next: AlarmRinging | null = null;
		let again = false;
		let wait: number | null = null;
		for (const [id, category] of alarms) {
			const start = this.started.get(id) ?? now;
			this.started.set(id, start);
			const phase = ringPhase(Math.max(0, now - start), this.policy);
			if (phase.changesInMs !== null)
				wait = Math.min(wait ?? Infinity, phase.changesInMs);
			if (!phase.ringing) continue;
			if (start < now) again = true;
			if (next?.category !== "alarms") next = { category };
		}
		if (wait !== null)
			this.timer = this.clock.setTimeout(
				() => this.update(),
				Math.max(1, wait),
			);
		const wasRinging = this.current !== null;
		if (this.current?.category !== next?.category) {
			this.current = next;
			this.state.set("notifications.ringing", next);
		}
		if (next && !wasRinging && again) this.onRingAgain();
	}
}
