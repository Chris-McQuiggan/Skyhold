/**
 * `spoken.library` capability, schema version 1 (docs/architecture/capabilities.md,
 * docs/plugins/audiobookshelf.md#capabilities, ADR-030). Provider-neutral.
 *
 * Audiobooks and podcasts, kept apart from music-shaped `media.library` because their items carry
 * listening progress, chapters, narrators and series.
 *
 * - State: whose library it is, the categories it has, and whether search is available.
 * - Queries (ADR-020): home shelves, lists, one item, search; and for the hub player
 *   `spoken.play` (a listening session: the item's tracks in book time, chapters and where to
 *   start) and `spoken.progress` (the hub player's position, pause and stop, for the provider to
 *   sync).
 *
 * Ids (items, series, podcasts, cursors) are the provider's own; consumers see them prefixed with
 * the provider instance (ADR-020). Covers and audio travel only as `MediaRef`s (ADR-019). Times
 * are ISO 8601 instants; durations and positions are seconds from the start of the item.
 */
import type { MediaArtwork, MediaChapter } from "./media-capabilities";
import { isMediaRef, type MediaRef } from "./media-ref";
import {
	checkEach,
	isObj,
	isStr,
	type MapString,
	type Obj,
	optImageRefs,
	optLimit,
} from "./check";

export const SPOKEN_SCHEMA_VERSION = 1;

/** What can be browsed: the Listen widget's tabs. */
export type SpokenCategory = "audiobook" | "author" | "series" | "podcast";
export const SPOKEN_CATEGORIES: readonly SpokenCategory[] = [
	"audiobook",
	"author",
	"series",
	"podcast",
];
export type SpokenKind = SpokenCategory | "episode";
export const SPOKEN_ITEM_KINDS: readonly SpokenKind[] = [
	...SPOKEN_CATEGORIES,
	"episode",
];

/** One person's listening progress with a book or episode. */
export interface SpokenProgress {
	positionSec: number;
	finished: boolean;
	/** When they last listened, anywhere. */
	lastListenedAt?: string;
}

export interface SpokenSeriesRef {
	id: string;
	name: string;
	/** The book's place in the series as the provider gives it ("1", "2.5"). */
	sequence?: string;
}

export interface SpokenItem {
	id: string;
	kind: SpokenKind;
	title: string;
	authors?: string[];
	narrators?: string[];
	series?: SpokenSeriesRef[];
	/** An episode's show. */
	podcast?: { id: string; title: string };
	durationSec?: number;
	cover?: MediaArtwork;
	/** An episode's publication time. */
	publishedAt?: string;
	addedAt?: string;
	progress?: SpokenProgress;
	/** Books by an author or in a series; downloaded episodes of a podcast. */
	count?: number;
	/** A book or episode that can be played (has audio). */
	playable: boolean;
}

/** One item in full, from `spoken.item`. */
export interface SpokenDetail extends SpokenItem {
	chapters?: MediaChapter[];
	/** Plain-text paragraphs; never HTML. */
	description?: string[];
}

export type SpokenShelfKind =
	"continue" | "next-in-series" | "newest-episodes" | "recently-added";
export const SPOKEN_SHELF_KINDS: readonly SpokenShelfKind[] = [
	"continue",
	"next-in-series",
	"newest-episodes",
	"recently-added",
];

export interface SpokenShelf {
	kind: SpokenShelfKind;
	items: SpokenItem[];
}

/** One audio file of a listening session, placed in book time. */
export interface SpokenTrack {
	ref: MediaRef;
	startSec: number;
	durationSec: number;
}

export interface SpokenLibraryState {
	version: typeof SPOKEN_SCHEMA_VERSION;
	/** Whose library it is, for the widget's heading ("Sam"). */
	owner: string;
	/** Categories the library has something in, in display order. */
	categories: SpokenCategory[];
	features: { search: boolean };
	updatedAt: string;
}

export type SpokenProgressState = "playing" | "paused" | "stopped" | "ended";

