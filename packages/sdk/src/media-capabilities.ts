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
	checkEach,
	isNum,
	isObj,
	isStr,
	type MapString,
	optBool,
	optImageRefs,
	optLimit,
} from "./check";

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
} as const;

/** The commands a `media.players` provider receives, with its own ids (ADR-021). */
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
const optStr = (v: unknown) => v === undefined || isStr(v);
const optNum = (v: unknown) => v === undefined || (isNum(v) && v >= 0);
const strings = (v: unknown) =>
	v === undefined || (Array.isArray(v) && v.length <= 50 && v.every(isStr));

export function checkMediaItem(i: unknown): string | null {
	if (!isObj(i)) return "item must be an object";
	if (!isId(i.id)) return "item needs an id";
	if (!MEDIA_KINDS.includes(i.kind as MediaKind)) return "unknown item kind";
	if (!isStr(i.name)) return "item needs a name";
	if (!strings(i.artists) || !optStr(i.album)) return "bad artists or album";
	if (!optNum(i.durationSec)) return "bad duration";
	if (!optImageRefs(i.artwork)) return "bad artwork refs";
	if (typeof i.playable !== "boolean" || !optBool(i.favourite))
		return "needs playable";
	return null;
}

function checkPlayer(p: unknown): string | null {
	if (!isObj(p)) return "player must be an object";
	if (!isId(p.id) || !isStr(p.name)) return "player needs an id and a name";
	if (!["speaker", "group", "hub"].includes(p.type as string))
		return "bad player type";
	if (typeof p.available !== "boolean") return "player needs available";
	if (!["playing", "paused", "idle"].includes(p.state as string))
		return "bad player state";
	if (p.item !== undefined) {
		const i = p.item;
		if (!isObj(i) || !isStr(i.title)) return "item needs a title";
		if (!strings(i.artists) || !optStr(i.album) || !optImageRefs(i.artwork))
			return "bad now playing item";
		if (!optNum(i.durationSec)) return "bad duration";
	}
	if (!optNum(p.positionSec) || !optNum(p.positionAt)) return "bad position";
	if (
		p.volume !== undefined &&
		!(isNum(p.volume) && p.volume >= 0 && p.volume <= 100)
	)
		return "volume must be 0 to 100";
	if (
		!optBool(p.muted) ||
		!optBool(p.shuffle) ||
		!optBool(p.hub) ||
		!optBool(p.room) ||
		!optBool(p.ownSource)
	)
		return "bad flags";
	if (
		p.repeat !== undefined &&
		!["off", "one", "all"].includes(p.repeat as string)
	)
		return "bad repeat";
	if (
		!strings(p.members) ||
		!optStr(p.activeGroup) ||
		!optStr(p.unavailableReason)
	)
		return "bad group fields";
	if (!optNum(p.maxVolume)) return "bad maxVolume";
	if (p.controls !== undefined) {
		const c = p.controls;
		if (
			!isObj(c) ||
			!optBool(c.next) ||
			!optBool(c.previous) ||
			!optBool(c.seek)
		)
			return "bad controls";
	}
	return null;
}

export function checkMediaLibraryState(data: unknown): string | null {
	if (!isObj(data)) return "data must be an object";
	if (data.version !== MEDIA_SCHEMA_VERSION) return "unsupported version";
	if (
		!Array.isArray(data.categories) ||
		!data.categories.every((c) => MEDIA_KINDS.includes(c as MediaKind))
	)
		return "bad categories";
	if (!isObj(data.features) || typeof data.features.searchSources !== "boolean")
		return "bad features";
	return isStr(data.updatedAt) ? null : "needs updatedAt";
}

export function checkMediaPlayersState(data: unknown): string | null {
	if (!isObj(data)) return "data must be an object";
	if (data.version !== MEDIA_SCHEMA_VERSION) return "unsupported version";
	if (
		!Array.isArray(data.players) ||
		data.players.length > MEDIA_QUERY_LIMITS.players
	)
		return `at most ${MEDIA_QUERY_LIMITS.players} players`;
	for (const p of data.players) {
		const problem = checkPlayer(p);
		if (problem) return problem;
	}
	return isStr(data.updatedAt) ? null : "needs updatedAt";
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

const checkItems = (v: unknown, max: number) =>
	checkEach(v, max, checkMediaItem);

export function checkMediaResult(name: string, result: unknown): string | null {
	if (!isObj(result)) return "result must be an object";
	switch (name) {
		case "media.list":
			if (result.next !== undefined && !isId(result.next)) return "bad next";
			return checkItems(result.items, MEDIA_QUERY_LIMITS.page);
		case "media.item":
			return (
				checkMediaItem(result.item) ??
				checkItems(result.children, MEDIA_QUERY_LIMITS.children)
			);
		case "media.search":
		case "media.recent":
			return checkItems(result.items, MEDIA_QUERY_LIMITS.page);
		case "media.playback":
			if (!isStr(result.ref) || !result.ref) return "needs ref";
			if (result.seek !== "range" && result.seek !== "restart")
				return "bad seek";
			return optNum(result.durationSec) && optNum(result.startSec)
				? null
				: "bad times";
		case "media.tracks": {
			if (result.next !== undefined && !isId(result.next)) return "bad next";
			const problem = checkItems(result.items, MEDIA_QUERY_LIMITS.children);
			if (problem) return problem;
			for (const i of result.items as Array<{ chapters?: unknown }>)
				if (
					i.chapters !== undefined &&
					!(
						Array.isArray(i.chapters) &&
						i.chapters.length <= 1000 &&
						i.chapters.every(
							(c) =>
								isObj(c) &&
								isStr(c.title) &&
								typeof c.startSec === "number" &&
								typeof c.endSec === "number",
						)
					)
				)
					return "bad chapters";
			return null;
		}
		case "media.queue": {
			if (
				!Array.isArray(result.entries) ||
				result.entries.length > MEDIA_QUERY_LIMITS.page
			)
				return "bad entries";
			for (const e of result.entries) {
				if (!isObj(e) || !isId(e.id)) return "entry needs an id";
				if (!optNum(e.index)) return "bad index";
				const p = checkMediaItem(e.item);
				if (p) return p;
			}
			if (result.next !== undefined && !isId(result.next)) return "bad next";
			return optNum(result.currentIndex) ? null : "bad currentIndex";
		}
		default:
			return `unknown query ${name}`;
	}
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
