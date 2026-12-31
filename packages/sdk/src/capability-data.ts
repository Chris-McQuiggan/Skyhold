import { LISTS_STATE_SPEC, type ListsState } from "./lists";
import { REMINDERS_STATE_SPEC, type RemindersState } from "./reminders";
import { PHOTOS_STATE_SPEC, type PhotosState } from "./photos";
import { RECIPES_STATE_SPEC, type RecipesState } from "./recipes";
import {
	TV_LIVE_STATE_SPEC,
	VIDEO_LIBRARY_STATE_SPEC,
	type TvLiveState,
	type VideoLibraryState,
} from "./video";
import { SPOKEN_LIBRARY_STATE_SPEC, type SpokenLibraryState } from "./spoken";
import { CAMERA_STATE_SPEC, type CameraState } from "./camera";
import { ENTITIES_STATE_SPEC, type EntitiesState } from "./entities";
import { ASSISTANT_PRESENCE_SPEC, type AssistantPresence } from "./assistant";
import { TIMERS_STATE_SPEC, type TimersState } from "./timers";
import {
	MEDIA_LIBRARY_STATE_SPEC,
	MEDIA_PLAYERS_STATE_SPEC,
	type MediaLibraryState,
	type MediaPlayersState,
} from "./media-capabilities";
import {
	bool,
	colour,
	count,
	dateOrInstant,
	id,
	instant,
	lines,
	list,
	num,
	oneOf,
	opt,
	project,
	refine,
	text,
	type Spec,
} from "./project";

/**
 * Capability data shapes, version 1 (design 5.3). Providers send these in `state.update`; the
 * core validates them before consumers see them. Times are ISO 8601 strings; temperatures are
 * degrees Celsius (design 8: metric units).
 */

export const WEATHER_CONDITIONS = [
	"clear",
	"partly-cloudy",
	"cloudy",
	"fog",
	"rain",
	"heavy-rain",
	"snow",
	"sleet",
	"hail",
	"thunder",
	"wind",
	"unknown",
] as const;
export type WeatherCondition = (typeof WEATHER_CONDITIONS)[number];

export interface WeatherCurrent {
	condition: WeatherCondition;
	/** °C */
	temperature: number;
	/** Today's high and low, °C, from a provider that says them apart from its forecast. */
	high?: number;
	low?: number;
	updatedAt: string;
}

export interface WeatherForecastEntry {
	/** An instant; for a day also its date. */
	time: string;
	condition: WeatherCondition;
	temperature: number;
	low?: number;
	precipitationProbability?: number;
}

export interface WeatherForecast {
	hourly: WeatherForecastEntry[];
	daily: WeatherForecastEntry[];
	updatedAt: string;
}

export interface CalendarInfo {
	id: string;
	name: string;
}

export interface CalendarEvent {
	id: string;
	calendarId: string;
	title: string;
	/** Date (all-day, `2026-11-22`) or date-time with offset. */
	start: string;
	end: string;
	allDay: boolean;
	location?: string;
	description?: string;
}

export interface CalendarEvents {
	calendars: CalendarInfo[];
	events: CalendarEvent[];
	rangeStart: string;
	rangeEnd: string;
	updatedAt: string;
}

export interface Presence {
	occupied: boolean;
	/** When the occupied state last changed. */
	since: string;
}

export interface TravelTime {
	destinations: Array<{
		/** Stable id; the name when absent. */
		id?: string;
		name: string;
		minutes: number;
		usualMinutes?: number;
		updatedAt: string;
	}>;
}

/**
 * Provider-neutral status of a public transport line, in the order of {@link TRANSIT_SEVERITY}.
 * Providers map their own wording onto it; `unknown` when the provider has no current status.
 * `service-closed` is the line's normal closure outside its operating hours, not a disruption.
 */
export type TransitLineState =
	| "closed"
	| "suspended"
	| "part-closure"
	| "part-suspended"
	| "severe-delays"
	| "reduced-service"
	| "minor-delays"
	| "special-service"
	| "information"
	| "unknown"
	| "service-closed"
	| "good";

/** Every line state, most severe first. */
export const TRANSIT_SEVERITY: readonly TransitLineState[] = [
	"closed",
	"suspended",
	"part-closure",
	"part-suspended",
	"severe-delays",
	"reduced-service",
	"minor-delays",
	"special-service",
	"information",
	"unknown",
	"service-closed",
	"good",
];

