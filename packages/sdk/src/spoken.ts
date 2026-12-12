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
import {
	MEDIA_ARTWORK_SPEC,
	mediaChapterSpec,
	type MediaArtwork,
	type MediaChapter,
} from "./media-capabilities";
import {
	bool,
	check,
	checkNamed,
	count,
	cursor,
	exactly,
	id,
	instant,
	lines,
	list,
	num,
	oneOf,
	opt,
	ref,
	refine,
	text,
	type ResultSpecs,
	type Spec,
} from "./project";
import type { MediaRef } from "./media-ref";
import { isObj, isStr, type MapString, type Obj, optLimit } from "./check";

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
	/** Paragraphs of a description. */
	paragraphs: 1000,
	/** Authors or narrators of one item. */
	names: 50,
	/** Series one item belongs to. */
	series: 20,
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

/** Check one item against its spec (ADR-041): the problem that refuses it, or null. */
export function checkSpokenItem(i: unknown): string | null {
	return check(SPOKEN_ITEM_SPEC, i);
}

/**
 * Check spoken library state against its spec (ADR-041): the problem that refuses it, or null.
 * Invalid optional values are not problems: the core drops them.
 */
export function checkSpokenLibraryState(data: unknown): string | null {
	return check(SPOKEN_LIBRARY_STATE_SPEC, data);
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

/**
 * Check a provider's query result against its spec (ADR-041): the problem that refuses it, or
 * null. Invalid optional values are not problems: the core drops them.
 */
export function checkSpokenResult(
	name: string,
	result: unknown,
): string | null {
	return checkNamed(SPOKEN_RESULT_SPECS, name, result, `unknown query ${name}`);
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

// ---- Projection (ADR-041) -------------------------------------------------------------------

const category = oneOf({
	audiobook: true,
	author: true,
	series: true,
	podcast: true,
});
const sec = () => num({ min: 0, max: SPOKEN_LIMITS.maxSec });
const names = () => list(text(500), SPOKEN_LIMITS.names);
const chapters = () =>
	list(mediaChapterSpec(SPOKEN_LIMITS.maxSec), SPOKEN_LIMITS.chapters);

export const SPOKEN_ITEM_SPEC: Spec<SpokenItem> = {
	id: id(),
	kind: oneOf({
		audiobook: true,
		author: true,
		series: true,
		podcast: true,
		episode: true,
	}),
	title: text(),
	authors: opt(names()),
	narrators: opt(names()),
	series: opt(
		list(
			{ id: id(), name: text(), sequence: opt(text(50)) },
			SPOKEN_LIMITS.series,
		),
	),
	podcast: opt({ id: id(), title: text() }),
	durationSec: opt(sec()),
	cover: opt(MEDIA_ARTWORK_SPEC),
	publishedAt: opt(instant()),
	addedAt: opt(instant()),
	progress: opt({
		positionSec: sec(),
		finished: bool,
		lastListenedAt: opt(instant()),
	}),
	count: opt(count()),
	playable: bool,
};
const items = (max: number) => list(SPOKEN_ITEM_SPEC, max);

export const SPOKEN_LIBRARY_STATE_SPEC: Spec<SpokenLibraryState> = {
	version: exactly(SPOKEN_SCHEMA_VERSION),
	owner: text(200),
	categories: list(category, 4),
	features: { search: bool },
	updatedAt: instant(),
};

export const SPOKEN_RESULT_SPECS: ResultSpecs<SpokenQueries> = {
	"spoken.home": {
		shelves: list(
			{ kind: oneOf(SPOKEN_SHELF_KINDS), items: items(SPOKEN_LIMITS.page) },
			SPOKEN_LIMITS.shelves,
		),
	},
	"spoken.list": {
		items: items(SPOKEN_LIMITS.page),
		next: opt(cursor()),
		total: opt(count()),
	},
	"spoken.item": {
		item: {
			...SPOKEN_ITEM_SPEC,
			chapters: opt(chapters()),
			description: opt(
				refine<string[]>(
					list(lines(SPOKEN_LIMITS.descriptionChars), SPOKEN_LIMITS.paragraphs),
					(d) =>
						d.join("").length <= SPOKEN_LIMITS.descriptionChars
							? null
							: "description is too long",
				),
			),
		},
		children: items(SPOKEN_LIMITS.children),
		owner: opt(text(200)),
	},
	"spoken.search": { items: items(SPOKEN_LIMITS.page) },
	"spoken.play": refine<SpokenQueries["spoken.play"]["result"]>(
		{
			tracks: list(
				{ ref: ref(), startSec: sec(), durationSec: sec() },
				SPOKEN_LIMITS.tracks,
			),
			chapters: opt(chapters()),
			durationSec: sec(),
			startSec: sec(),
			serverPositionSec: opt(sec()),
			rate: opt(num({ min: 0.75, max: 2 })),
		},
		(p) => (p.tracks.length > 0 ? null : "needs tracks"),
	),
	"spoken.resume": { positionSec: sec(), syncedSec: opt(sec()) },
	"spoken.history": {
		entries: list(
			{
				at: instant(),
				fromSec: sec(),
				toSec: sec(),
				device: opt(text(100)),
				here: opt(bool),
				listenedSec: opt(sec()),
				reason: opt(
					oneOf({
						jump: true,
						elsewhere: true,
						replaced: true,
						restored: true,
						cleared: true,
					}),
				),
			},
			SPOKEN_LIMITS.history,
		),
		partial: opt(bool),
	},
	"spoken.progress": { syncedSec: opt(sec()) },
};
