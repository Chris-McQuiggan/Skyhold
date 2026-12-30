import { describe, expect, it } from "vitest";
import { formatRemaining, progress, remaining } from "../src/timers";

describe("formatRemaining", () => {
	it("formats minutes and hours, rounding up", () => {
		expect(formatRemaining(4 * 60_000 + 4_001, "en-GB")).toBe("04:05");
		expect(formatRemaining(3_723_000, "en-GB")).toBe("1:02:03");
		expect(formatRemaining(0, "en-GB")).toBe("00:00");
	});
});

describe("a timer that was given more time", () => {
	const timer = {
		id: "t",
		durationMs: 60_000,
		totalMs: 180_000,
		state: "running" as const,
		endsAt: 180_000,
		createdAt: 0,
		origin: { instanceId: "x" },
	};

	it("shows all that it has left, of the longest that it had", () => {
		expect(remaining(timer, 0)).toBe(180_000);
		expect(progress(timer, 0)).toBe(0);
		expect(progress(timer, 90_000)).toBe(0.5);
		expect(progress({ ...timer, totalMs: undefined }, 150_000)).toBe(0.5);
	});
});

describe("orderTimers", () => {
	it("puts running timers soonest-first, then paused ones, and leaves out finished", async () => {
		const { orderTimers } = await import("../src/timers");
		const base = {
			durationMs: 600_000,
			createdAt: 0,
			origin: { instanceId: "x" },
		};
		const list = orderTimers(
			[
				{ ...base, id: "late", state: "running", endsAt: 9_000 },
				{ ...base, id: "paused-short", state: "paused", remainingMs: 1_000 },
				{ ...base, id: "soon", state: "running", endsAt: 2_000 },
				{ ...base, id: "done", state: "finished", endsAt: 0 },
				{ ...base, id: "paused-long", state: "paused", remainingMs: 50_000 },
			],
			1_000,
		);
		expect(list.map((t) => t.id)).toEqual([
			"soon",
			"late",
			"paused-short",
			"paused-long",
		]);
	});
});
