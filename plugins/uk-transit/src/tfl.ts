/** TfL's Unified API (docs/plugins/uk-transit.md#tfl): requests and mapping. */
import {
	TRANSIT_SEVERITY,
	type Departure,
	type TransitLineState,
} from "@skyhold/sdk";
import type { RawDeparture, StationDepartures } from "./departures";
import { RequestError, getJson } from "./http";

const BASE = "https://api.tfl.gov.uk";
/** Most line ids TfL takes in one request. */
const MAX_IDS = 20;

export const TFL_ATTRIBUTION = [
	"Powered by TfL Open Data",
	"Contains OS data © Crown copyright and database rights",
	"Geomni UK Map data © and database rights",
];

/** By `statusSeverity`, agreeing with the Home Assistant plugin's wording map. */
const SEVERITY: Record<number, TransitLineState> = {
	0: "special-service",
	1: "closed",
	2: "suspended",
	3: "part-suspended",
	4: "closed",
	5: "part-closure",
	6: "severe-delays",
	7: "reduced-service",
	8: "special-service",
	9: "minor-delays",
	10: "good",
	11: "part-closure",
	12: "information",
	13: "information",
	14: "reduced-service",
	15: "special-service",
	16: "closed",
	17: "information",
	18: "good",
	19: "information",
	20: "service-closed",
};

export const LINE_COLOURS: Record<string, string> = {
	bakerloo: "#b36305",
	central: "#e32017",
	circle: "#ffd300",
	district: "#00782a",
	dlr: "#00a4a7",
	elizabeth: "#6950a1",
	"hammersmith-city": "#f3a9bb",
	jubilee: "#a0a5a9",
	metropolitan: "#9b0056",
	northern: "#000000",
	piccadilly: "#003688",
	victoria: "#0098d4",
	"waterloo-city": "#95cdba",
	tram: "#84b817",
};

export interface LineStatus {
	id: string;
	name: string;
	status: TransitLineState;
	detail?: string;
}

interface TflStatus {
	statusSeverity?: number;
	reason?: string | null;
	validityPeriods?: Array<{
		fromDate?: string;
		toDate?: string;
		isNow?: boolean;
	}>;
}
interface TflLine {
	id: string;
	name: string;
	lineStatuses?: TflStatus[];
}

/**
 * Whether a status applies now. The dates decide: `isNow` was seen false for a closure that was
 * in force, so it only ever adds.
 */
function applies(s: TflStatus, now: number): boolean {
	const periods = s.validityPeriods ?? [];
	return (
		!periods.length ||
		periods.some(
			(p) =>
				p.isNow === true ||
				(Date.parse(p.fromDate ?? "") <= now &&
					now < Date.parse(p.toDate ?? "")),
		)
	);
}

export function lineStatus(line: TflLine, now: number): LineStatus {
	const current = (line.lineStatuses ?? [])
		.filter((s) => applies(s, now))
		.map((s) => ({
			status: SEVERITY[s.statusSeverity ?? -1] ?? ("unknown" as const),
			reason: s.reason?.trim(),
		}));
	const status = current.length
		? current
				.map((c) => c.status)
				.sort(
					(a, b) => TRANSIT_SEVERITY.indexOf(a) - TRANSIT_SEVERITY.indexOf(b),
				)[0]!
		: "unknown";
	// A reason that is only a link (observed for train companies) says nothing on a panel.
	const detail = [...new Set(current.map((c) => c.reason))]
		.filter((r) => r && !/^https?:\/\/\S+$/.test(r))
		.join("\n")
		.slice(0, 1000);
	return {
		id: line.id,
		name: line.name,
		status,
		...(detail ? { detail } : {}),
	};
}

interface Prediction {
	id?: string;
	naptanId?: string;
	lineId?: string;
	lineName?: string;
	platformName?: string;
	destinationNaptanId?: string;
	destinationName?: string;
	towards?: string;
	expectedArrival?: string;
	stationName?: string;
	vehicleId?: string;
}

interface ArrivalDeparture extends Prediction {
	scheduledTimeOfDeparture?: string;
	estimatedTimeOfDeparture?: string;
	departureStatus?: string;
	cause?: string;
}

export const stationName = (name: string | undefined): string | undefined =>
	name
		?.replace(
			/\s+(Underground Station|DLR Station|Rail Station|Tram Stop|Station)$/i,
			"",
		)
		.trim() || undefined;

/** "Westbound - Platform 5" is platform 5; "Unknown" and a bare direction are no platform. */
export function platform(text: string | undefined): string | undefined {
	const t = text?.trim();
	if (!t) return undefined;
	const named = /platform\s+([0-9]+[a-z]?|[a-z])$/i.exec(t)?.[1];
	if (named) return named;
	return /^([0-9]+[a-z]?|[a-z])$/i.test(t) ? t : undefined;
}

