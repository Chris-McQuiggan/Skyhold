/**
 * Line status sensors to `transit.status` (see docs/plugins/home-assistant.md, Transit).
 *
 * Each Home Assistant integration that reports line status words it in its operator's own way.
 * A transit source holds one integration's wording map, the attributes that carry its
 * description of a disruption, and optionally its operator's line colours. A sensor's source is
 * the one named in its settings, else the one whose entity pattern it matches, else `generic`.
 * A line's own `states` setting is checked before its source, so an integration without a
 * built-in source still works from configuration alone.
 */

import {
	TRANSIT_SEVERITY,
	type TransitLine,
	type TransitLineState,
	type TransitStatus,
} from "@skyhold/sdk";
import type { HaState } from "./mapping";

export interface TransitSource {
	id: string;
	/** Sensors this source applies to when none is named; group 1, if any, is the line key. */
	entityPattern?: RegExp;
	/** Wording, lower-cased and trimmed, to Skyhold's neutral states. */
	states: Readonly<Record<string, TransitLineState>>;
	/** Attributes holding the provider's description of a disruption, first non-empty wins. */
	detailAttributes: readonly string[];
	/** Line colours by line key (the pattern's group 1). */
	colours?: Readonly<Record<string, string>>;
}

/**
 * Plain operator wording common in English-language status feeds. Used for any sensor without a
 * more specific source.
 */
const GENERIC_STATES: Record<string, TransitLineState> = {
	"good service": "good",
	"normal service": "good",
	"on time": "good",
	"no issues": "good",
	"no disruption": "good",
	ok: "good",
	"minor delays": "minor-delays",
	delays: "minor-delays",
	delayed: "minor-delays",
	"severe delays": "severe-delays",
	"major delays": "severe-delays",
	"reduced service": "reduced-service",
	"part suspended": "part-suspended",
	suspended: "suspended",
	cancelled: "suspended",
	"part closure": "part-closure",
	"part closed": "part-closure",
	closed: "closed",
	"planned closure": "closed",
	"not running": "closed",
	"no service": "closed",
	"service closed": "service-closed",
	"special service": "special-service",
	diverted: "special-service",
	"replacement bus": "special-service",
	information: "information",
	"issues reported": "information",
};

/** TfL's status wording, as Home Assistant's London Underground integration reports it. */
const TFL_STATES: Record<string, TransitLineState> = {
	"good service": "good",
	"no issues": "good",
	"minor delays": "minor-delays",
	"severe delays": "severe-delays",
	"reduced service": "reduced-service",
	"change of frequency": "reduced-service",
	"part suspended": "part-suspended",
	suspended: "suspended",
	"part closure": "part-closure",
	"part closed": "part-closure",
	closed: "closed",
	"service closed": "service-closed",
	"planned closure": "closed",
	"not running": "closed",
	"no service": "closed",
	"special service": "special-service",
	"bus service": "special-service",
	diverted: "special-service",
	information: "information",
	"issues reported": "information",
	"exit only": "information",
	"no step free access": "information",
};

/** TfL's line colours, keyed by the London Underground integration's sensor suffix. */
const TFL_LINE_COLOURS: Record<string, string> = {
	bakerloo: "#b36305",
	central: "#e32017",
	circle: "#ffd300",
	district: "#00782a",
	dlr: "#00a4a7",
	elizabeth_line: "#6950a1",
	hammersmith_city: "#f3a9bb",
	jubilee: "#a0a5a9",
	metropolitan: "#9b0056",
	northern: "#000000",
	piccadilly: "#003688",
	victoria: "#0098d4",
	waterloo_city: "#95cdba",
	london_overground: "#ee7c0e",
	tram: "#84b817",
};

/** Built-in sources. Add an integration here with its wording, detail attribute and colours. */
export const TRANSIT_SOURCES: readonly TransitSource[] = [
	{
		id: "london_underground",
		entityPattern: /^sensor\.london_underground_([a-z0-9_]+)$/,
		states: TFL_STATES,
		detailAttributes: ["Description"],
		colours: TFL_LINE_COLOURS,
	},
	{
		id: "generic",
		states: GENERIC_STATES,
		detailAttributes: ["Description", "description", "message", "reason"],
	},
];

export const TRANSIT_SOURCE_IDS: readonly string[] = TRANSIT_SOURCES.map(
	(s) => s.id,
);

const GENERIC = TRANSIT_SOURCES.find((s) => s.id === "generic")!;

