/** Per-instance settings (docs/plugins/uk-transit.md#configuration). */
import { MAX_BOARDS, trimTrailingSlashes } from "@skyhold/sdk";

export interface LineSetting {
	/** A TfL line id, `nr:SW` (a train company) or `nr:SW/Alton Line` (one of its routes). */
	id: string;
	name?: string;
	colour?: string;
}

export interface BoardSetting {
	id: string;
	name?: string;
	source: "tfl" | "nr";
	/** Stop id, or CRS code. */
	station: string;
	platforms: string[];
	direction?: string;
	lines: string[];
	callingAt?: string;
	unknownPlatform: "hide" | "show";
	walkMinutes: number;
}

export interface UkTransitSettings {
	lines: LineSetting[];
	allCompanies: boolean;
	boards: BoardSetting[];
	railBoardUrl?: string;
	serviceIndicatorUrl?: string;
	incidentsUrl?: string;
	/** The Knowledgebase Stations feed, for finding National Rail stations by name. */
	stationsUrl?: string;
}

/** The only Rail Data Marketplace origin a key is ever sent to. */
export const RAIL_ORIGIN = "https://api1.raildata.org.uk";
const MAX_LINES = 60;

const isObject = (v: unknown): v is Record<string, unknown> =>
	!!v && typeof v === "object" && !Array.isArray(v);
const fail = (message: string): never => {
	throw new Error(message);
};
const list = (v: unknown, what: string): unknown[] =>
	v === undefined
		? []
		: Array.isArray(v)
			? v
			: fail(`settings.${what} must be a list`);
const text = (v: unknown, max = 60): string | undefined =>
	typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined;
const texts = (v: unknown, what: string): string[] =>
	list(v, what).map(
		(x) =>
			text(typeof x === "number" ? String(x) : x, 40) ??
			fail(`settings.${what} must be a list of text`),
	);

const LINE_ID = /^(?:[a-z0-9-]{1,40}|nr:[A-Z]{2}(?:\/[^/]{1,80})?)$/;

/** A board or line's company code is upper case, however it was typed. */
function lineId(raw: string): string {
	const nr = /^nr:([a-z]{2})(\/.*)?$/i.exec(raw);
	const id = nr
		? `nr:${nr[1]!.toUpperCase()}${nr[2] ?? ""}`
		: raw.toLowerCase();
	return LINE_ID.test(id) ? id : fail(`Not a line: ${raw.slice(0, 60)}`);
}

