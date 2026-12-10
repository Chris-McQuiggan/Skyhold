import { describe, expect, it } from "vitest";
import {
	eventsOnDay,
	firstDayOfWeek,
	monthGrid,
	placeOnTimeGrid,
	step,
	weekDays,
} from "../src/widgets/calendar/model";

const d = (s: string) => Temporal.PlainDate.from(s);
const ev = (id: string, start: string, end: string, allDay = false) => ({
	id,
	calendarId: "c",
	title: id,
	start,
	end,
	allDay,
});

describe("weeks and months", () => {
	it("starts the week on the locale's first day", () => {
		expect(firstDayOfWeek("en-GB")).toBe(1);
		expect(firstDayOfWeek("en-US")).toBe(7);
		expect(weekDays(d("2026-11-22"), 1).map(String)).toEqual([
			"2026-11-16",
			"2026-11-17",
			"2026-11-18",
			"2026-11-19",
			"2026-11-20",
			"2026-11-21",
			"2026-11-22",
		]);
		expect(weekDays(d("2026-11-22"), 7)[0]!.toString()).toBe("2026-11-22");
	});

	it("covers the month in whole weeks", () => {
		const grid = monthGrid(d("2026-11-22"), 1);
		expect(grid).toHaveLength(6);
		expect(grid[0]![0]!.toString()).toBe("2026-10-26");
		expect(grid.at(-1)!.at(-1)!.toString()).toBe("2026-12-06");
		expect(monthGrid(d("2026-02-10"), 1)).toHaveLength(4 + 1);
	});

	it("steps by the view's unit", () => {
		expect(step("day", d("2026-11-30"), 1).toString()).toBe("2026-12-01");
		expect(step("week", d("2026-11-22"), -1).toString()).toBe("2026-11-15");
		expect(step("month", d("2026-01-31"), 1).toString()).toBe("2026-02-01");
	});
});

describe("events on a day", () => {
	const events = [
		ev("late", "2026-11-22T22:00:00Z", "2026-11-23T01:00:00Z"),
		ev("swim", "2026-11-22T08:30:00Z", "2026-11-22T09:30:00Z"),
		ev("trip", "2026-11-21", "2026-11-24", true),
		ev("midnight", "2026-11-22T20:00:00Z", "2026-11-23T00:00:00Z"),
	];

	it("includes all-day, multi-day and timed events in local time", () => {
		const day = eventsOnDay(events, d("2026-11-22"), "Europe/London");
		expect(day.map((e) => e.event.id)).toEqual([
			"trip",
			"swim",
			"midnight",
			"late",
		]);
		expect(day[1]!.start!.toString()).toBe("08:30:00");
		const next = eventsOnDay(events, d("2026-11-23"), "Europe/London");
		expect(next.map((e) => e.event.id)).toEqual(["trip", "late"]);
		expect(next[1]).toMatchObject({ start: null, allDay: false });
		expect(next[1]!.end!.toString()).toBe("01:00:00");
	});

	it("places overlapping events side by side", () => {
		const placed = placeOnTimeGrid(
			eventsOnDay(
				[
					ev("a", "2026-11-22T09:00:00Z", "2026-11-22T10:00:00Z"),
					ev("b", "2026-11-22T09:30:00Z", "2026-11-22T11:00:00Z"),
					ev("c", "2026-11-22T12:00:00Z", "2026-11-22T13:00:00Z"),
				],
				d("2026-11-22"),
				"UTC",
			),
		);
		expect(placed.map((p) => [p.event.id, p.lane, p.lanes, p.top])).toEqual([
			["a", 0, 2, 540],
			["b", 1, 2, 570],
			["c", 0, 1, 720],
		]);
	});
});