export interface SpokenQueries {
	"spoken.home": {
		params: { limit?: number };
		result: { shelves: SpokenShelf[] };
	};
	"spoken.list": {
		params: {
			kind: SpokenCategory;
			sort?: "title" | "author" | "added" | "listened";
			/** Only finished (true) or only unfinished (false) books and episodes. */
			finished?: boolean;
			cursor?: string;
			limit?: number;
		};
		result: { items: SpokenItem[]; next?: string; total?: number };
	};
	/**
	 * A book with its chapters; an author's or series' books in order; a podcast's downloaded
	 * episodes, newest first; or one episode. `owner` is whose library it is.
	 */
	"spoken.item": {
		params: { id: string };
		result: { item: SpokenDetail; children: SpokenItem[]; owner?: string };
	};
	"spoken.search": {
		params: { text: string; limit?: number };
		result: { items: SpokenItem[] };
	};
	/**
	 * Opens a listening session for a book or episode (the hub player's). `startSec` is where the
	 * hub wants to start; without it the provider starts from its own position. The result's
	 * `startSec` is where playback starts; `serverPositionSec` is the provider's position when it
	 * differs (another device's place). `rate` is a default speed for this person.
	 */
	"spoken.play": {
		params: { id: string; startSec?: number };
		result: {
			tracks: SpokenTrack[];
			chapters?: MediaChapter[];
			durationSec: number;
			startSec: number;
			serverPositionSec?: number;
			rate?: number;
		};
	};
	/**
	 * Before a paused item plays on: where from. The hub's place (`positionSec`), unless the item
	 * was listened to elsewhere since the provider last took the hub's position (`syncedSec`), and
	 * after the hub last moved (`heardAt`, ms): then that place, even when it is further back.
	 */
	"spoken.resume": {
		params: {
			id: string;
			positionSec: number;
			syncedSec?: number;
			heardAt?: number;
		};
		result: { positionSec: number; syncedSec?: number };
	};
	/**
	 * Where an item has been listened to, newest first, to put a wrong place right: sessions on any
	 * device, and places that moved from this hub. `partial`: the provider could not be reached, so
	 * only what the plugin itself knows.
	 */
	"spoken.history": {
		params: { id: string };
		result: { entries: SpokenHistoryEntry[]; partial?: boolean };
	};
	/** The hub player's position, pause and stop for the item it plays, for the provider to sync. */
	"spoken.progress": {
		params: {
			id: string;
			state: SpokenProgressState;
			positionSec: number;
			durationSec?: number;
		};
		/** `syncedSec`: the position the provider now holds, once it has taken one. */
		result: { syncedSec?: number };
	};
}
/**
 * Why a place moved: jumped on the hub; moved to where it was listened to elsewhere; a place
 * elsewhere replaced by the hub's; put back from the history; cleared (marked not started).
 */
export type SpokenChangeReason =
	"jump" | "elsewhere" | "replaced" | "restored" | "cleared";

export interface SpokenHistoryEntry {
	/** ISO 8601. */
	at: string;
	/** From and to: a session's start and end, or the place before a change and after it. */
	fromSec: number;
	toSec: number;
	/** A session's device, as it names itself, or true for this hub. */
	device?: string;
	here?: boolean;
	listenedSec?: number;
	/** Set for a change, absent for a session. */
	reason?: SpokenChangeReason;
}
export type SpokenQueryName = keyof SpokenQueries;
export const SPOKEN_LIBRARY_QUERIES: readonly SpokenQueryName[] = [
	"spoken.home",
	"spoken.list",
	"spoken.item",
	"spoken.search",
	"spoken.play",
	"spoken.resume",
	"spoken.history",
	"spoken.progress",
];

export const SPOKEN_LIMITS = {
	page: 200,
	shelves: 8,
	children: 2000,
	chapters: 1000,
	history: 60,
	tracks: 1000,
	searchText: 200,
	descriptionChars: 20_000,
	/** Longest item: a week of audio. */
	maxSec: 7 * 86_400,
} as const;

