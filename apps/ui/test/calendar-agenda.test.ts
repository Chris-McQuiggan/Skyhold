import { describe, expect, it } from "vitest";
import { buildAgenda } from "../src/widgets/calendar/agenda";

const now = Temporal.Instant.from("2026-11-22T10:00:00Z");
const ev = (id: string, start: string, end: string, allDay = false) => ({
	id,
	calendarId: "c",
	title: id,
	start,
	end,
	allDay,
});

describe("buildAgenda", () => {
	it("groups by local day, puts all-day first, and drops finished events from today", () => {
		const days = buildAgenda(
			[
				ev("dentist", "2026-11-22T17:00:00Z", "2026-11-22T18:00:00Z"),
				ev("swim", "2026-11-22T08:30:00Z", "2026-11-22T09:30:00Z"),
				ev("bins", "2026-11-23", "2026-11-24", true),
				ev("holiday", "2026-11-22", "2026-11-25", true),
				ev("party", "2026-11-23T18:00:00Z", "2026-11-23T21:00:00Z"),
			],
			now,
			"Europe/London",
			3,
		);
		expect(days.map((d) => d.date.toString())).toEqual([
			"2026-11-22",
			"2026-11-23",
			"2026-11-24",
		]);
		expect(days[0]!.items.map((i) => i.id)).toEqual(["holiday", "dentist"]);
		expect(days[1]!.items.map((i) => i.id)).toEqual([
			"holiday",
			"bins",
			"party",
		]);
		expect(days[2]!.items.map((i) => i.id)).toEqual(["holiday"]);
		expect(days[0]!.items[1]!.time!.toString()).toBe("17:00:00");
	});

	it("uses the configured time zone", () => {
		const days = buildAgenda(
			[ev("late", "2026-11-22T23:30:00Z", "2026-11-23T00:30:00Z")],
			now,
			"Europe/Berlin",
			2,
		);
		expect(days[1]!.items.map((i) => i.id)).toEqual(["late"]);
	});
});
