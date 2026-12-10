/**
 * What the core spent its time on (design 9): synchronous work that took long enough to matter,
 * kept for a while, so that when the watchdog finds the core held up the log can say what ran.
 * Only work that blocks counts: the time a command, event, state change or plugin message took
 * before it returned or first awaited.
 */

export interface BusyEntry {
	/** Monotonic milliseconds when it started. */
	at: number;
	ms: number;
	what: string;
}

/** Shorter work is not kept. */
const MIN_MS = 20;
const KEEP = 100;
/** Arrivals counted, newest kept. */
const KEEP_NOTES = 5000;

export class BusyTracker {
	private entries: BusyEntry[] = [];

	constructor(
		private readonly mono: () => number = () => performance.now(),
		private readonly minMs = MIN_MS,
	) {}

	/** Run `fn`, keeping it if it took long; `what` is only worked out then. */
	time<T>(what: string | (() => string), fn: () => T): T {
		const start = this.mono();
		try {
			return fn();
		} finally {
			const ms = this.mono() - start;
			if (ms >= this.minMs) {
				let label: string;
				try {
					label = typeof what === "function" ? what() : what;
				} catch {
					label = "unknown";
				}
				this.entries.push({ at: start, ms: Math.round(ms), what: label });
				if (this.entries.length > KEEP)
					this.entries.splice(0, this.entries.length - KEEP);
			}
		}
	}

	private notes: Array<{ at: number; what: string }> = [];

	/** Count one arrival, however quickly it was dealt with (a plugin's message). */
	note(what: string): void {
		this.notes.push({ at: this.mono(), what });
		if (this.notes.length > KEEP_NOTES)
			this.notes.splice(0, this.notes.length - KEEP_NOTES);
	}

	/** How many of each arrival came between two monotonic times, most first. */
	counted(from: number, to: number): Record<string, number> {
		const n = new Map<string, number>();
		for (const e of this.notes)
			if (e.at >= from && e.at <= to) n.set(e.what, (n.get(e.what) ?? 0) + 1);
		return Object.fromEntries([...n].sort((a, b) => b[1] - a[1]));
	}

	/** The longest work that ran between two monotonic times, longest first. */
	during(from: number, to: number, most = 8): BusyEntry[] {
		return this.entries
			.filter((e) => e.at + e.ms >= from && e.at <= to)
			.sort((a, b) => b.ms - a.ms)
			.slice(0, most);
	}
}

/** The core's tracker: one per process, as the event loop it measures is. */
export const busy = new BusyTracker();