// ---- Checks ---------------------------------------------------------------------------------

const isId = (v: unknown): v is string =>
	isStr(v) && v.length > 0 && v.length <= 500;
const isSec = (v: unknown): v is number =>
	typeof v === "number" &&
	Number.isFinite(v) &&
	v >= 0 &&
	v <= SPOKEN_LIMITS.maxSec;
const optSec = (v: unknown) => v === undefined || isSec(v);
const optStr = (v: unknown, max = 1000) =>
	v === undefined || (isStr(v) && v.length <= max);
const optTime = (v: unknown) =>
	v === undefined || (isStr(v) && !Number.isNaN(Date.parse(v)));
const strings = (v: unknown) =>
	v === undefined ||
	(Array.isArray(v) &&
		v.length <= 50 &&
		v.every((s) => isStr(s) && s.length <= 500));

function checkChapters(v: unknown): string | null {
	if (v === undefined) return null;
	if (!Array.isArray(v) || v.length > SPOKEN_LIMITS.chapters)
		return `at most ${SPOKEN_LIMITS.chapters} chapters`;
	for (const c of v)
		if (
			!isObj(c) ||
			!isStr(c.title) ||
			!isSec(c.startSec) ||
			!isSec(c.endSec) ||
			c.endSec < c.startSec
		)
			return "bad chapter";
	return null;
}

export function checkSpokenItem(i: unknown): string | null {
	if (!isObj(i)) return "item must be an object";
	if (!isId(i.id)) return "item needs an id";
	if (!SPOKEN_ITEM_KINDS.includes(i.kind as SpokenKind))
		return "unknown item kind";
	if (!isStr(i.title) || i.title.length > 1000) return "item needs a title";
	if (!strings(i.authors) || !strings(i.narrators))
		return "bad authors or narrators";
	if (i.series !== undefined) {
		if (!Array.isArray(i.series) || i.series.length > 20) return "bad series";
		for (const s of i.series)
			if (!isObj(s) || !isId(s.id) || !isStr(s.name) || !optStr(s.sequence, 50))
				return "bad series";
	}
	if (
		i.podcast !== undefined &&
		!(isObj(i.podcast) && isId(i.podcast.id) && isStr(i.podcast.title))
	)
		return "bad podcast";
	if (!optSec(i.durationSec)) return "bad duration";
	if (!optImageRefs(i.cover)) return "bad cover refs";
	if (!optTime(i.publishedAt) || !optTime(i.addedAt)) return "bad times";
	if (i.progress !== undefined) {
		const p = i.progress;
		if (
			!isObj(p) ||
			!isSec(p.positionSec) ||
			typeof p.finished !== "boolean" ||
			!optTime(p.lastListenedAt)
		)
			return "bad progress";
	}
	if (
		i.count !== undefined &&
		!(Number.isInteger(i.count) && (i.count as number) >= 0)
	)
		return "bad count";
	if (typeof i.playable !== "boolean") return "needs playable";
	return null;
}

function checkDetail(i: unknown): string | null {
	const problem = checkSpokenItem(i);
	if (problem) return problem;
	const d = i as Obj;
	const chapters = checkChapters(d.chapters);
	if (chapters) return chapters;
	if (d.description !== undefined) {
		if (
			!Array.isArray(d.description) ||
			!d.description.every(isStr) ||
			d.description.join("").length > SPOKEN_LIMITS.descriptionChars
		)
			return "bad description";
	}
	return null;
}

const checkItems = (v: unknown, max: number) =>
	checkEach(v, max, checkSpokenItem);

