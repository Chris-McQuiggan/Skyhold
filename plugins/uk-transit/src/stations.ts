/**
 * National Rail stations by name, from the Knowledgebase Stations feed (RSPS5050), for the admin
 * remote's station lookup (ADR-031). The feed lists every station in full, so only
 * each station's CRS code and name are kept, in a cache in the instance's data directory.
 *
 * The product comes as XML (RSPS5050) and as JSON ("NationalRail Knowledgebase Stations (JSON)").
 * Which one is told from the body. The JSON form's field names were not published where they could
 * be read, so any object with a CRS code and a name is taken, however deep
 * (docs/plugins/uk-transit.md, open check 7).
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { XmlElement, XmlText, parseXml, type XmlNode } from "@rgrove/parse-xml";
import { RequestError, STATIONS_LIMIT, getText } from "./http";

export interface RailStation {
	crs: string;
	name: string;
}

/** A week: stations open and are renamed rarely. */
export const STATIONS_CACHE_MS = 7 * 24 * 60 * 60 * 1000;
const CACHE_FILE = "rail-stations.json";
const CRS = /^[A-Z]{3}$/;

const local = (name: string) => name.slice(name.indexOf(":") + 1);
const elements = (nodes: readonly XmlNode[]): XmlElement[] =>
	nodes.filter((n): n is XmlElement => n instanceof XmlElement);
const textOf = (e: XmlElement | undefined): string =>
	e
		? e.children
				.map((c) => (c instanceof XmlText ? c.text : ""))
				.join("")
				.trim()
		: "";

/** The station list in either form, told apart by its first character. */
export function parseStationList(body: string): RailStation[] {
	const start = body.trimStart()[0];
	return start === "{" || start === "["
		? parseStationsJson(body)
		: parseStations(body);
}

const CRS_KEY = /^(crs|crs_?code|crscode|code)$/i;
const NAME_KEY = /^(name|station_?name|stationname)$/i;

/** Every object with a CRS code and a name, however deep in the JSON. */
export function parseStationsJson(text: string): RailStation[] {
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		throw new RequestError("unavailable");
	}
	const out = new Map<string, string>();
	const walk = (v: unknown, depth: number) => {
		if (depth > 8 || !v || typeof v !== "object") return;
		if (Array.isArray(v)) {
			for (const x of v) walk(x, depth + 1);
			return;
		}
		const entries = Object.entries(v as Record<string, unknown>);
		const crs = entries.find(
			([k, x]) =>
				CRS_KEY.test(k) && typeof x === "string" && CRS.test(x.trim()),
		)?.[1] as string | undefined;
		const name = entries.find(
			([k, x]) => NAME_KEY.test(k) && typeof x === "string" && x.trim(),
		)?.[1] as string | undefined;
		if (crs && name && !out.has(crs.trim()))
			out.set(crs.trim(), name.trim().slice(0, 120));
		else for (const [, x] of entries) walk(x, depth + 1);
	};
	walk(data, 0);
	return [...out].map(([crs, name]) => ({ crs, name }));
}

/** Every `Station` with a CRS code and a name, however deep in the document. */
export function parseStations(xml: string): RailStation[] {
	// Refused before parsing: no entity expansion or external entities.
	if (/<!DOCTYPE/i.test(xml)) throw new RequestError("unavailable");
	let top: XmlElement | null = null;
	try {
		top = parseXml(xml.trim()).root;
	} catch {
		// Not XML.
	}
	if (!top) throw new RequestError("unavailable");
	const out = new Map<string, string>();
	const walk = (e: XmlElement) => {
		for (const c of elements(e.children)) {
			if (local(c.name) !== "Station") {
				walk(c);
				continue;
			}
			const own = elements(c.children);
			const crs = textOf(own.find((x) => local(x.name) === "CrsCode"));
			const name = textOf(own.find((x) => local(x.name) === "Name"));
			if (CRS.test(crs) && name) out.set(crs, name.slice(0, 120));
		}
	};
	walk(top);
	return [...out].map(([crs, name]) => ({ crs, name }));
}

interface Cache {
	url: string;
	fetchedAt: number;
	stations: RailStation[];
}

/** The stations, from the cache while it is current for this URL, else from the feed. */
export async function railStations(
	url: string,
	key: string,
	dataDir: string,
	options: { fetch: typeof fetch; now: () => number },
): Promise<RailStation[]> {
	const file = join(dataDir, CACHE_FILE);
	try {
		const c = JSON.parse(await readFile(file, "utf8")) as Cache;
		if (
			c.url === url &&
			options.now() - c.fetchedAt < STATIONS_CACHE_MS &&
			Array.isArray(c.stations) &&
			c.stations.length
		)
			return c.stations;
	} catch {
		// No cache yet, or unreadable: fetch.
	}
	const stations = parseStationList(
		await getText(
			url,
			{ "x-apikey": key },
			{ fetch: options.fetch, limit: STATIONS_LIMIT, timeoutMs: 60_000 },
		),
	);
	if (!stations.length) throw new RequestError("unavailable");
	try {
		await mkdir(dataDir, { recursive: true });
		const c: Cache = { url, fetchedAt: options.now(), stations };
		await writeFile(file, JSON.stringify(c), { mode: 0o600 });
	} catch {
		// A cache that cannot be written only costs a fetch next time.
	}
	return stations;
}

/** Stations matching what was typed: its CRS code first, then names starting with it. */
export function matchStations(
	stations: readonly RailStation[],
	query: string,
	max = 20,
): RailStation[] {
	const q = query.trim().toLowerCase();
	if (!q) return [];
	const rank = (s: RailStation) => {
		const name = s.name.toLowerCase();
		if (s.crs.toLowerCase() === q) return 0;
		if (name === q) return 1;
		if (name.startsWith(q)) return 2;
		if (name.split(/[\s(-]+/).some((w) => w.startsWith(q))) return 3;
		return name.includes(q) ? 4 : 5;
	};
	return stations
		.map((s) => [rank(s), s] as const)
		.filter(([r]) => r < 5)
		.sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name))
		.slice(0, max)
		.map(([, s]) => s);
}