const instant = (v: string | undefined): string | undefined => {
	const ms = v ? Date.parse(v) : NaN;
	return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
};

function common(
	p: Prediction,
): Pick<
	RawDeparture,
	"destination" | "line" | "lineId" | "colour" | "platform" | "platformText"
> {
	const colour = p.lineId ? LINE_COLOURS[p.lineId] : undefined;
	const at = platform(p.platformName);
	return {
		destination: stationName(p.destinationName) ?? p.towards ?? "",
		...(p.lineName ? { line: p.lineName } : {}),
		...(p.lineId ? { lineId: p.lineId } : {}),
		...(colour ? { colour } : {}),
		...(at ? { platform: at } : {}),
		...(p.platformName ? { platformText: p.platformName } : {}),
	};
}

/** Tube, DLR and trams: arrival predictions. One that ends here is not a departure. */
export function fromArrivals(
	station: string,
	list: Prediction[],
): StationDepartures {
	const departures: RawDeparture[] = [];
	for (const p of list) {
		const expectedAt = instant(p.expectedArrival);
		if (!expectedAt) continue;
		if (p.destinationNaptanId && p.destinationNaptanId === station) continue;
		const c = common(p);
		if (!c.destination) continue;
		departures.push({
			id: `${p.id ?? p.vehicleId ?? ""}/${p.lineId ?? ""}/${p.platformName ?? ""}`,
			...c,
			expectedAt,
			state: "predicted",
		});
	}
	const name = stationName(list[0]?.stationName);
	return { departures, platforms: true, ...(name ? { name } : {}) };
}

/** Overground and Elizabeth line: a timetable with estimates. */
export function fromArrivalDepartures(
	station: string,
	list: ArrivalDeparture[],
): StationDepartures {
	const departures: RawDeparture[] = [];
	for (const p of list) {
		const scheduledAt = instant(p.scheduledTimeOfDeparture);
		const expectedAt = instant(p.estimatedTimeOfDeparture);
		// Neither: it ends here.
		if (!scheduledAt && !expectedAt) continue;
		if (p.departureStatus === "NotStoppingAtStation") continue;
		if (p.destinationNaptanId === station) continue;
		const c = common(p);
		if (!c.destination) continue;
		let state: Departure["state"];
		if (p.departureStatus === "Cancelled") state = "cancelled";
		else if (!scheduledAt) state = "predicted";
		else if (!expectedAt)
			state =
				p.departureStatus === "Delayed"
					? "delayed"
					: p.departureStatus === "OnTime"
						? "on-time"
						: "scheduled";
		else
			state =
				Math.abs(Date.parse(expectedAt) - Date.parse(scheduledAt)) < 60_000
					? "on-time"
					: "expected";
		departures.push({
			id: `${p.lineId ?? ""}/${scheduledAt ?? expectedAt}/${p.destinationNaptanId ?? c.destination}`,
			...c,
			...(scheduledAt ? { scheduledAt } : {}),
			...(expectedAt ? { expectedAt } : {}),
			state,
			...(p.cause ? { reason: p.cause } : {}),
		});
	}
	const name = stationName(list[0]?.stationName);
	return { departures, platforms: true, ...(name ? { name } : {}) };
}

const asList = <T>(v: unknown): T[] => {
	if (!Array.isArray(v)) throw new RequestError("unavailable");
	return v as T[];
};

/** The TfL modes this plugin shows departures and status for (D7: no buses). */
export const TFL_MODES = [
	"tube",
	"dlr",
	"overground",
	"elizabeth-line",
	"tram",
];

export interface TflStop {
	id: string;
	name: string;
	modes: string[];
}

interface StopPoint {
	id?: string;
	naptanId?: string;
	commonName?: string;
	name?: string;
	modes?: string[];
	stopType?: string;
	children?: StopPoint[];
	lines?: Array<{ id?: string; name?: string }>;
	lineModeGroups?: Array<{ modeName?: string; lineIdentifier?: string[] }>;
}

/** A stop with departures here: a station of a TfL mode, not a bus stop or a hub. */
const STATION_TYPES = new Set([
	"NaptanMetroStation",
	"NaptanRailStation",
	"NaptanFerryPort",
	"TransportInterchange",
]);
const tflModes = (modes: readonly string[] | undefined) =>
	(modes ?? []).filter((m) => TFL_MODES.includes(m));