export function checkSpokenLibraryState(data: unknown): string | null {
	if (!isObj(data)) return "data must be an object";
	if (data.version !== SPOKEN_SCHEMA_VERSION) return "unsupported version";
	if (!isStr(data.owner) || data.owner.length > 200) return "needs an owner";
	if (
		!Array.isArray(data.categories) ||
		!data.categories.every((c) =>
			SPOKEN_CATEGORIES.includes(c as SpokenCategory),
		)
	)
		return "bad categories";
	if (!isObj(data.features) || typeof data.features.search !== "boolean")
		return "bad features";
	return isStr(data.updatedAt) ? null : "needs updatedAt";
}

export function checkSpokenQuery(name: string, params: unknown): string | null {
	if (!isObj(params)) return "params must be an object";
	switch (name) {
		case "spoken.home":
			return optLimit(params.limit, 50) ? null : "bad limit";
		case "spoken.list":
			if (!SPOKEN_CATEGORIES.includes(params.kind as SpokenCategory))
				return "needs a kind";
			if (
				params.sort !== undefined &&
				!["title", "author", "added", "listened"].includes(
					params.sort as string,
				)
			)
				return "bad sort";
			if (params.finished !== undefined && typeof params.finished !== "boolean")
				return "bad finished";
			if (params.cursor !== undefined && !isId(params.cursor))
				return "bad cursor";
			return optLimit(params.limit, SPOKEN_LIMITS.page) ? null : "bad limit";
		case "spoken.item":
			return isId(params.id) ? null : "needs id";
		case "spoken.search":
			if (
				!isStr(params.text) ||
				!params.text.trim() ||
				params.text.length > SPOKEN_LIMITS.searchText
			)
				return "needs text";
			return optLimit(params.limit, SPOKEN_LIMITS.page) ? null : "bad limit";
		case "spoken.play":
			if (!isId(params.id)) return "needs id";
			return optSec(params.startSec) ? null : "bad startSec";
		case "spoken.history":
			return isId(params.id) ? null : "needs id";
		case "spoken.resume":
			if (!isId(params.id)) return "needs id";
			return isSec(params.positionSec) &&
				optSec(params.syncedSec) &&
				(params.heardAt === undefined || Number.isFinite(params.heardAt))
				? null
				: "bad position";
		case "spoken.progress":
			if (!isId(params.id)) return "needs id";
			if (
				!["playing", "paused", "stopped", "ended"].includes(
					params.state as string,
				)
			)
				return "bad state";
			return isSec(params.positionSec) && optSec(params.durationSec)
				? null
				: "bad position";
		default:
			return `unknown query ${name}`;
	}
}

export function checkSpokenResult(
	name: string,
	result: unknown,
): string | null {
	if (!isObj(result)) return "result must be an object";
	switch (name) {
		case "spoken.home": {
			if (
				!Array.isArray(result.shelves) ||
				result.shelves.length > SPOKEN_LIMITS.shelves
			)
				return "bad shelves";
			for (const s of result.shelves) {
				if (
					!isObj(s) ||
					!SPOKEN_SHELF_KINDS.includes(s.kind as SpokenShelfKind)
				)
					return "bad shelf";
				const p = checkItems(s.items, SPOKEN_LIMITS.page);
				if (p) return p;
			}
			return null;
		}
		case "spoken.list":
			if (result.next !== undefined && !isId(result.next)) return "bad next";
			if (
				result.total !== undefined &&
				!(Number.isInteger(result.total) && (result.total as number) >= 0)
			)
				return "bad total";
			return checkItems(result.items, SPOKEN_LIMITS.page);
		case "spoken.item":
			if (!optStr(result.owner, 200)) return "bad owner";
			return (
				checkDetail(result.item) ??
				checkItems(result.children, SPOKEN_LIMITS.children)
			);
		case "spoken.search":
			return checkItems(result.items, SPOKEN_LIMITS.page);
		case "spoken.play": {
			if (
				!Array.isArray(result.tracks) ||
				result.tracks.length === 0 ||
				result.tracks.length > SPOKEN_LIMITS.tracks
			)
				return "needs tracks";
			for (const t of result.tracks)
				if (
					!isObj(t) ||
					!isMediaRef(t.ref) ||
					!isSec(t.startSec) ||
					!isSec(t.durationSec)
				)
					return "bad track";
			const chapters = checkChapters(result.chapters);
			if (chapters) return chapters;
			if (!isSec(result.durationSec) || !isSec(result.startSec))
				return "bad times";
			if (!optSec(result.serverPositionSec)) return "bad serverPositionSec";
			if (
				result.rate !== undefined &&
				!(
					typeof result.rate === "number" &&
					result.rate >= 0.75 &&
					result.rate <= 2
				)
			)
				return "bad rate";
			return null;
		}
		case "spoken.history":
			if (
				!Array.isArray(result.entries) ||
				result.entries.length > SPOKEN_LIMITS.history
			)
				return "bad entries";
			for (const e of result.entries)
				if (
					!isObj(e) ||
					!isStr(e.at) ||
					!optTime(e.at) ||
					!isSec(e.fromSec) ||
					!isSec(e.toSec) ||
					!optStr(e.device, 100) ||
					!optSec(e.listenedSec) ||
					(e.here !== undefined && typeof e.here !== "boolean") ||
					(e.reason !== undefined &&
						!["jump", "elsewhere", "replaced", "restored", "cleared"].includes(
							e.reason as string,
						))
				)
					return "bad entry";
			return null;
		case "spoken.resume":
			if (!isSec(result.positionSec)) return "bad position";
			return optSec(result.syncedSec) ? null : "bad syncedSec";
		case "spoken.progress":
			return optSec(result.syncedSec) ? null : "bad syncedSec";
		default:
			return `unknown query ${name}`;
	}
}

