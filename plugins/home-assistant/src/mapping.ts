/**
 * Pure mappings from Home Assistant data to Skyhold capability data (version 1). Kept free
 * of I/O so they can be tested with recorded payloads.
 */
import type {
	CalendarEvent,
	Presence,
	TravelTime,
	WeatherCondition,
	WeatherCurrent,
	WeatherForecastEntry,
} from "@skyhold/sdk";

export interface HaState {
	entity_id: string;
	state: string;
	attributes: Record<string, unknown>;
	last_changed: string;
	last_updated?: string;
}

/** Home Assistant weather conditions (weather entity documentation) to Skyhold's set. */
const CONDITIONS: Record<string, WeatherCondition> = {
	"clear-night": "clear",
	sunny: "clear",
	partlycloudy: "partly-cloudy",
	cloudy: "cloudy",
	fog: "fog",
	rainy: "rain",
	pouring: "heavy-rain",
	snowy: "snow",
	"snowy-rainy": "sleet",
	hail: "hail",
	lightning: "thunder",
	"lightning-rainy": "thunder",
	windy: "wind",
	"windy-variant": "wind",
	exceptional: "unknown",
};

export function mapCondition(condition: unknown): WeatherCondition {
	return CONDITIONS[String(condition)] ?? "unknown";
}

export function toCelsius(value: unknown, unit: unknown): number | undefined {
	const n = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(n)) return undefined;
	const c = unit === "°F" ? ((n - 32) * 5) / 9 : n;
	return Math.round(c * 10) / 10;
}

export interface HaForecastEntry {
	datetime: string;
	condition?: string;
	temperature?: number;
	templow?: number;
	precipitation_probability?: number;
}

export function forecastEntries(
	entries: HaForecastEntry[],
	unit: unknown,
	limit: number,
): WeatherForecastEntry[] {
	const out: WeatherForecastEntry[] = [];
	for (const e of entries.slice(0, limit)) {
		const temperature = toCelsius(e.temperature, unit);
		if (temperature === undefined || !e.datetime) continue;
		const entry: WeatherForecastEntry = {
			time: e.datetime,
			condition: mapCondition(e.condition),
			temperature,
		};
		const low = toCelsius(e.templow, unit);
		if (low !== undefined) entry.low = low;
		if (typeof e.precipitation_probability === "number")
			entry.precipitationProbability = e.precipitation_probability;
		out.push(entry);
	}
	return out;
}

export function weatherCurrent(
	state: HaState,
	today: WeatherForecastEntry | undefined,
	nowIso: string,
): WeatherCurrent | null {
	const unit = state.attributes.temperature_unit;
	const temperature = toCelsius(state.attributes.temperature, unit);
	if (
		temperature === undefined ||
		state.state === "unavailable" ||
		state.state === "unknown"
	)
		return null;
	const current: WeatherCurrent = {
		condition: mapCondition(state.state),
		temperature,
		updatedAt: state.last_updated ?? nowIso,
	};
	if (today) {
		current.high = today.temperature;
		if (today.low !== undefined) current.low = today.low;
	}
	return current;
}

export interface HaCalendarEvent {
	summary?: string;
	description?: string | null;
	location?: string | null;
	uid?: string | null;
	recurrence_id?: string | null;
	start: { date?: string; dateTime?: string };
	end: { date?: string; dateTime?: string };
}

export function calendarEvents(
	calendarId: string,
	events: HaCalendarEvent[],
): CalendarEvent[] {
	const out: CalendarEvent[] = [];
	for (const e of events) {
		const start = e.start?.dateTime ?? e.start?.date;
		const end = e.end?.dateTime ?? e.end?.date;
		if (!start || !end) continue;
		const event: CalendarEvent = {
			id: `${calendarId}:${e.uid ?? ""}:${e.recurrence_id ?? start}`,
			calendarId,
			title: (e.summary ?? "").slice(0, 200),
			start,
			end,
			allDay: !e.start.dateTime,
		};
		if (e.location) event.location = e.location.slice(0, 200);
		if (e.description) event.description = e.description.slice(0, 1000);
		out.push(event);
	}
	return out;
}

const PRESENT = new Set(["on", "home", "detected", "occupied"]);

export function presence(states: Array<HaState | undefined>): Presence | null {
	const known = states.filter(
		(s): s is HaState =>
			!!s && s.state !== "unavailable" && s.state !== "unknown",
	);
	if (known.length === 0) return null;
	const occupied = known.some((s) => PRESENT.has(s.state));
	const relevant = known.filter((s) => PRESENT.has(s.state) === occupied);
	const since =
		relevant
			.map((s) => s.last_changed)
			.sort()
			.at(-1) ?? known[0]!.last_changed;
	return { occupied, since };
}

export function travel(
	destinations: Array<{ name: string; state?: HaState; usual?: HaState }>,
): TravelTime {
	const out: TravelTime["destinations"] = [];
	for (const d of destinations) {
		const minutes = Number(d.state?.state);
		if (!d.state || !Number.isFinite(minutes)) continue;
		const entry: TravelTime["destinations"][number] = {
			name: d.name,
			minutes: Math.round(minutes),
			updatedAt: d.state.last_updated ?? d.state.last_changed,
		};
		const usual = Number(d.usual?.state);
		if (d.usual && Number.isFinite(usual))
			entry.usualMinutes = Math.round(usual);
		out.push(entry);
	}
	return { destinations: out };
}

/**
 * The plugin's health after a calendar refresh: degraded while any calendar cannot be read, and
 * ok again once every one is read after a failure (while connected), so the panel's warning does
 * not outlast the problem. Null leaves the health as it is.
 */
export function calendarHealth(
	failed: number,
	wasFailing: boolean,
	connected: boolean,
): "degraded" | "ok" | null {
	if (failed) return "degraded";
	return wasFailing && connected ? "ok" : null;
}

/** What Home Assistant says when it does not do something. Anything else is no answer. */
export const isRefusal = (
	error: unknown,
): error is { code: string; message?: string } =>
	!(error instanceof Error) &&
	typeof (error as { code?: unknown } | null)?.code === "string";

/** An error's text with its cause, which is where Node's `fetch failed` keeps the reason. */
export function errorText(error: unknown): string {
	if (isRefusal(error)) return `${error.code}: ${error.message ?? ""}`;
	const cause = (error as { cause?: unknown } | null)?.cause;
	const own = String(error);
	if (!cause) return own;
	const code = (cause as { code?: unknown }).code;
	return `${own} (${typeof code === "string" ? `${code}: ` : ""}${String((cause as Error).message ?? cause)})`.slice(
		0,
		300,
	);
}
