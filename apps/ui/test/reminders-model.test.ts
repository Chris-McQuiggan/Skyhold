import type { ComingReminder, RemindersState } from "@skyhold/sdk";
import { describe, expect, it } from "vitest";
import {
	byDay,
	changesDays,
	daysKind,
	draftOf,
	fieldsOf,
	newDraft,
	parseTime,
	problemOf,
	weekdays,
} from "../src/widgets/reminders/model";

const NOW = Date.parse("2027-01-08T19:20:00Z");
const ZONE = "Europe/London";
const wake: ComingReminder = {
	id: "wake",
	kind: "alarm",
	at: "2027-01-11T07:05:00Z",
	rooms: ["bed"],
	repeats: true,
	days: ["monday", "friday"],
};
const cat: ComingReminder = {
	id: "cat",
	kind: "reminder",
	text: "Feed the cat",
	at: "2027-01-08T20:30:00Z",
	person: "Sam",
	rooms: [],
};
const state: RemindersState = {
	version: 1,
	changeable: true,
	timeZone: ZONE,
	due: [],
	answered: [],
	coming: [wake, cat, { ...cat, id: "over", at: "2027-01-08T19:19:59Z" }],
	rooms: [
		{ id: "hall", name: "Hall", here: true },
		{ id: "bed", name: "Bedroom", alarms: true },
	],
	people: ["Sam"],
	updatedAt: "2027-01-08T19:00:00Z",
};

describe("what the Reminders app shows", () => {
	it("is what is still to come, by day, the soonest first", () => {
		expect(
			byDay(state, NOW).map(({ date, items }) => [
				date.toString(),
				items.map(({ id }) => id),
			]),
		).toEqual([
			["2027-01-08", ["cat"]],
			["2027-01-11", ["wake"]],
		]);
	});

	it("names the days by the shortest way to say them", () => {
		const week = weekdays(1);
		expect(weekdays(7)[0]).toBe("sunday");
		expect(daysKind(week)).toBe("every");
		expect(daysKind(week.slice(0, 5))).toBe("weekdays");
		expect(daysKind(week.slice(1, 6))).toBe("some");
	});
});

describe("the form", () => {
	it("takes a time without its colon", () => {
		const of = (digits: string) => parseTime(digits)?.toString() ?? null;
		expect(of("7")).toBe("07:00:00");
		expect(of("19")).toBe("19:00:00");
		expect(of("730")).toBe("07:30:00");
		expect(of("1945")).toBe("19:45:00");
		expect(of("0005")).toBe("00:05:00");
		for (const none of ["", "24", "760", "2500"]) expect(of(none)).toBeNull();
	});

	it("starts with the next full hour, this room and nobody", () => {
		const reminder = newDraft("reminder", state, NOW);
		expect(reminder).toMatchObject({ time: "2000", repeat: "once" });
		expect(reminder.date.toString()).toBe("2027-01-08");
		expect(reminder.rooms).toEqual(["hall"]);
		// Nothing here can ring.
		expect(newDraft("alarm", state, NOW).rooms).toEqual([]);
		const late = newDraft("alarm", state, Date.parse("2027-01-08T23:20:00Z"));
		expect([late.date.toString(), late.time]).toEqual(["2027-01-09", "0000"]);
	});

	it("says what is missing", () => {
		const draft = newDraft("reminder", state, NOW);
		const of = (more: object) =>
			problemOf({ ...draft, text: "Bins", ...more }, ZONE, NOW);
		expect(of({})).toBeNull();
		expect(of({ text: " " })).toBe("text");
		expect(of({ time: "99" })).toBe("time");
		expect(of({ time: "1920" })).toBe("past");
		expect(of({ repeat: "weekly" })).toBe("days");
		expect(of({ repeat: "weekly", days: ["monday"], time: "7" })).toBeNull();
	});

	it("sends what somebody left as it was", () => {
		expect(fieldsOf(draftOf(wake, state), wake)).toEqual({
			at: "2027-01-11T07:05",
			days: ["monday", "friday"],
			rooms: ["bed"],
		});
		expect(fieldsOf(draftOf(cat, state), cat)).toEqual({
			text: "Feed the cat",
			at: "2027-01-08T20:30",
			rooms: [],
			person: "Sam",
		});
	});

	it("knows when the days change, which is meant for every time", () => {
		const draft = draftOf(wake, state);
		expect(changesDays({ ...draft, time: "8" }, wake)).toBe(false);
		expect(changesDays({ ...draft, days: ["friday", "monday"] }, wake)).toBe(
			false,
		);
		expect(changesDays({ ...draft, days: ["monday"] }, wake)).toBe(true);
		const once = { ...draft, repeat: "once" as const };
		expect(changesDays(once, wake)).toBe(true);
		expect(fieldsOf(once, wake)).toMatchObject({ days: [] });
	});

	it("leaves alone how one repeats that cannot be set here", () => {
		const monthly = { ...wake, days: undefined };
		const draft = draftOf(monthly, state);
		expect(draft.repeat).toBe("other");
		expect(changesDays(draft, monthly)).toBe(false);
		expect(fieldsOf(draft, monthly)).not.toHaveProperty("days");
	});
});
