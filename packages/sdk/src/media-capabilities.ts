/**
 * `media.library` and `media.players` capabilities, schema version 1 (design 4.6, ADR-021,
 * docs/plugins/music-assistant.md#capabilities). Provider-neutral.
 *
 * - `media.library`: the categories a provider has, as state; browsing, items, search and recent
 *   items as queries (ADR-020).
 * - `media.players`: speakers the provider controls and their state. They are not the hub's own
 *   media session. The `media.*` commands act on one when given a `player` argument; the core
 *   routes them to the provider as `command.invoke` with the provider's own ids (ADR-021).
 *
 * Ids (items, players, cursors) are the provider's own; consumers see them prefixed with the
 * provider instance (ADR-020). Artwork travels only as `MediaRef`s (ADR-019). Times are seconds;
 * `positionAt` is epoch milliseconds when the position was measured, so consumers can advance it.
 */
import type { MediaRef } from "./media-ref";
import {
	bool,
	check,
	checkNamed,
	count,
	cursor,
	exactly,
	id,
	instant,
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
import { isObj, isStr, type MapString, optBool, optLimit } from "./check";

export const MEDIA_SCHEMA_VERSION = 1;

export type MediaKind =
	| "artist"
	| "album"
	| "track"
	| "playlist"
	| "radio"
	| "podcast"
	| "episode"
	| "audiobook";
export const MEDIA_KINDS: readonly MediaKind[] = [
	"artist",
	"album",
	"track",
	"playlist",
	"radio",
	"podcast",
	"episode",
	"audiobook",
];

export interface MediaArtwork {
	small: MediaRef;
	screen: MediaRef;
	full: MediaRef;
}

export interface MediaItem {
	id: string;
	kind: MediaKind;
	name: string;
	artists?: string[];
	album?: string;
	durationSec?: number;
	artwork?: MediaArtwork;
	playable: boolean;
	favourite?: boolean;
}

export interface MediaLibraryState {
	version: typeof MEDIA_SCHEMA_VERSION;
	/** Categories the library has something in, in display order. */
	categories: MediaKind[];
	features: { searchSources: boolean };
	updatedAt: string;
}

export type PlayerState = "playing" | "paused" | "idle";
export type RepeatMode = "off" | "one" | "all";

export interface NowPlayingItem {
	title: string;
	artists?: string[];
	album?: string;
	artwork?: MediaArtwork;
	durationSec?: number;
}

export interface MediaPlayer {
	id: string;
	name: string;
	type: "speaker" | "group" | "hub";
	available: boolean;
	/** Why it is unavailable, in the provider's words. */
	unavailableReason?: string;
	state: PlayerState;
	item?: NowPlayingItem;
	positionSec?: number;
	positionAt?: number;
	/** 0 to 100. */
	volume?: number;
	muted?: boolean;
	shuffle?: boolean;
	repeat?: RepeatMode;
	/** A group's member player ids. */
	members?: string[];
	/** The group or leader it currently plays as part of (its effective player). */
	activeGroup?: string;
	/** The hub's own renderer as the provider sees it. */
	hub?: boolean;
	/** The configured room player (ADR-021, Now playing). */
	room?: boolean;
	/** Highest volume the hub may set on it, when capped. */
	maxVolume?: number;
	/**
	 * What its current source accepts, when the provider knows: skipping to the next or previous
	 * item and seeking. Absent fields are unknown, and the UI offers the control.
	 */
	controls?: PlayerControls;
	/**
	 * It is playing the provider's own queue, rather than another source such as a cast from a
	 * phone. Set only when the provider is sure; absent is taken as not.
	 */
	ownSource?: boolean;
}

export interface PlayerControls {
	next?: boolean;
	previous?: boolean;
	seek?: boolean;
}

export interface MediaPlayersState {
	version: typeof MEDIA_SCHEMA_VERSION;
	players: MediaPlayer[];
	updatedAt: string;
}

export interface QueueEntry {
	id: string;
	item: MediaItem;
	/** Its place in the whole queue, as `currentIndex` counts. */
	index?: number;
}

export interface MediaQueries {
	"media.list": {
		params: {
			kind: MediaKind;
			sort?: "name" | "added" | "played";
			favourites?: boolean;
			cursor?: string;
			limit?: number;
		};
		result: { items: MediaItem[]; next?: string; total?: number };
	};
	"media.item": {
		params: { id: string };
		result: { item: MediaItem; children: MediaItem[] };
	};
	"media.search": {
		params: {
			text: string;
			kinds?: MediaKind[];
			libraryOnly?: boolean;
			limit?: number;
		};
		result: { items: MediaItem[] };
	};
	"media.recent": {
		params: { limit?: number };
		result: { items: MediaItem[] };
	};
	/**
	 * A stream of one item for the hub player (ADR-030), from `startSec`. `ref` is a media ref
	 * (a URL for consumers); `seek` says whether the element seeks by range, or the hub asks for
	 * a new stream at the new position.
	 */
	"media.playback": {
		params: { id: string; startSec?: number };
		result: {
			ref: string;
			seek: "range" | "restart";
			durationSec?: number;
			startSec?: number;
		};
	};
	/** The playable items of an album, playlist, artist or audiobook, in order (ADR-030). */
	"media.tracks": {
		params: { id: string; cursor?: string; limit?: number };
		result: {
			items: Array<MediaItem & { chapters?: MediaChapter[] }>;
			next?: string;
		};
	};
	"media.queue": {
		params: { player: string; cursor?: string; limit?: number };
		result: {
			entries: QueueEntry[];
			currentIndex?: number;
			next?: string;
			total?: number;
		};
	};
}
export type MediaQueryName = keyof MediaQueries;
export const MEDIA_LIBRARY_QUERIES: readonly MediaQueryName[] = [
	"media.list",
	"media.item",
	"media.search",
	"media.recent",
	// The hub player's (ADR-030); a provider answers them when it can play on the hub.
	"media.playback",
	"media.tracks",
];

/** A chapter of a spoken item (ADR-030), in seconds from the item's start. */
export interface MediaChapter {
	title: string;
	startSec: number;
	endSec: number;
}

/** Kinds that are spoken word (ADR-030); anything else is music. */
export const SPOKEN_KINDS: readonly string[] = [
	"audiobook",
	"podcast",
	"episode",
];
export const MEDIA_PLAYERS_QUERIES: readonly MediaQueryName[] = ["media.queue"];

export const MEDIA_QUERY_LIMITS = {
	page: 200,
	children: 2000,
	players: 100,
	searchText: 200,
	/** Artists of one item, or members of one group. */
	names: 50,
	chapters: 1000,
} as const;

/**
 * The commands a `media.players` provider receives, with its own ids (ADR-021).
 * `media.previous` with `before: true` is for someone who asked for the item before this one: never
 * this one from its start, and `no-previous` when it is the first.
 */
export const PLAYER_COMMANDS = [
	"media.play",
	"media.pause",
	"media.stop",
	"media.seek",
	"media.volume",
	"media.next",
	"media.previous",
	"media.enqueue",
	"media.shuffle",
	"media.repeat",
	"media.queue-play",
	"media.queue-remove",
] as const;

// ---- Checks ---------------------------------------------------------------------------------

const isId = (v: unknown): v is string =>
	isStr(v) && v.length > 0 && v.length <= 500;

/** Check one item against its spec (ADR-041): the problem that refuses it, or null. */
export function checkMediaItem(i: unknown): string | null {
	return check(MEDIA_ITEM_SPEC, i);
}

/**
 * Check media library state against its spec (ADR-041): the problem that refuses it, or null.
 * Invalid optional values are not problems: the core drops them.
 */
export function checkMediaLibraryState(data: unknown): string | null {
	return check(MEDIA_LIBRARY_STATE_SPEC, data);
}

/**
 * Check media players state against its spec (ADR-041): the problem that refuses it, or null.
 * Invalid optional values are not problems: the core drops them.
 */
export function checkMediaPlayersState(data: unknown): string | null {
	return check(MEDIA_PLAYERS_STATE_SPEC, data);
}

export function checkMediaQuery(name: string, params: unknown): string | null {
	if (!isObj(params)) return "params must be an object";
	switch (name) {
		case "media.list":
			if (!MEDIA_KINDS.includes(params.kind as MediaKind))
				return "needs a kind";
			if (
				params.sort !== undefined &&
				!["name", "added", "played"].includes(params.sort as string)
			)
				return "bad sort";
			if (!optBool(params.favourites)) return "bad favourites";
			if (params.cursor !== undefined && !isId(params.cursor))
				return "bad cursor";
			return optLimit(params.limit, MEDIA_QUERY_LIMITS.page)
				? null
				: "bad limit";
		case "media.item":
			return isId(params.id) ? null : "needs id";
		case "media.search":
			if (
				!isStr(params.text) ||
				!params.text.trim() ||
				params.text.length > MEDIA_QUERY_LIMITS.searchText
			)
				return "needs text";
			if (
				params.kinds !== undefined &&
				!(
					Array.isArray(params.kinds) &&
					params.kinds.every((k) => MEDIA_KINDS.includes(k as MediaKind))
				)
			)
				return "bad kinds";
			if (!optBool(params.libraryOnly)) return "bad libraryOnly";
			return optLimit(params.limit, MEDIA_QUERY_LIMITS.page)
				? null
				: "bad limit";
		case "media.recent":
			return optLimit(params.limit, MEDIA_QUERY_LIMITS.page)
				? null
				: "bad limit";
		case "media.playback":
			if (!isId(params.id)) return "needs id";
			return params.startSec === undefined ||
				(typeof params.startSec === "number" && params.startSec >= 0)
				? null
				: "bad startSec";
		case "media.tracks":
			if (!isId(params.id)) return "needs id";
			if (params.cursor !== undefined && !isId(params.cursor))
				return "bad cursor";
			return optLimit(params.limit, MEDIA_QUERY_LIMITS.children)
				? null
				: "bad limit";
		case "media.queue":
			if (!isId(params.player)) return "needs player";
			if (params.cursor !== undefined && !isId(params.cursor))
				return "bad cursor";
			return optLimit(params.limit, MEDIA_QUERY_LIMITS.page)
				? null
				: "bad limit";
		default:
			return `unknown query ${name}`;
	}
}

/**
 * Check a provider's query result against its spec (ADR-041): the problem that refuses it, or
 * null. Invalid optional values are not problems: the core drops them.
 */
export function checkMediaResult(name: string, result: unknown): string | null {
	return checkNamed(MEDIA_RESULT_SPECS, name, result, `unknown query ${name}`);
}

// ---- Id and ref mapping (ADR-019, ADR-020) --------------------------------------------------

const mapArt = <T extends { artwork?: MediaArtwork }>(
	x: T,
	fn: MapString,
): T =>
	x.artwork
		? {
				...x,
				artwork: {
					small: fn(x.artwork.small),
					screen: fn(x.artwork.screen),
					full: fn(x.artwork.full),
				},
			}
		: x;
const mapItemId = (i: MediaItem, fn: MapString): MediaItem => ({
	...i,
	id: fn(i.id),
});

export function mapMediaIds(
	where: "state" | "params" | "result",
	query: string,
	value: unknown,
	fn: MapString,
): unknown {
	if (!isObj(value)) return value;
	if (where === "state") {
		if (!Array.isArray(value.players)) return value;
		return {
			...value,
			players: (value.players as MediaPlayer[]).map((p) => ({
				...p,
				id: fn(p.id),
				...(p.members ? { members: p.members.map(fn) } : {}),
				...(p.activeGroup ? { activeGroup: fn(p.activeGroup) } : {}),
			})),
		};
	}
	if (where === "params") {
		const p = { ...value };
		for (const k of ["id", "player", "cursor"])
			if (isStr(p[k])) p[k] = fn(p[k]);
		return p;
	}
	switch (query) {
		case "media.list":
		case "media.search":
		case "media.recent":
		case "media.tracks": {
			const r = value as { items: MediaItem[]; next?: string };
			return {
				...r,
				items: r.items.map((i) => mapItemId(i, fn)),
				...(r.next !== undefined ? { next: fn(r.next) } : {}),
			};
		}
		case "media.item": {
			const r = value as MediaQueries["media.item"]["result"];
			return {
				item: mapItemId(r.item, fn),
				children: r.children.map((i) => mapItemId(i, fn)),
			};
		}
		case "media.queue": {
			const r = value as MediaQueries["media.queue"]["result"];
			return {
				...r,
				entries: r.entries.map((e) => ({
					...e,
					id: fn(e.id),
					item: mapItemId(e.item, fn),
				})),
				...(r.next !== undefined ? { next: fn(r.next) } : {}),
			};
		}
		default:
			return value;
	}
}

export function mapMediaRefs(
	where: string,
	value: unknown,
	fn: MapString,
): unknown {
	if (!isObj(value)) return value;
	if (where === "state") {
		if (!Array.isArray(value.players)) return value;
		return {
			...value,
			players: (value.players as MediaPlayer[]).map((p) =>
				p.item ? { ...p, item: mapArt(p.item, fn) } : p,
			),
		};
	}
	if (Array.isArray(value.items))
		return {
			...value,
			items: (value.items as MediaItem[]).map((i) => mapArt(i, fn)),
		};
	if (where === "media.item") {
		const r = value as MediaQueries["media.item"]["result"];
		return {
			item: mapArt(r.item, fn),
			children: r.children.map((i) => mapArt(i, fn)),
		};
	}
	if (where === "media.playback" && isStr(value.ref))
		return { ...value, ref: fn(value.ref) };
	if (where === "media.queue") {
		const r = value as MediaQueries["media.queue"]["result"];
		return {
			...r,
			entries: r.entries.map((e) => ({ ...e, item: mapArt(e.item, fn) })),
		};
	}
	return value;
}

/** A player's effective player: the group it plays in, else itself (ADR-021). */
export function effectivePlayer(
	players: MediaPlayer[],
	player: MediaPlayer,
): MediaPlayer {
	const group = player.activeGroup
		? players.find((p) => p.id === player.activeGroup)
		: undefined;
	return group ?? player;
}

// ---- Projection (ADR-041) -------------------------------------------------------------------

export const MEDIA_ARTWORK_SPEC: Spec<MediaArtwork> = {
	small: ref(),
	screen: ref(),
	full: ref(),
};
/** A chapter: times in seconds from the start, at most `maxSec`, ending no earlier than it starts. */
export const mediaChapterSpec = (maxSec?: number): Spec<MediaChapter> => {
	const sec = () =>
		num({ min: 0, ...(maxSec === undefined ? {} : { max: maxSec }) });
	return refine<MediaChapter>(
		{ title: text(), startSec: sec(), endSec: sec() },
		(c) => (c.endSec >= c.startSec ? null : "ends before it starts"),
	);
};
export const MEDIA_CHAPTER_SPEC = mediaChapterSpec();
const kind = oneOf(MEDIA_KINDS);
const sec = () => num({ min: 0 });
const names = () => list(text(), MEDIA_QUERY_LIMITS.names);
export const MEDIA_ITEM_SPEC: Spec<MediaItem> = {
	id: id(),
	kind,
	name: text(),
	artists: opt(names()),
	album: opt(text()),
	durationSec: opt(sec()),
	artwork: opt(MEDIA_ARTWORK_SPEC),
	playable: bool,
	favourite: opt(bool),
};
const items = (max: number) => list(MEDIA_ITEM_SPEC, max);

export const MEDIA_LIBRARY_STATE_SPEC: Spec<MediaLibraryState> = {
	version: exactly(MEDIA_SCHEMA_VERSION),
	categories: list(kind, MEDIA_KINDS.length),
	features: { searchSources: bool },
	updatedAt: instant(),
};

export const MEDIA_PLAYERS_STATE_SPEC: Spec<MediaPlayersState> = {
	version: exactly(MEDIA_SCHEMA_VERSION),
	players: list(
		{
			id: id(),
			name: text(),
			type: oneOf({ speaker: true, group: true, hub: true }),
			available: bool,
			unavailableReason: opt(text()),
			state: oneOf({ playing: true, paused: true, idle: true }),
			item: opt({
				title: text(),
				artists: opt(names()),
				album: opt(text()),
				artwork: opt(MEDIA_ARTWORK_SPEC),
				durationSec: opt(sec()),
			}),
			positionSec: opt(sec()),
			positionAt: opt(num({ min: 0 })),
			volume: opt(num({ min: 0, max: 100 })),
			muted: opt(bool),
			shuffle: opt(bool),
			repeat: opt(oneOf({ off: true, one: true, all: true })),
			members: opt(list(id(), MEDIA_QUERY_LIMITS.names)),
			activeGroup: opt(id()),
			hub: opt(bool),
			room: opt(bool),
			maxVolume: opt(num({ min: 0, max: 100 })),
			controls: opt({
				next: opt(bool),
				previous: opt(bool),
				seek: opt(bool),
			}),
			ownSource: opt(bool),
		},
		MEDIA_QUERY_LIMITS.players,
	),
	updatedAt: instant(),
};

export const MEDIA_RESULT_SPECS: ResultSpecs<MediaQueries> = {
	"media.list": {
		items: items(MEDIA_QUERY_LIMITS.page),
		next: opt(cursor()),
		total: opt(count()),
	},
	"media.item": {
		item: MEDIA_ITEM_SPEC,
		children: items(MEDIA_QUERY_LIMITS.children),
	},
	"media.search": { items: items(MEDIA_QUERY_LIMITS.page) },
	"media.recent": { items: items(MEDIA_QUERY_LIMITS.page) },
	"media.playback": {
		ref: ref(),
		seek: oneOf({ range: true, restart: true }),
		durationSec: opt(sec()),
		startSec: opt(sec()),
	},
	"media.tracks": {
		items: list(
			{
				...MEDIA_ITEM_SPEC,
				chapters: opt(list(MEDIA_CHAPTER_SPEC, MEDIA_QUERY_LIMITS.chapters)),
			},
			MEDIA_QUERY_LIMITS.children,
		),
		next: opt(cursor()),
	},
	"media.queue": {
		entries: list(
			{ id: id(), item: MEDIA_ITEM_SPEC, index: opt(count()) },
			MEDIA_QUERY_LIMITS.page,
		),
		currentIndex: opt(count()),
		next: opt(cursor()),
		total: opt(count()),
	},
};