function parseLine(raw: unknown): LineSetting {
	if (typeof raw === "string") return { id: lineId(raw.trim()) };
	if (!isObject(raw) || typeof raw.id !== "string")
		return fail("Each line is an id, or an object with an id");
	const colour = text(raw.colour);
	if (colour && !/^#[0-9a-f]{6}$/i.test(colour))
		fail(`A line's colour is #rrggbb, not ${colour}`);
	const name = text(raw.name);
	return {
		id: lineId(raw.id.trim()),
		...(name ? { name } : {}),
		...(colour ? { colour } : {}),
	};
}

function parseBoard(raw: unknown): BoardSetting {
	if (!isObject(raw)) return fail("Each board is an object");
	const id = text(raw.id) ?? fail("Each board needs an id");
	const station = text(raw.station) ?? "";
	const tfl = /^tfl:([0-9A-Za-z]{3,20})$/.exec(station);
	const nr = /^nr:([A-Za-z]{3})$/.exec(station);
	if (!tfl && !nr)
		fail(`Board ${id}: station is tfl:<stop id> or nr:<three-letter code>`);
	const callingAt = text(raw.callingAt)?.replace(/^nr:/, "").toUpperCase();
	if (callingAt && !/^[A-Z]{3}$/.test(callingAt))
		fail(`Board ${id}: callingAt is a three-letter code`);
	// TfL asks for the lines of a rail station (Overground, Elizabeth line).
	if (tfl && /^910G/i.test(tfl[1]!) && !list(raw.lines, "lines").length)
		fail(`Board ${id}: a 910G station needs its lines`);
	const name = text(raw.name);
	const direction = text(raw.direction);
	const walk = Number(raw.walkMinutes ?? 0);
	return {
		id,
		...(name ? { name } : {}),
		source: tfl ? "tfl" : "nr",
		station: tfl ? tfl[1]!.toUpperCase() : nr![1]!.toUpperCase(),
		platforms: texts(raw.platforms, "platforms"),
		...(tfl && direction ? { direction } : {}),
		lines: tfl ? texts(raw.lines, "lines").map((l) => l.toLowerCase()) : [],
		...(nr && callingAt ? { callingAt } : {}),
		unknownPlatform: raw.unknownPlatform === "show" ? "show" : "hide",
		walkMinutes: Number.isFinite(walk) ? Math.min(120, Math.max(0, walk)) : 0,
	};
}

/** A product's URL on the Rail Data Marketplace; a key is never sent anywhere else. */
function railUrl(raw: unknown, what: string): string | undefined {
	if (raw === undefined || raw === "") return undefined;
	let url: URL;
	try {
		url = new URL(String(raw));
	} catch {
		return fail(`settings.${what} is not a URL`);
	}
	if (url.origin !== RAIL_ORIGIN || url.username || url.password)
		fail(`settings.${what} must start with ${RAIL_ORIGIN}/`);
	return `${url.origin}${trimTrailingSlashes(url.pathname)}`;
}

/** A URL still holding a placeholder from the product's page, such as `{TOC}`, is refused. */
function noPlaceholder(url: string | undefined, what: string) {
	const left = url && /%7B([^/]*?)%7D/i.exec(url);
	if (left)
		fail(
			`settings.${what} still has the placeholder {${decodeURIComponent(left[1]!)}}; use the URL without it`,
		);
	return url;
}

const distinct = (ids: string[], what: string) => {
	const twice = ids.find((id, i) => ids.indexOf(id) !== i);
	if (twice) fail(`Two ${what} are called ${twice}`);
};

export function parseSettings(raw: Record<string, unknown>): UkTransitSettings {
	const lines = list(raw.lines, "lines").map(parseLine);
	const boards = list(raw.boards, "boards").map(parseBoard);
	if (lines.length > MAX_LINES) fail(`At most ${MAX_LINES} lines`);
	if (boards.length > MAX_BOARDS) fail(`At most ${MAX_BOARDS} boards`);
	distinct(
		lines.map((l) => l.id.toLowerCase()),
		"lines",
	);
	distinct(
		boards.map((b) => b.id),
		"boards",
	);
	// The base may be pasted with an operation's path, placeholder and all.
	const board = noPlaceholder(
		railUrl(raw.railBoardUrl, "railBoardUrl")?.replace(/\/LDBWS(\/.*)?$/i, ""),
		"railBoardUrl",
	);
	// The product lists a file per company too; every company is in the one without a code.
	const indicator = noPlaceholder(
		railUrl(raw.serviceIndicatorUrl, "serviceIndicatorUrl")?.replace(
			/\/serviceindicators-%7BTOC%7D\.xml$/i,
			"/serviceindicators.xml",
		),
		"serviceIndicatorUrl",
	);
	const incidents = noPlaceholder(
		railUrl(raw.incidentsUrl, "incidentsUrl"),
		"incidentsUrl",
	);
	// The JSON product lists one station (`/stations/{crs}`) and a company's (`/stations/tocs/{toc}`)
	// too; every station is at `/stations`.
	const stations = noPlaceholder(
		railUrl(raw.stationsUrl, "stationsUrl")?.replace(
			/\/stations\/(tocs\/)?%7B[a-z]+%7D$/i,
			"/stations",
		),
		"stationsUrl",
	);
	return {
		lines,
		allCompanies: raw.allCompanies === true,
		boards,
		...(board ? { railBoardUrl: board } : {}),
		...(indicator ? { serviceIndicatorUrl: indicator } : {}),
		...(incidents ? { incidentsUrl: incidents } : {}),
		...(stations ? { stationsUrl: stations } : {}),
	};
}
