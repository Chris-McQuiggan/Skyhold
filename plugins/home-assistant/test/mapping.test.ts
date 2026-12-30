import { describe, expect, it } from "vitest";
import {
	calendarEvents,
	calendarHealth,
	errorText,
	forecastEntries,
	mapCondition,
	presence,
	toCelsius,
	travel,
	weatherCurrent,
	type HaForecast,
} from "../src/mapping";
import { parseSettings } from "../src/settings";
import {
	mapTransitState,
	transitSourceFor,
	transitStatus,
} from "../src/transit";

const state = (
	entity_id: string,
	s: string,
	attributes: Record<string, unknown> = {},
	last_changed = "2026-11-22T07:00:00Z",
) => ({
	entity_id,
	state: s,
	attributes,
	last_changed,
});

describe("weather", () => {
	it("maps conditions and units", () => {
		expect(mapCondition("partlycloudy")).toBe("partly-cloudy");
		expect(mapCondition("clear-night")).toBe("clear");
		expect(mapCondition("nonsense")).toBe("unknown");
		expect(toCelsius(50, "°F")).toBe(10);
		expect(toCelsius("12.34", "°C")).toBe(12.3);
		expect(toCelsius(0, "°C")).toBe(0);
		for (const unknown of [null, undefined, "", " ", "unknown", true])
			expect(toCelsius(unknown, "°C")).toBeUndefined();
	});

	it("builds current weather", () => {
		expect(
			weatherCurrent(
				state("weather.home", "rainy", {
					temperature: 12,
					temperature_unit: "°C",
				}),
				"now",
			),
		).toEqual({ condition: "rain", temperature: 12, updatedAt: "now" });
		expect(
			weatherCurrent(state("weather.home", "unavailable", {}), "now"),
		).toBeNull();
	});
});

describe("forecast", () => {
	const times = (type: HaForecast["type"], ...datetimes: string[]) =>
		forecastEntries(
			{
				type,
				forecast: datetimes.map((datetime) => ({ datetime, temperature: 9 })),
			},
			"°C",
		).map((e) => e.time);

	it("takes a day that starts at midnight UTC, or has no offset, for that date", () => {
		expect(
			times(
				"daily",
				"2026-12-30T00:00:00+00:00", // Open-Meteo, IPMA, the Met Office, Météo-France
				"2026-12-31T00:00:00Z",
				"2027-01-01T00:00:00", // A template, perhaps
				"2027-01-02T12:00:00",
				"2027-01-03", // IRM KMI
			),
		).toEqual([
			"2026-12-30",
			"2026-12-31",
			"2027-01-01",
			"2027-01-02",
			"2027-01-03",
		]);
	});

	it("keeps the instant of any other day, which is on that date at home", () => {
		expect(
			times(
				"daily",
				"2026-12-30T12:00:00+00:00", // AccuWeather, at seven in New York
				"2026-12-31T06:00:00-05:00",
				"2027-01-01T00:00:00+08:00", // The Hong Kong Observatory
			),
		).toEqual([
			"2026-12-30T12:00:00Z",
			"2026-12-31T11:00:00Z",
			"2026-12-31T16:00:00Z",
		]);
	});

	it("keeps every hour as an instant, without an offset the time at home", () => {
		const [midnight, noon] = times(
			"hourly",
			"2026-12-30T00:00:00+00:00",
			"2026-12-30T12:00:00",
		);
		expect(midnight).toBe("2026-12-30T00:00:00Z");
		expect(Date.parse(noon!)).toBe(new Date(2026, 11, 30, 12).getTime());
	});

	it("leaves out only what has no time or temperature", () => {
		const entries = forecastEntries(
			{
				type: "daily",
				forecast: [
					// Environment Canada's today in the evening.
					{ datetime: "2026-12-30T00:00:00Z", temperature: null, templow: -4 },
					{ datetime: "2026-02-31T00:00:00Z", temperature: 1 },
					{ datetime: "soon", temperature: 1 },
					{
						datetime: "2026-12-31T00:00:00Z",
						temperature: 3,
						templow: null,
						condition: null,
						precipitation_probability: null,
					},
					{
						datetime: "2027-01-01T00:00:00Z",
						temperature: 4,
						precipitation_probability: -99, // IPMA's for not knowing
					},
				],
			},
			"°C",
		);
		expect(entries).toEqual([
			{ time: "2026-12-31", temperature: 3, condition: "unknown" },
			{ time: "2027-01-01", temperature: 4, condition: "unknown" },
		]);
		expect(forecastEntries({ type: "hourly", forecast: null }, "°C")).toEqual(
			[],
		);
	});

	it("makes days of daytimes and nights, each with the night after it", () => {
		const half = (
			datetime: string,
			is_daytime: boolean,
			temperature: number,
		) => ({
			datetime,
			is_daytime,
			temperature,
			condition: is_daytime ? "sunny" : "clear-night",
			precipitation_probability: is_daytime ? 10 : 80,
		});
		const entries = forecastEntries(
			{
				type: "twice_daily",
				forecast: [
					half("2026-12-29T18:00:00-05:00", false, 28),
					half("2026-12-30T06:00:00-05:00", true, 41),
					half("2026-12-30T18:00:00-05:00", false, 32),
					half("2026-12-31T06:00:00-05:00", true, 50),
				],
			},
			"°F",
		);
		expect(entries).toEqual([
			{
				time: "2026-12-30T11:00:00Z",
				condition: "clear",
				temperature: 5,
				low: 0,
				precipitationProbability: 10,
			},
			{
				time: "2026-12-31T11:00:00Z",
				condition: "clear",
				temperature: 10,
				precipitationProbability: 10,
			},
		]);
	});

	it("keeps the next 24 hours and 14 days", () => {
		const days = Array.from({ length: 20 }, (_, i) =>
			Temporal.PlainDate.from("2026-12-30").add({ days: i }).toString(),
		);
		expect(times("daily", "soon", ...days)).toEqual(days.slice(0, 14));
		const hours = Array.from({ length: 30 }, (_, i) =>
			Temporal.Instant.from("2026-12-30T00:00:00Z")
				.add({ hours: i })
				.toString(),
		);
		expect(times("hourly", ...hours)).toEqual(hours.slice(0, 24));
	});
});