/** The named source, else the first whose entity pattern matches, else `generic`. */
export function transitSourceFor(
	entity: string,
	named?: string,
): TransitSource {
	if (named) {
		const source = TRANSIT_SOURCES.find((s) => s.id === named);
		if (source) return source;
	}
	return TRANSIT_SOURCES.find((s) => s.entityPattern?.test(entity)) ?? GENERIC;
}

function wording(state: unknown): string {
	return String(state).trim().toLowerCase();
}

/**
 * A state's wording mapped through the line's overrides, then its source. A state that names
 * several statuses joined by "+" (Home Assistant's London Underground integration reports
 * "Minor Delays + Part Suspended" when TfL gives a line more than one) is the most severe of
 * the parts it knows, and `unknown` only when it knows none of them.
 */
export function mapTransitState(
	state: unknown,
	source: TransitSource = GENERIC,
	overrides?: Readonly<Record<string, TransitLineState>>,
): TransitLineState {
	return readTransitState(state, source, overrides).status;
}

/** Home Assistant's own states for a sensor with no reading: not wording to map. */
const NO_READING = new Set(["unavailable", "unknown", ""]);

/**
 * The status, and any wording (lower-cased) that neither the line's overrides nor its source
 * recognise, so it can be reported and added to a map.
 */
export function readTransitState(
	state: unknown,
	source: TransitSource = GENERIC,
	overrides?: Readonly<Record<string, TransitLineState>>,
): { status: TransitLineState; unrecognised: string[] } {
	const one = (key: string) => overrides?.[key] ?? source.states[key];
	const key = wording(state);
	const whole = one(key);
	if (whole) return { status: whole, unrecognised: [] };
	if (NO_READING.has(key)) return { status: "unknown", unrecognised: [] };
	const parts = key
		.split("+")
		.map((part) => part.trim())
		.filter((part) => part !== "");
	const known: TransitLineState[] = [];
	const unrecognised: string[] = [];
	for (const part of parts) {
		const s = one(part);
		if (s) known.push(s);
		else unrecognised.push(part);
	}
	const status = known.length
		? known.reduce((a, b) =>
				TRANSIT_SEVERITY.indexOf(b) < TRANSIT_SEVERITY.indexOf(a) ? b : a,
			)
		: "unknown";
	return { status, unrecognised };
}

/** Wording a line's sensor reported that no map recognises (see `transitStatus`). */
export interface UnrecognisedTransitState {
	entity: string;
	/** The sensor's whole state, as Home Assistant reports it. */
	state: string;
	/** The parts of it no map recognises, lower-cased as they would be keyed in `states`. */
	unrecognised: string[];
	source: string;
	status: TransitLineState;
}

/** The source's colour for this sensor, when its pattern names a line the source knows. */
export function sourceLineColour(
	entity: string,
	source: TransitSource,
): string | undefined {
	const key = source.entityPattern?.exec(entity)?.[1];
	return key ? source.colours?.[key] : undefined;
}

export interface TransitLineInput {
	entity: string;
	name?: string;
	colour?: string;
	/** A built-in source id; detected from the entity id when absent. */
	source?: string;
	/** Extra or replacement wording for this line, already lower-cased. */
	states?: Readonly<Record<string, TransitLineState>>;
	state?: HaState;
}

export function transitStatus(
	lines: TransitLineInput[],
	onUnrecognised?: (u: UnrecognisedTransitState) => void,
): TransitStatus {
	const out: TransitLine[] = [];
	for (const l of lines) {
		if (!l.state) continue;
		const source = transitSourceFor(l.entity, l.source);
		const name =
			l.name ??
			(l.state.attributes.friendly_name as string | undefined) ??
			l.entity;
		const line: TransitLine = {
			id: l.entity,
			name: String(name).slice(0, 40),
			status: "unknown",
			updatedAt: l.state.last_updated ?? l.state.last_changed,
		};
		const read = readTransitState(l.state.state, source, l.states);
		line.status = read.status;
		if (read.unrecognised.length)
			onUnrecognised?.({
				entity: l.entity,
				state: String(l.state.state),
				unrecognised: read.unrecognised,
				source: source.id,
				status: read.status,
			});
		const colour = l.colour ?? sourceLineColour(l.entity, source);
		if (colour) line.colour = colour;
		const detail = source.detailAttributes
			.map((a) => l.state!.attributes[a])
			.find((d): d is string => typeof d === "string" && d.trim() !== "");
		if (detail && line.status !== "good" && line.status !== "service-closed")
			line.detail = detail.trim().slice(0, 500);
		out.push(line);
	}
	return { lines: out };
}