// ---- Id and ref mapping (ADR-019, ADR-020) --------------------------------------------------

function itemIds(i: SpokenItem, fn: MapString): SpokenItem {
	return {
		...i,
		id: fn(i.id),
		...(i.series
			? { series: i.series.map((s) => ({ ...s, id: fn(s.id) })) }
			: {}),
		...(i.podcast ? { podcast: { ...i.podcast, id: fn(i.podcast.id) } } : {}),
	};
}

function itemRefs<T extends SpokenItem>(i: T, fn: MapString): T {
	return i.cover
		? {
				...i,
				cover: {
					small: fn(i.cover.small),
					screen: fn(i.cover.screen),
					full: fn(i.cover.full),
				},
			}
		: i;
}

/** Map every item in a result, whatever the query (`items`, `shelves`, `item` and `children`). */
function mapResult(value: Obj, map: (i: SpokenItem) => SpokenItem): Obj {
	const out: Obj = { ...value };
	if (Array.isArray(value.items))
		out.items = (value.items as SpokenItem[]).map(map);
	if (Array.isArray(value.shelves))
		out.shelves = (value.shelves as SpokenShelf[]).map((s) => ({
			...s,
			items: s.items.map(map),
		}));
	if (isObj(value.item)) out.item = map(value.item as unknown as SpokenItem);
	if (Array.isArray(value.children))
		out.children = (value.children as SpokenItem[]).map(map);
	return out;
}

export function mapSpokenIds(
	where: "state" | "params" | "result",
	_query: string,
	value: unknown,
	fn: MapString,
): unknown {
	if (!isObj(value) || where === "state") return value;
	if (where === "params") {
		const p = { ...value };
		for (const k of ["id", "cursor"]) if (isStr(p[k])) p[k] = fn(p[k]);
		return p;
	}
	const out = mapResult(value, (i) => itemIds(i, fn));
	if (isStr(value.next)) out.next = fn(value.next);
	return out;
}

export function mapSpokenRefs(
	where: string,
	value: unknown,
	fn: MapString,
): unknown {
	if (!isObj(value) || where === "state") return value;
	if (where === "spoken.play" && Array.isArray(value.tracks))
		return {
			...value,
			tracks: (value.tracks as SpokenTrack[]).map((t) => ({
				...t,
				ref: fn(t.ref),
			})),
		};
	return mapResult(value, (i) => itemRefs(i, fn));
}
