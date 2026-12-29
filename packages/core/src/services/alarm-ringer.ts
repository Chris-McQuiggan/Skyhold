/**
 * When alarms sound (design 4.4 and 4.5, ADR-044): a finished timer, or another active `alarm`
 * notification, rings for `ringForMs`, is quiet for `ringAgainAfterMs`, and rings again, until it
 * is dismissed. Each alarm keeps its own rhythm from when it started, so a new one rings at once
 * while an older one is quiet. A restart starts the rhythm again. An alarm notification can also be
 * silenced (`notify.silence`, ADR-047): it stays on screen and does not ring again.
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

/** What a timer's id begins with here, apart from those of notifications. */
const TIMER = "timer:";

export class AlarmRinger {
	private readonly started = new Map<string, number>();
	/** Alarm notifications that were silenced, for as long as they are active. */
	private readonly silenced = new Set<string>();
	/** What rings now, by id: `timer:<id>` for a timer. */
	private sounding = new Map<string, AlarmRinging["category"]>();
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

	/** The timers that ring now, by timer id. */
	ringingTimers(): string[] {
		return this.ids("alarms").map((id) => id.slice(TIMER.length));
	}

	/** Whether an alarm notification rings now. */
	notificationRings(): boolean {
		return this.ids("notifications").length > 0;
	}

	/** Quiet the alarm notifications that ring now, for good. Timers are dismissed instead. */
	silence(): void {
		for (const id of this.ids("notifications")) this.silenced.add(id);
		this.update();
	}

	private ids(category: AlarmRinging["category"]): string[] {
		return [...this.sounding].flatMap(([id, c]) =>
			c === category ? [id] : [],
		);
	}

	dispose(): void {
		for (const off of this.unsubscribe) off();
		this.clock.clearTimeout(this.timer);
	}

	/** Every alarm that nobody has dismissed, by id. */
	private alarms(): Map<string, AlarmRinging["category"]> {
		const out = new Map<string, AlarmRinging["category"]>();
		for (const t of Object.values(this.state.get("timers.items") ?? {}))
			if (t.state === "finished") out.set(`${TIMER}${t.id}`, "alarms");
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
		for (const id of [...this.started.keys(), ...this.silenced])
			if (!alarms.has(id)) {
				this.started.delete(id);
				this.silenced.delete(id);
			}
		this.sounding = new Map();
		let next: AlarmRinging | null = null;
		let again = false;
		let wait: number | null = null;
		for (const [id, category] of alarms) {
			if (this.silenced.has(id)) continue;
			const start = this.started.get(id) ?? now;
			this.started.set(id, start);
			const phase = ringPhase(Math.max(0, now - start), this.policy);
			if (phase.changesInMs !== null)
				wait = Math.min(wait ?? Infinity, phase.changesInMs);
			if (!phase.ringing) continue;
			this.sounding.set(id, category);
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
