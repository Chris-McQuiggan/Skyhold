/**
 * Safe mode (design 9): after repeated start-ups that did not last, the next one starts without
 * plugins and shows the health screen. Each start is recorded before anything that could crash,
 * and forgotten once the hub has run for a while or stops on purpose.
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { writeFileAtomic } from "./fs-atomic";

/** This many unfinished starts within the window, and the next one is in safe mode. */
export const CRASHES = 3;
export const WINDOW_MS = 10 * 60_000;
/** Running this long after the screen appeared counts as started. */
export const STABLE_MS = 60_000;

export class StartupGuard {
	readonly safeMode: boolean;

	constructor(
		private readonly path: string,
		now: number = Date.now(),
	) {
		const recent = this.read().filter(
			(at) => at <= now && now - at < WINDOW_MS,
		);
		this.safeMode = recent.length >= CRASHES;
		this.write([...recent, now].slice(-CRASHES));
	}

	/** Started, or stopped on purpose: earlier failures no longer count. */
	clear(): void {
		try {
			rmSync(this.path, { force: true });
		} catch {
			// A start that cannot be forgotten only makes safe mode more likely.
		}
	}

	private read(): number[] {
		try {
			if (!existsSync(this.path)) return [];
			const v: unknown = JSON.parse(readFileSync(this.path, "utf8"));
			return Array.isArray(v)
				? v.filter((n): n is number => typeof n === "number")
				: [];
		} catch {
			return [];
		}
	}

	private write(starts: number[]): void {
		try {
			writeFileAtomic(this.path, JSON.stringify(starts));
		} catch {
			// Never let the guard itself stop the hub from starting.
		}
	}
}
