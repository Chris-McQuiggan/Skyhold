/**
 * Event-loop watchdog (design 9): logs when the core is held up, and reports it when that keeps
 * happening. It measures with a monotonic clock, so a time change or a suspended host is not lag.
 */
import type { Clock } from "../clock";

export interface WatchdogOptions {
	clock: Pick<Clock, "setTimeout" | "clearTimeout">;
	/** Monotonic milliseconds. */
	monotonic?: () => number;
	/** The process's CPU time so far in milliseconds, where the platform can say. */
	cpuMs?: () => number;
	/** Time spent in garbage collection so far in milliseconds, where the platform can say. */
	gcMs?: () => number;
	/**
	 * Held up by `lagMs`, between two monotonic times; `cpuMs` is the CPU time the process used
	 * meanwhile: about the whole window when it was busy working, little when it was waiting.
	 */
	onLag(lagMs: number, window: LagWindow): void;
	/** Held up often enough to tell someone, and later no longer. */
	onChange(slow: boolean): void;
}

export interface LagWindow {
	from: number;
	to: number;
	cpuMs?: number;
	/** Garbage collection in the window, however short each pause was. */
	gcMs?: number;
}

const EVERY_MS = 1_000;
/** Late by this much counts as held up. */
export const LAG_MS = 1_000;
/** This many times within the window is worth a notice. */
const TIMES = 3;
const WINDOW_MS = 60_000;
/** Without lag for this long, it is over. */
export const CLEAR_MS = 5 * 60_000;

export class Watchdog {
	private timer: unknown = null;
	private due = 0;
	private recent: number[] = [];
	private slow = false;
	private readonly mono: () => number;
	private startedAt = 0;
	private cpuAt: number | undefined;
	private gcAt: number | undefined;

	constructor(private readonly o: WatchdogOptions) {
		this.mono = o.monotonic ?? (() => performance.now());
	}

	start(): void {
		this.startedAt = this.mono();
		this.cpuAt = this.cpu();
		this.gcAt = this.gc();
		this.due = this.startedAt + EVERY_MS;
		this.timer = this.o.clock.setTimeout(() => this.tick(), EVERY_MS);
	}

	stop(): void {
		this.o.clock.clearTimeout(this.timer);
		this.timer = null;
	}

	private cpu(): number | undefined {
		try {
			return this.o.cpuMs?.();
		} catch {
			return undefined;
		}
	}

	private gc(): number | undefined {
		try {
			return this.o.gcMs?.();
		} catch {
			return undefined;
		}
	}

	private tick(): void {
		const now = this.mono();
		const lag = now - this.due;
		if (lag >= LAG_MS) {
			this.recent = this.recent.filter((at) => now - at < WINDOW_MS);
			this.recent.push(now);
			const cpu = this.cpu();
			const gc = this.gc();
			this.o.onLag(Math.round(lag), {
				from: this.startedAt,
				to: now,
				...(cpu !== undefined && this.cpuAt !== undefined
					? { cpuMs: Math.round(cpu - this.cpuAt) }
					: {}),
				...(gc !== undefined && this.gcAt !== undefined
					? { gcMs: Math.round(gc - this.gcAt) }
					: {}),
			});
			if (!this.slow && this.recent.length >= TIMES)
				this.o.onChange((this.slow = true));
		} else if (this.slow && now - (this.recent.at(-1) ?? 0) >= CLEAR_MS) {
			this.o.onChange((this.slow = false));
			this.recent = [];
		}
		this.start();
	}
}