export function tflApi(
	key: string | undefined,
	fetchImpl: typeof fetch,
): {
	status(
		ids: readonly string[],
		now: () => number,
	): Promise<{ lines: LineStatus[]; unknown: string[] }>;
	departures(
		station: string,
		lines: readonly string[],
	): Promise<StationDepartures>;
	/** A station's name, for a board with no trains to take it from. */
	name(station: string): Promise<string | undefined>;
	check(): Promise<void>;
	/** Stations of TfL's modes matching a name; an interchange gives each of its stations. */
	search(query: string): Promise<TflStop[]>;
	/** Every line of TfL's modes. */
	lines(): Promise<Array<{ id: string; name: string }>>;
	/** The lines that call at a station, buses left out. */
	stopLines(station: string): Promise<Array<{ id: string; name: string }>>;
} {
	const get = (path: string, query: Record<string, string> = {}) => {
		const url = new URL(path, BASE);
		for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
		if (key) url.searchParams.set("app_key", key);
		return getJson(url.href, {}, { fetch: fetchImpl });
	};
	const statuses = async (
		ids: readonly string[],
		now: () => number,
	): Promise<{ lines: LineStatus[]; unknown: string[] }> => {
		try {
			const list = asList<TflLine>(
				await get(`/Line/${ids.map(encodeURIComponent).join(",")}/Status`, {
					detail: "false",
				}),
			);
			return {
				lines: list.map((l) => lineStatus(l, now())),
				unknown: ids.filter((id) => !list.some((l) => l.id === id)),
			};
		} catch (error) {
			if (!(error instanceof RequestError) || error.kind !== "not-found")
				throw error;
			// One unknown id fails the whole request: halve it to find which.
			if (ids.length === 1) return { lines: [], unknown: [...ids] };
			const half = Math.ceil(ids.length / 2);
			const a = await statuses(ids.slice(0, half), now);
			const b = await statuses(ids.slice(half), now);
			return {
				lines: [...a.lines, ...b.lines],
				unknown: [...a.unknown, ...b.unknown],
			};
		}
	};
	return {
		async status(ids, now) {
			const out = { lines: [] as LineStatus[], unknown: [] as string[] };
			for (let i = 0; i < ids.length; i += MAX_IDS) {
				const r = await statuses(ids.slice(i, i + MAX_IDS), now);
				out.lines.push(...r.lines);
				out.unknown.push(...r.unknown);
			}
			return out;
		},
		async departures(station, lines) {
			const path = `/StopPoint/${encodeURIComponent(station)}`;
			// Rail stations (910G…) are Overground and Elizabeth line; the rest only predict.
			return station.startsWith("910G")
				? fromArrivalDepartures(
						station,
						asList(
							await get(`${path}/ArrivalDepartures`, {
								lineIds: lines.join(","),
							}),
						),
					)
				: fromArrivals(station, asList(await get(`${path}/Arrivals`)));
		},
		async name(station) {
			const r = (await get(`/StopPoint/${encodeURIComponent(station)}`)) as {
				commonName?: string;
			};
			return stationName(r.commonName);
		},
		async check() {
			await get("/Line/Meta/Modes");
		},
		async search(query) {
			const r = (await get(`/StopPoint/Search/${encodeURIComponent(query)}`, {
				modes: TFL_MODES.join(","),
				maxResults: "8",
			})) as { matches?: StopPoint[] };
			const out: TflStop[] = [];
			const add = (sp: StopPoint) => {
				const id = sp.naptanId ?? sp.id;
				const modes = tflModes(sp.modes);
				const name = stationName(sp.commonName ?? sp.name);
				if (id && name && modes.length && !out.some((x) => x.id === id))
					out.push({ id, name, modes });
			};
			// An interchange (HUB…) has no departures of its own: offer its stations. Four at most.
			let hubs = 0;
			for (const m of r.matches ?? []) {
				if (!m.id?.startsWith("HUB")) {
					add(m);
					continue;
				}
				if (hubs++ >= 4) continue;
				const hub = (await get(
					`/StopPoint/${encodeURIComponent(m.id)}`,
				)) as StopPoint;
				for (const c of hub.children ?? [])
					if (c.stopType && STATION_TYPES.has(c.stopType)) add(c);
			}
			return out;
		},
		async lines() {
			return asList<{ id?: string; name?: string }>(
				await get(`/Line/Mode/${TFL_MODES.join(",")}`),
			).flatMap((l) => (l.id && l.name ? [{ id: l.id, name: l.name }] : []));
		},
		async stopLines(station) {
			const sp = (await get(
				`/StopPoint/${encodeURIComponent(station)}`,
			)) as StopPoint;
			const allowed = new Set(
				(sp.lineModeGroups ?? [])
					.filter((g) => g.modeName && g.modeName !== "bus")
					.flatMap((g) => g.lineIdentifier ?? []),
			);
			return (sp.lines ?? []).flatMap((l) =>
				l.id && l.name && allowed.has(l.id) ? [{ id: l.id, name: l.name }] : [],
			);
		},
	};
}
