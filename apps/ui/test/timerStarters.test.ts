import { describe, expect, it } from "vitest";
import { formatDuration, timerStarters } from "../src/widgets/timerStarters";

describe("timer starters", () => {
	it("offers the latest timer, then every preset", () => {
		const presets = [1, 3, 5];
		expect(
			timerStarters(
				[
					{ label: "Pasta", durationMs: 540_000 },
					{ label: "Eggs", durationMs: 240_000 },
				],
				presets,
			),
		).toEqual([
			{ label: "Pasta", durationMs: 540_000 },
			{ durationMs: 60_000 },
			{ durationMs: 180_000 },
			{ durationMs: 300_000 },
		]);
		// A latest timer that is just a preset is not repeated.
		expect(timerStarters([{ durationMs: 180_000 }], presets)).toHaveLength(3);
		expect(timerStarters([], presets)).toHaveLength(3);
	});

	it("formats durations briefly, following the locale", () => {
		expect(formatDuration(540_000, "de-DE")).toBe("9 Min.");
		expect(formatDuration(540_000, "en-GB")).toBe("9 mins");
		expect(formatDuration(90_000, "en-GB")).toBe("1 min 30 secs");
		expect(formatDuration(3_900_000, "en-GB")).toBe("1 hr 5 mins");
	});
});
