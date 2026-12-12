import { describe, expect, it } from "vitest";
import {
	acceptCapabilityData,
	checkCapabilityData,
} from "../src/capability-data";

/** The paths an accepted update had dropped, or the problem that refused it. */
function droppedFrom(capability: string, data: unknown): string[] | string {
	const r = acceptCapabilityData(capability, data);
	return r.ok ? r.dropped : r.problem;
}

describe("transit.status", () => {
	const line = {
		id: "sensor.victoria",
		name: "Victoria",
		status: "good",
		updatedAt: "2026-11-23T07:00:00Z",
	};

	it("accepts lines with a known status", () => {
		expect(checkCapabilityData("transit.status", { lines: [line] })).toBeNull();
		expect(checkCapabilityData("transit.status", { lines: [] })).toBeNull();
	});

	it("rejects unknown statuses, missing fields and too many lines", () => {
		expect(
			checkCapabilityData("transit.status", {
				lines: [{ ...line, status: "Good Service" }],
			}),
		).not.toBeNull();
		expect(
			checkCapabilityData("transit.status", { lines: [{ name: "x" }] }),
		).not.toBeNull();
		expect(
			checkCapabilityData("transit.status", {
				lines: Array.from({ length: 101 }, () => line),
			}),
		).not.toBeNull();
	});
});

describe("complete checks (ADR-041)", () => {
	const T = "2026-12-12T08:00:00Z";
	const entry = { time: T, condition: "rain", temperature: 7 };

	it("checks weather to every field", () => {
		const current = { condition: "clear", temperature: 5, updatedAt: T };
		expect(checkCapabilityData("weather.current", current)).toBeNull();
		expect(
			checkCapabilityData("weather.current", { ...current, condition: "<b>" }),
		).toMatch(/condition/);
		expect(droppedFrom("weather.current", { ...current, high: "9" })).toEqual([
			"/high",
		]);
		const forecast = { hourly: [entry], daily: [entry], updatedAt: T };
		expect(checkCapabilityData("weather.forecast", forecast)).toBeNull();
		expect(
			droppedFrom("weather.forecast", {
				...forecast,
				hourly: [{ ...entry, precipitationProbability: 140 }],
			}),
		).toEqual(["/hourly/0/precipitationProbability"]);
		expect(
			checkCapabilityData("weather.forecast", {
				...forecast,
				daily: Array(32).fill(entry),
			}),
		).toMatch(/more than 31/);
		expect(
			checkCapabilityData("weather.forecast", {
				...forecast,
				hourly: [{ ...entry, time: "x" }],
			}),
		).toMatch(/time/);
	});

	it("checks every calendar event, presence and travel time", () => {
		const event = {
			id: "e",
			calendarId: "c",
			title: "Swim",
			start: "2026-12-12",
			end: "2026-12-13",
			allDay: true,
		};
		const calendar = {
			calendars: [{ id: "c", name: "Family" }],
			events: [event],
			rangeStart: T,
			rangeEnd: T,
			updatedAt: T,
		};
		expect(checkCapabilityData("calendar.events", calendar)).toBeNull();
		expect(
			droppedFrom("calendar.events", {
				...calendar,
				events: [{ ...event, location: 3 }],
			}),
		).toEqual(["/events/0/location"]);
		expect(
			checkCapabilityData("calendar.events", {
				...calendar,
				calendars: [{ id: "c" }],
			}),
		).toMatch(/name/);
		expect(
			checkCapabilityData("presence", { occupied: true, since: T }),
		).toBeNull();
		expect(checkCapabilityData("presence", { occupied: true })).toMatch(
			/since/,
		);
		const work = { name: "Work", minutes: 30, updatedAt: T };
		expect(
			checkCapabilityData("travel.time", { destinations: [work] }),
		).toBeNull();
		expect(
			checkCapabilityData("travel.time", {
				destinations: [{ ...work, minutes: -1 }],
			}),
		).toMatch(/minutes/);
	});

	it("refuses a capability it does not know", () => {
		expect(checkCapabilityData("made.up", {})).toBe(
			"unknown capability made.up",
		);
	});
});