describe("calendar", () => {
	it("maps timed and all-day events", () => {
		const events = calendarEvents("calendar.family", [
			{
				summary: "Swimming",
				start: { dateTime: "2026-11-22T08:30:00+00:00" },
				end: { dateTime: "2026-11-22T09:30:00+00:00" },
				uid: "a",
			},
			{
				summary: "Bin day",
				start: { date: "2026-11-23" },
				end: { date: "2026-11-24" },
				uid: "b",
				location: "",
			},
		]);
		expect(events).toEqual([
			{
				id: "calendar.family:a:2026-11-22T08:30:00+00:00",
				calendarId: "calendar.family",
				title: "Swimming",
				start: "2026-11-22T08:30:00+00:00",
				end: "2026-11-22T09:30:00+00:00",
				allDay: false,
			},
			{
				id: "calendar.family:b:2026-11-23",
				calendarId: "calendar.family",
				title: "Bin day",
				start: "2026-11-23",
				end: "2026-11-24",
				allDay: true,
			},
		]);
	});
});

describe("presence and travel", () => {
	it("is occupied when any sensor is on, since the latest change", () => {
		expect(
			presence([state("a", "off", {}, "t1"), state("b", "on", {}, "t2")]),
		).toEqual({ occupied: true, since: "t2" });
		expect(
			presence([state("a", "off", {}, "t1"), state("b", "off", {}, "t3")]),
		).toEqual({ occupied: false, since: "t3" });
		expect(presence([state("a", "unavailable")])).toBeNull();
	});

	it("reads travel times with the usual time where known", () => {
		expect(
			travel([
				{
					name: "Work",
					state: { ...state("sensor.w", "24"), last_updated: "t" },
					usual: state("sensor.wu", "18"),
				},
				{ name: "School", state: state("sensor.s", "unknown") },
			]),
		).toEqual({
			destinations: [
				{ name: "Work", minutes: 24, usualMinutes: 18, updatedAt: "t" },
			],
		});
	});
});

describe("transit", () => {
	it("maps London Underground line states and keeps descriptions of disruptions", () => {
		expect(
			transitStatus([
				{
					entity: "sensor.victoria",
					state: state("sensor.victoria", "Good Service", {
						friendly_name: "Victoria",
						Description: "Nothing to report",
					}),
				},
				{
					entity: "sensor.jubilee",
					name: "Jubilee line",
					state: state("sensor.jubilee", "Minor Delays", {
						Description: "  Minor delays due to train cancellations.  ",
					}),
				},
				{
					entity: "sensor.central",
					state: state("sensor.central", "Part Closure"),
				},
				{
					entity: "sensor.dlr",
					state: state("sensor.dlr", "unavailable"),
				},
				{
					entity: "sensor.bakerloo",
					state: state("sensor.bakerloo", "Service Closed", {
						Description: "Service closed for the night",
					}),
				},
				{ entity: "sensor.missing" },
			]),
		).toEqual({
			lines: [
				{
					id: "sensor.victoria",
					name: "Victoria",
					status: "good",
					updatedAt: "2026-11-22T07:00:00Z",
				},
				{
					id: "sensor.jubilee",
					name: "Jubilee line",
					status: "minor-delays",
					detail: "Minor delays due to train cancellations.",
					updatedAt: "2026-11-22T07:00:00Z",
				},
				{
					id: "sensor.central",
					name: "sensor.central",
					status: "part-closure",
					updatedAt: "2026-11-22T07:00:00Z",
				},
				{
					id: "sensor.dlr",
					name: "sensor.dlr",
					status: "unknown",
					updatedAt: "2026-11-22T07:00:00Z",
				},
				{
					id: "sensor.bakerloo",
					name: "sensor.bakerloo",
					status: "service-closed",
					updatedAt: "2026-11-22T07:00:00Z",
				},
			],
		});
	});
});

