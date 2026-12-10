import { describe, expect, it } from "vitest";
import {
	eventsShown,
	fitMonthTitles,
	type MonthFitInput,
} from "../src/widgets/calendar/monthFit";

const base: MonthFitInput = {
	cellHeightPx: 120,
	busiest: 1,
	maxPx: 24,
	minPx: 12,
	lineHeight: 1.25,
	linePaddingPx: 4,
};

describe("ambient month titles (ADR-024)", () => {
	it("uses the normal size when the busiest day fits", () => {
		// 24 px lines take 34 px: three fit in 120 px.
		expect(fitMonthTitles({ ...base, busiest: 3 })).toEqual({
			sizePx: 24,
			lines: 3,
		});
	});

	it("shrinks the whole grid until the busiest day fits", () => {
		// Four lines may take 30 px each: 20 px text makes 29 px lines.
		expect(fitMonthTitles({ ...base, busiest: 4 })).toEqual({
			sizePx: 20,
			lines: 4,
		});
		// Five lines may take 24 px each: 16 px text makes 24 px lines.
		expect(fitMonthTitles({ ...base, busiest: 5 }).sizePx).toBe(16);
	});

	it("never goes below the configured minimum, and shows what fits then +n more", () => {
		const fit = fitMonthTitles({ ...base, busiest: 12 });
		expect(fit).toEqual({ sizePx: 12, lines: 6 });
		expect(eventsShown(12, fit.lines)).toBe(5);
		expect(eventsShown(6, fit.lines)).toBe(6);
		expect(fitMonthTitles({ ...base, busiest: 12, minPx: 16 }).sizePx).toBe(16);
	});

	it("starts at the minimum before the cell is measured", () => {
		expect(fitMonthTitles({ ...base, cellHeightPx: 0, busiest: 4 })).toEqual({
			sizePx: 12,
			lines: 2,
		});
	});
});
