import { checkListsState, type ListsState } from "./lists";
import { checkPhotosState, type PhotosState } from "./photos";
import { checkRecipesState, type RecipesState } from "./recipes";
import {
	checkTvLiveState,
	checkVideoLibraryState,
	type TvLiveState,
	type VideoLibraryState,
} from "./video";
import { checkSpokenLibraryState, type SpokenLibraryState } from "./spoken";
import { checkCameraState, type CameraState } from "./camera";
import { checkEntitiesState, type EntitiesState } from "./entities";
import {
	checkMediaLibraryState,
	checkMediaPlayersState,
	type MediaLibraryState,
	type MediaPlayersState,
} from "./media-capabilities";
import { isNum, isObj, isStr } from "./check";

/**
 * Capability data shapes, version 1 (design 5.3). Providers send these in `state.update`; the
 * core validates them before consumers see them. Times are ISO 8601 strings; temperatures are
 * degrees Celsius (design 8: metric units).
 */

export type WeatherCondition =
	| "clear"
	| "partly-cloudy"
	| "cloudy"
	| "fog"
	| "rain"
	| "heavy-rain"
	| "snow"
	| "sleet"
	| "hail"
	| "thunder"
	| "wind"
	| "unknown";

export interface WeatherCurrent {
	condition: WeatherCondition;
	/** °C */
	temperature: number;
	/** Today's high and low, °C, when known. */
	high?: number;
	low?: number;
	updatedAt: string;
}

export interface WeatherForecastEntry {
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
	recipes: RecipesState;
	"media.library": MediaLibraryState;
	"media.players": MediaPlayersState;
	"video.library": VideoLibraryState;
	"tv.live": TvLiveState;
	"spoken.library": SpokenLibraryState;
	"camera.stream": CameraState;
	entities: EntitiesState;
}

const isInstant = (v: unknown) => isStr(v) && !Number.isNaN(Date.parse(v));
const isAttribution = (v: unknown) =>
	v === undefined || (Array.isArray(v) && v.length <= 10 && v.every(isStr));

function isDeparture(d: unknown): boolean {
	return (
		isObj(d) &&
		isStr(d.id) &&
		isStr(d.destination) &&
		DEPARTURE_STATES.includes(d.state as DepartureState) &&
		[d.scheduledAt, d.expectedAt].some((t) => t !== undefined) &&
		[d.scheduledAt, d.expectedAt].every(
			(t) => t === undefined || isInstant(t),
		) &&
		(d.colour === undefined ||
			(isStr(d.colour) && /^#[0-9a-f]{6}$/i.test(d.colour)))
	);
}

function isBoard(b: unknown): boolean {
	return (
		isObj(b) &&
		isStr(b.id) &&
		isStr(b.name) &&
		Array.isArray(b.departures) &&
		b.departures.length <= MAX_BOARD_DEPARTURES &&
		b.departures.every(isDeparture) &&
		(b.platforms === undefined ||
			(Array.isArray(b.platforms) && b.platforms.every(isStr))) &&
		(b.withoutPlatform === undefined || isNum(b.withoutPlatform)) &&
		(b.problem === undefined ||
			(BOARD_PROBLEMS as readonly unknown[]).includes(b.problem)) &&
		(b.updatedAt === undefined || isInstant(b.updatedAt))
	);
}

/**
 * Structural check of capability data from a provider. Returns an error message, or null if
 * the data is acceptable. Capabilities without a v1 shape yet are accepted as any JSON object.
 */
export function checkCapabilityData(
	capability: string,
	data: unknown,
): string | null {
	if (!isObj(data)) return "data must be an object";
	switch (capability) {
		case "weather.current":
			return isStr(data.condition) && isNum(data.temperature)
				? null
				: "needs condition and temperature";
		case "weather.forecast":
			return Array.isArray(data.hourly) && Array.isArray(data.daily)
				? null
				: "needs hourly and daily";
		case "calendar.events":
			return Array.isArray(data.calendars) &&
				Array.isArray(data.events) &&
				data.events.length <= 2000
				? null
				: "needs calendars and at most 2000 events";
		case "presence":
			return typeof data.occupied === "boolean" ? null : "needs occupied";
		case "travel.time":
			return Array.isArray(data.destinations) ? null : "needs destinations";
		case "transit.status":
			return Array.isArray(data.lines) &&
				data.lines.length <= 100 &&
				isAttribution(data.attribution) &&
				data.lines.every(
					(l) =>
						isObj(l) &&
						isStr(l.id) &&
						isStr(l.name) &&
						TRANSIT_SEVERITY.includes(l.status as TransitLineState) &&
						(l.scope === undefined || l.scope === "operator") &&
						(l.colour === undefined ||
							(isStr(l.colour) && /^#[0-9a-f]{6}$/i.test(l.colour))),
				)
				? null
				: "needs at most 100 lines with id, name, a known status and an optional #rrggbb colour";
		case "transit.departures":
			return Array.isArray(data.boards) &&
				data.boards.length <= MAX_BOARDS &&
				data.boards.every(isBoard) &&
				isAttribution(data.attribution)
				? null
				: `needs at most ${MAX_BOARDS} boards, each with at most ${MAX_BOARD_DEPARTURES} timed departures`;
		case "photos":
			return checkPhotosState(data);
		case "lists":
			return checkListsState(data);
		case "recipes":
			return checkRecipesState(data);
		case "media.library":
			return checkMediaLibraryState(data);
		case "media.players":
			return checkMediaPlayersState(data);
		case "video.library":
			return checkVideoLibraryState(data);
		case "tv.live":
			return checkTvLiveState(data);
		case "spoken.library":
			return checkSpokenLibraryState(data);
		case "camera.stream":
			return checkCameraState(data);
		case "entities":
			return checkEntitiesState(data);
		default:
			return null;
	}
}