export interface TransitLine {
	id: string;
	/** Display name, for example "Victoria". */
	name: string;
	status: TransitLineState;
	/** The line's identifying colour as `#rrggbb`, shown beside its name (never alone). */
	colour?: string;
	/** The provider's own description of a disruption, in the provider's language. */
	detail?: string;
	/** The status is the operator's as a whole, although the line is one of its routes. */
	scope?: "operator";
	updatedAt: string;
}

export interface TransitStatus {
	lines: TransitLine[];
	/** Credits a source's terms require, as they must be worded (ADR-034). */
	attribution?: string[];
}

/**
 * - `on-time`, `expected` (another time is expected), `delayed` (no time known), `cancelled`;
 * - `scheduled`: timetabled, and the provider says nothing more that is understood;
 * - `predicted`: no timetable to compare with.
 */
export const DEPARTURE_STATES = [
	"on-time",
	"expected",
	"delayed",
	"cancelled",
	"scheduled",
	"predicted",
] as const;
export type DepartureState = (typeof DEPARTURE_STATES)[number];

export interface Departure {
	id: string;
	destination: string;
	/** "via" text, where the provider gives it. */
	via?: string;
	/** Line or operator name. */
	line?: string;
	/** `#rrggbb`, never shown alone. */
	colour?: string;
	platform?: string;
	/** ISO instants; at least one is present. */
	scheduledAt?: string;
	expectedAt?: string;
	state: DepartureState;
	/** The provider's own words, in its language. */
	reason?: string;
}

export const BOARD_PROBLEMS = [
	"unavailable",
	"not-authorised",
	"unknown-station",
	"no-platforms",
] as const;

export interface DepartureBoard {
	/** The provider's own id, kept when the name changes. */
	id: string;
	name: string;
	/** The platforms it is limited to; absent when it shows every platform. */
	platforms?: string[];
	/** Soonest first, already limited to the board's platforms. */
	departures: Departure[];
	/** Left out because no platform is known yet. */
	withoutPlatform?: number;
	/** Why the board cannot be current. */
	problem?: (typeof BOARD_PROBLEMS)[number];
	/** When its source last answered; absent when it never has. */
	updatedAt?: string;
}

/** Live departures by board (ADR-034). */
export interface TransitDepartures {
	boards: DepartureBoard[];
	attribution?: string[];
}

export const MAX_BOARDS = 20;

/** Bounds on the capabilities defined in this file (ADR-041). */
export const CAPABILITY_LIMITS = {
	/** A week of hours. */
	forecastHours: 168,
	forecastDays: 31,
	calendars: 100,
	events: 2000,
	destinations: 50,
	transitLines: 100,
	attribution: 10,
	platforms: 50,
} as const;
export const MAX_BOARD_DEPARTURES = 20;

export interface CapabilityDataMap {
	"weather.current": WeatherCurrent;
	"weather.forecast": WeatherForecast;
	"calendar.events": CalendarEvents;
	presence: Presence;
	"travel.time": TravelTime;
	"transit.status": TransitStatus;
	"transit.departures": TransitDepartures;
	photos: PhotosState;
	lists: ListsState;
	timers: TimersState;
	reminders: RemindersState;
	recipes: RecipesState;
	"media.library": MediaLibraryState;
	"media.players": MediaPlayersState;
	"video.library": VideoLibraryState;
	"tv.live": TvLiveState;
	"spoken.library": SpokenLibraryState;
	"camera.stream": CameraState;
	entities: EntitiesState;
	"assistant.presence": AssistantPresence;
}

// ---- Projection (ADR-041) -------------------------------------------------------------------

const condition = oneOf(WEATHER_CONDITIONS);
const forecastEntry: Spec<WeatherForecastEntry> = {
	// Daily entries may be a calendar date.
	time: dateOrInstant(),
	condition,
	temperature: num(),
	low: opt(num()),
	precipitationProbability: opt(num({ min: 0, max: 100 })),
};
const attribution = list(text(), CAPABILITY_LIMITS.attribution);
const departure = refine<Departure>(
	{
		id: id(),
		destination: text(),
		via: opt(text()),
		line: opt(text()),
		colour: opt(colour()),
		platform: opt(text()),
		scheduledAt: opt(instant()),
		expectedAt: opt(instant()),
		state: oneOf(DEPARTURE_STATES),
		reason: opt(lines()),
	},
	(d) =>
		d.scheduledAt === undefined && d.expectedAt === undefined
			? "needs scheduledAt or expectedAt"
			: null,
);

