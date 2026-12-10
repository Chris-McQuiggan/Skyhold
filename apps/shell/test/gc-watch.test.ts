import { constants } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { GC_LOG_MS, gcPause, watchGc } from "../src/gc-watch";

describe("gcPause", () => {
	it("ignores short pauses", () => {
		expect(
			gcPause(GC_LOG_MS - 1, constants.NODE_PERFORMANCE_GC_MAJOR, 0),
		).toBeNull();
	});

	it("reports a long pause with its kind and the heap in MB", () => {
		expect(
			gcPause(1234.4, constants.NODE_PERFORMANCE_GC_MAJOR, 900 * 2 ** 20),
		).toEqual({ ms: 1234, kind: "major", heapUsedMb: 900 });
		expect(gcPause(600, undefined, 0)).toMatchObject({ kind: "other" });
	});
});

describe("watchGc", () => {
	it("keeps a running total of GC time that never goes down", () => {
		const gc = watchGc();
		const first = gc.totalMs();
		// Enough short-lived garbage for at least one collection, usually.
		for (let i = 0; i < 200; i++) new Array(10_000).fill({ i });
		const second = gc.totalMs();
		expect(first).toBeGreaterThanOrEqual(0);
		expect(second).toBeGreaterThanOrEqual(first);
		gc.stop();
	});
});
