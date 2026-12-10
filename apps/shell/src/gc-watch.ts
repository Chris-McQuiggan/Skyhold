/**
 * Logs long garbage-collection pauses in the main process, where the core runs. A pause shows up
 * as `The core was held up` from the core's watchdog; this line says whether GC was the cause
 * (qualification check 12.6).
 */
import { constants, PerformanceObserver } from "node:perf_hooks";

/** A pause at least this long is logged. */
export const GC_LOG_MS = 500;

const KINDS: Record<number, string> = {
	[constants.NODE_PERFORMANCE_GC_MAJOR]: "major",
	[constants.NODE_PERFORMANCE_GC_MINOR]: "minor",
	[constants.NODE_PERFORMANCE_GC_INCREMENTAL]: "incremental",
	[constants.NODE_PERFORMANCE_GC_WEAKCB]: "weakcb",
};

export interface GcPause {
	ms: number;
	kind: string;
	heapUsedMb: number;
}

/** What to log for one GC entry, or null when it was short. */
export function gcPause(
	duration: number,
	kind: number | undefined,
	heapUsed: number,
): GcPause | null {
	if (duration < GC_LOG_MS) return null;
	return {
		ms: Math.round(duration),
		kind: (kind !== undefined && KINDS[kind]) || "other",
		heapUsedMb: Math.round(heapUsed / 2 ** 20),
	};
}

type GcLog = { warn(message: string, data: Record<string, unknown>): void };

/**
 * Watches garbage collection in the main process: logs long pauses (once a log is given) and
 * keeps the total time spent, however short each pause, for the watchdog's stall report. The
 * total takes entries still waiting for delivery too, since a stall's own GC is reported to the
 * observer only after the stall.
 */
export function watchGc(): {
	totalMs(): number;
	logTo(log: GcLog): void;
	stop(): void;
} {
	let total = 0;
	let log: GcLog | null = null;
	const take = (entries: readonly PerformanceEntry[]) => {
		for (const entry of entries) {
			total += entry.duration;
			const detail = (entry as { detail?: { kind?: number } }).detail;
			const pause = gcPause(
				entry.duration,
				detail?.kind,
				process.memoryUsage().heapUsed,
			);
			if (pause && log)
				log.warn("Garbage collection paused the core", { ...pause });
		}
	};
	const observer = new PerformanceObserver((list) => take(list.getEntries()));
	observer.observe({ entryTypes: ["gc"] });
	return {
		totalMs: () => {
			take(observer.takeRecords());
			return total;
		},
		logTo: (l) => {
			log = l;
		},
		stop: () => observer.disconnect(),
	};
}