/**
 * The spec for each capability's state (ADR-041): the only validator of provider data. Every
 * capability a provider may publish is here; any other is refused.
 */
export const CAPABILITY_SPECS: {
	readonly [C in keyof CapabilityDataMap]: Spec<CapabilityDataMap[C]>;
} = {
	"weather.current": {
		condition,
		temperature: num(),
		high: opt(num()),
		low: opt(num()),
		updatedAt: instant(),
	},
	"weather.forecast": {
		hourly: list(forecastEntry, CAPABILITY_LIMITS.forecastHours),
		daily: list(forecastEntry, CAPABILITY_LIMITS.forecastDays),
		updatedAt: instant(),
	},
	"calendar.events": {
		calendars: list({ id: id(), name: text() }, CAPABILITY_LIMITS.calendars),
		events: list(
			{
				id: id(),
				calendarId: id(),
				title: text(),
				start: dateOrInstant(),
				end: dateOrInstant(),
				allDay: bool,
				location: opt(text()),
				description: opt(lines()),
			},
			CAPABILITY_LIMITS.events,
		),
		rangeStart: dateOrInstant(),
		rangeEnd: dateOrInstant(),
		updatedAt: instant(),
	},
	presence: { occupied: bool, since: instant() },
	"travel.time": {
		destinations: list(
			{
				id: opt(id()),
				name: text(),
				minutes: num({ min: 0 }),
				usualMinutes: opt(num({ min: 0 })),
				updatedAt: instant(),
			},
			CAPABILITY_LIMITS.destinations,
		),
	},
	"transit.status": {
		lines: list(
			{
				id: id(),
				name: text(),
				status: oneOf(TRANSIT_SEVERITY),
				colour: opt(colour()),
				detail: opt(lines()),
				scope: opt(oneOf({ operator: true })),
				updatedAt: instant(),
			},
			CAPABILITY_LIMITS.transitLines,
		),
		attribution: opt(attribution),
	},
	"transit.departures": {
		boards: list(
			{
				id: id(),
				name: text(),
				platforms: opt(list(id(), CAPABILITY_LIMITS.platforms)),
				departures: list(departure, MAX_BOARD_DEPARTURES),
				withoutPlatform: opt(count()),
				problem: opt(oneOf(BOARD_PROBLEMS)),
				updatedAt: opt(instant()),
			},
			MAX_BOARDS,
		),
		attribution: opt(attribution),
	},
	photos: PHOTOS_STATE_SPEC,
	lists: LISTS_STATE_SPEC,
	recipes: RECIPES_STATE_SPEC,
	"media.library": MEDIA_LIBRARY_STATE_SPEC,
	"media.players": MEDIA_PLAYERS_STATE_SPEC,
	"video.library": VIDEO_LIBRARY_STATE_SPEC,
	"tv.live": TV_LIVE_STATE_SPEC,
	"spoken.library": SPOKEN_LIBRARY_STATE_SPEC,
	"camera.stream": CAMERA_STATE_SPEC,
	entities: ENTITIES_STATE_SPEC,
	timers: TIMERS_STATE_SPEC,
	reminders: REMINDERS_STATE_SPEC,
	"assistant.presence": ASSISTANT_PRESENCE_SPEC,
};

const specFor = (capability: string): unknown =>
	Object.hasOwn(CAPABILITY_SPECS, capability)
		? (CAPABILITY_SPECS as Record<string, unknown>)[capability]
		: undefined;

/**
 * Check and project capability data from a provider onto its contract (ADR-041): unknown fields
 * dropped, every value checked, strings normalised. The value to store with the paths of invalid
 * optional values dropped from it, or the problem that refuses it. A capability without a spec is
 * refused, never passed through unchecked.
 */
export function acceptCapabilityData(
	capability: string,
	data: unknown,
):
	| { ok: true; data: unknown; dropped: string[] }
	| { ok: false; problem: string } {
	const spec = specFor(capability);
	if (spec === undefined)
		return { ok: false, problem: `unknown capability ${capability}` };
	const projected = project(spec, data);
	return projected.ok
		? { ok: true, data: projected.value, dropped: projected.dropped }
		: { ok: false, problem: projected.error };
}

/**
 * The problem that would refuse capability data from a provider, or null if it is accepted.
 * Invalid optional values are not problems: the core drops them (`acceptCapabilityData`).
 */
export function checkCapabilityData(
	capability: string,
	data: unknown,
): string | null {
	const accepted = acceptCapabilityData(capability, data);
	return accepted.ok ? null : accepted.problem;
}