describe("transit states with several statuses", () => {
	const tfl = transitSourceFor("sensor.london_underground_bakerloo");

	it("shows the most severe of the statuses a London Underground sensor joins with +", () => {
		expect(mapTransitState("Minor Delays + Part Suspended", tfl)).toBe(
			"part-suspended",
		);
		expect(mapTransitState("Part Closure+Severe Delays", tfl)).toBe(
			"part-closure",
		);
	});

	it("ignores the parts it does not know, and is unknown only when it knows none", () => {
		expect(mapTransitState("Minor Delays + Something New", tfl)).toBe(
			"minor-delays",
		);
		expect(mapTransitState("Something + Else", tfl)).toBe("unknown");
	});

	it("prefers a line's own wording for the whole state", () => {
		expect(
			mapTransitState("Minor Delays + Part Suspended", tfl, {
				"minor delays + part suspended": "information",
			}),
		).toBe("information");
	});
});

describe("unrecognised transit wording", () => {
	const line = (entity: string, s: string) => ({
		entity,
		state: state(entity, s),
	});

	it("reports wording no map recognises, with what the line shows", () => {
		const seen: unknown[] = [];
		const out = transitStatus(
			[
				line(
					"sensor.london_underground_bakerloo",
					"Minor Delays + Planned Works",
				),
				line("sensor.london_underground_central", "Rail Replacement"),
				line("sensor.london_underground_victoria", "Good Service"),
			],
			(u) => seen.push(u),
		);
		expect(out.lines.map((l) => l.status)).toEqual([
			"minor-delays",
			"unknown",
			"good",
		]);
		expect(seen).toEqual([
			{
				entity: "sensor.london_underground_bakerloo",
				state: "Minor Delays + Planned Works",
				unrecognised: ["planned works"],
				source: "london_underground",
				status: "minor-delays",
			},
			{
				entity: "sensor.london_underground_central",
				state: "Rail Replacement",
				unrecognised: ["rail replacement"],
				source: "london_underground",
				status: "unknown",
			},
		]);
	});

	it("does not report a sensor with no reading, or wording a line's settings add", () => {
		const seen: unknown[] = [];
		transitStatus(
			[
				line("sensor.london_underground_dlr", "unavailable"),
				line("sensor.london_underground_jubilee", "unknown"),
				{
					...line("sensor.london_underground_circle", "Rail Replacement"),
					states: { "rail replacement": "special-service" as const },
				},
			],
			(u) => seen.push(u),
		);
		expect(seen).toEqual([]);
	});
});

describe("transit line colours", () => {
	it("uses TfL's colour for London Underground sensors, unless the settings give one", () => {
		const lines = transitStatus([
			{
				entity: "sensor.london_underground_victoria",
				name: "Victoria",
				state: state("sensor.london_underground_victoria", "Good Service"),
			},
			{
				entity: "sensor.london_underground_northern",
				colour: "#333333",
				state: state("sensor.london_underground_northern", "Good Service"),
			},
			{
				entity: "sensor.some_bus",
				state: state("sensor.some_bus", "Good Service"),
			},
		]).lines;
		expect(lines.map((l) => l.colour)).toEqual([
			"#0098d4",
			"#333333",
			undefined,
		]);
	});
});

describe("transit sources", () => {
	it("detects the London Underground source from the entity id and keeps TfL-only wording", () => {
		const [line] = transitStatus([
			{
				entity: "sensor.london_underground_central",
				state: state("sensor.london_underground_central", "Exit Only", {
					Description: "Bank station: exit only",
				}),
			},
		]).lines;
		expect(line).toMatchObject({
			status: "information",
			colour: "#e32017",
			detail: "Bank station: exit only",
		});
	});

	it("maps other operators' plain wording through the generic source", () => {
		const lines = transitStatus([
			{ entity: "sensor.s1", state: state("sensor.s1", "Delayed") },
			{
				entity: "sensor.s2",
				state: state("sensor.s2", "Cancelled", { message: "Signal failure" }),
			},
			{ entity: "sensor.s3", state: state("sensor.s3", "Exit Only") },
		]).lines;
		expect(lines.map((l) => l.status)).toEqual([
			"minor-delays",
			"suspended",
			"unknown",
		]);
		expect(lines[1]!.detail).toBe("Signal failure");
		expect(lines.every((l) => l.colour === undefined)).toBe(true);
	});

	it("uses a named source and a line's own wording before the source's", () => {
		const lines = transitStatus([
			{
				entity: "sensor.my_line",
				source: "london_underground",
				state: state("sensor.my_line", "Exit Only"),
			},
			{
				entity: "sensor.u2",
				states: { störung: "severe-delays", "good service": "information" },
				state: state("sensor.u2", " Störung "),
			},
			{
				entity: "sensor.u3",
				states: { "good service": "information" },
				state: state("sensor.u3", "Good Service"),
			},
		]).lines;
		expect(lines.map((l) => l.status)).toEqual([
			"information",
			"severe-delays",
			"information",
		]);
	});

	it("parses and validates a line's source and wording", () => {
		const parsed = parseSettings({
			url: "http://ha:8123",
			transit: [
				{
					entity: "sensor.u2",
					source: "generic",
					states: { " Störung ": "severe-delays" },
				},
			],
		});
		expect(parsed.transit[0]).toEqual({
			entity: "sensor.u2",
			source: "generic",
			states: { störung: "severe-delays" },
		});
		expect(() =>
			parseSettings({
				url: "http://ha:8123",
				transit: [{ entity: "sensor.u2", source: "nowhere" }],
			}),
		).toThrow(/Unknown transit source/);
		expect(() =>
			parseSettings({
				url: "http://ha:8123",
				transit: [{ entity: "sensor.u2", states: { late: "late" } }],
			}),
		).toThrow(/Invalid transit status/);
	});
});

describe("settings", () => {
	it("validates entity ids and URL", () => {
		expect(
			parseSettings({
				url: "http://ha.local:8123/",
				weather: "weather.home",
				calendars: ["calendar.family"],
			}),
		).toMatchObject({
			url: "http://ha.local:8123",
			calendars: [{ entity: "calendar.family" }],
			calendarDays: 62,
			calendarPastDays: 35,
			transit: [],
		});
		expect(
			parseSettings({
				url: "http://x",
				transit: [
					"sensor.victoria",
					{ entity: "sensor.jubilee", name: "Jubilee" },
				],
			}).transit,
		).toEqual([
			{ entity: "sensor.victoria" },
			{ entity: "sensor.jubilee", name: "Jubilee" },
		]);
		expect(() =>
			parseSettings({ url: "http://x", transit: ["binary_sensor.x"] }),
		).toThrow();
		expect(
			parseSettings({
				url: "http://x",
				transit: [{ entity: "sensor.x", colour: "#ABCDEF" }],
			}).transit,
		).toEqual([{ entity: "sensor.x", colour: "#abcdef" }]);
		expect(() =>
			parseSettings({
				url: "http://x",
				transit: [{ entity: "sensor.x", colour: "red" }],
			}),
		).toThrow();
		expect(() => parseSettings({ url: "ftp://x" })).toThrow();
		expect(() =>
			parseSettings({ url: "http://x", weather: "sensor.x" }),
		).toThrow();
	});
});

describe("calendar health", () => {
	it("is degraded while a calendar fails, and ok again once all are read", () => {
		expect(calendarHealth(1, false, true)).toBe("degraded");
		expect(calendarHealth(0, true, true)).toBe("ok");
		// A refresh that only ever succeeded leaves the health alone, as does one while disconnected.
		expect(calendarHealth(0, false, true)).toBeNull();
		expect(calendarHealth(0, true, false)).toBeNull();
	});

	it("logs why a fetch failed", () => {
		const error = new TypeError("fetch failed", {
			cause: Object.assign(new Error("connect ECONNREFUSED 10.0.0.2:8123"), {
				code: "ECONNREFUSED",
			}),
		});
		expect(errorText(error)).toBe(
			"TypeError: fetch failed (ECONNREFUSED: connect ECONNREFUSED 10.0.0.2:8123)",
		);
		expect(errorText(new Error("HTTP 502"))).toBe("Error: HTTP 502");
	});
});
