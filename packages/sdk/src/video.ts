/**
 * `video.library` and `tv.live` capabilities, schema version 1 (design 4.6,
 * docs/architecture/capabilities.md, docs/plugins/jellyfin.md#capabilities). Provider-neutral.
 *
 * - `video.library`: a provider's libraries (films, series, recordings) as state; home lists,
 *   browsing, items, search and playable streams as queries (ADR-020).
 * - `tv.live`: channels with the programme now and next as state; the guide, one programme,
 *   recordings and live streams as queries.
 *
 * Ids (items, libraries, channels, programmes, timers, cursors) are the provider's own; consumers
 * see them prefixed with the provider instance (ADR-020). Images, streams and text tracks travel
 * only as `MediaRef`s (ADR-019). Times are ISO 8601 instants; durations are seconds.
 * Playback is the hub's own media session (`media.video`), never a provider player: the core
 * reports progress back to the item's provider as `media.progress` (ADR-030).
 */
import { MEDIA_ARTWORK_SPEC, type MediaArtwork } from "./media-capabilities";
import {
	bool,
	check,
	checkNamed,
	count,
	cursor,
	exactly,
	id,
	instant,
	language,
	list,
	num,
	refine,
	lines,
	oneOf,
	opt,
	ref,
	text,
	verbatim,
	type ResultSpecs,
	type Spec,
} from "./project";
import {
	isNum,
	isObj,
	isStr,
	type MapString,
	type Obj,
	optBool,
	optLimit,
} from "./check";

export const VIDEO_SCHEMA_VERSION = 1;

/** Image sizes, as for music artwork: about 240, 720 and 1440 pixels wide. */
export type VideoImage = MediaArtwork;

export type VideoKind = "film" | "series" | "season" | "episode" | "recording";
export const VIDEO_KINDS: readonly VideoKind[] = [
	"film",
	"series",
	"season",
	"episode",
	"recording",
];

export interface VideoItem {
	id: string;
	kind: VideoKind;
	name: string;
	/** Episodes, seasons and recordings of a series. */
	seriesId?: string;
	seriesName?: string;
	seasonId?: string;
	seasonNumber?: number;
	episodeNumber?: number;
	year?: number;
	runtimeSec?: number;
	/** The provider's parental rating, for information only: the hub never filters on it. */
	rating?: string;
	overview?: string;
	genres?: string[];
	poster?: VideoImage;
	wide?: VideoImage;
	/** Where playback would resume, when there is a resume point. */
	resumeSec?: number;
	played?: boolean;
	/** Unwatched episodes in a series or season. */
	unplayedCount?: number;
	playable: boolean;
	/** A recording's broadcast time. */
	airedAt?: string;
}

export type VideoLibraryKind = "films" | "series" | "recordings";

export interface VideoLibrary {
	id: string;
	name: string;
	kind: VideoLibraryKind;
	count?: number;
}

export interface VideoLibraryState {
	version: typeof VIDEO_SCHEMA_VERSION;
	libraries: VideoLibrary[];
	/** How the provider instance should be shown: `kids` is the children's presentation. */
	presentation: "standard" | "kids";
	features: {
		/** Text search is offered (off by default in the kids presentation). */
		search: boolean;
		/** The provider can record from the guide (a plugin command, never kids). */
		record: boolean;
	};
	/**
	 * Whether the provider's user may watch now. Outside an access schedule it is false, with the
	 * next allowed time when known, and the widget shows "Not now" rather than an error.
	 */
	access: { allowed: boolean; nextAllowedAt?: string };
	updatedAt: string;
}

/** A text track (ADR-019), or a track the provider can only draw into the video. */
export interface VideoTextTrack {
	/** The provider's index for the track, used to ask for a burned-in stream. */
	index: number;
	kind: "subtitles" | "captions" | "descriptions" | "chapters";
	label: string;
	/** BCP 47 language tag, when known. */
	language?: string;
	default?: boolean;
	/** A WebVTT media ref for `<track>`. Absent: only as a burned-in stream (`subtitle`). */
	ref?: string;
}

export interface VideoAudioTrack {
	index: number;
	label: string;
	language?: string;
	default?: boolean;
}

/** A stream to play on the hub, from `video.playback` or `tv.playback`. */
export interface VideoStream {
	ref: string;
	/** `range`: the element seeks itself; `restart`: ask again at the new position; `none`: live. */
	seek: "range" | "restart" | "none";
	durationSec?: number;
	/** Where the stream starts in the item, for a restart stream. */
	startSec?: number;
	live?: boolean;
	audioTracks: VideoAudioTrack[];
	/** The audio track this stream carries. */
	audioTrack?: number;
	textTracks: VideoTextTrack[];
	/** The text track drawn into this stream, if any. */
	subtitle?: number;
}

// ---- tv.live ---------------------------------------------------------------------------------

export interface ProgrammeFlags {
	film?: boolean;
	series?: boolean;
	news?: boolean;
	kids?: boolean;
	live?: boolean;
	repeat?: boolean;
}

export interface Programme {
	id: string;
	channelId: string;
	title: string;
	episodeTitle?: string;
	start: string;
	end: string;
	overview?: string;
	rating?: string;
	image?: VideoImage;
	flags?: ProgrammeFlags;
	/** A recording of this programme is scheduled or under way: the timer's id. */
	timer?: string;
	/** Its series is set to record: the series timer's id. */
	seriesTimer?: string;
}

export interface Channel {
	id: string;
	number?: string;
	name: string;
	logo?: VideoImage;
	favourite?: boolean;
	now?: Programme;
	next?: Programme;
}

export interface TvLiveState {
	version: typeof VIDEO_SCHEMA_VERSION;
	/** Live TV is available to the provider's user and some channel is shown. */
	available: boolean;
	channels: Channel[];
	features: { record: boolean };
	updatedAt: string;
}

export interface RecordingTimer {
	id: string;
	channelId: string;
	programmeId?: string;
	title: string;
	start: string;
	end: string;
	state: "scheduled" | "recording";
	image?: VideoImage;
}

export interface SeriesRecording {
	id: string;
	title: string;
	channelId?: string;
	image?: VideoImage;
}

// ---- Queries ---------------------------------------------------------------------------------

export interface VideoQueries {
	"video.home": {
		params: { limit?: number };
		result: {
			continueWatching: VideoItem[];
			nextUp: VideoItem[];
			recentlyAdded: VideoItem[];
			recentlyRecorded: VideoItem[];
		};
	};
	"video.list": {
		params: {
			library: string;
			sort?: "name" | "added" | "released";
			genre?: string;
			cursor?: string;
			limit?: number;
		};
		result: {
			items: VideoItem[];
			next?: string;
			total?: number;
			genres?: string[];
		};
	};
	/** A series gives its seasons, a season its episodes; `episodes` asks a series for all of them. */
	"video.item": {
		params: { id: string; episodes?: boolean };
		result: { item: VideoItem; children: VideoItem[]; nextUp?: string };
	};
	"video.search": {
		params: { text: string; limit?: number };
		result: { items: VideoItem[] };
	};
	"video.playback": {
		params: {
			id: string;
			startSec?: number;
			audioTrack?: number;
			subtitle?: number;
		};
		result: VideoStream;
	};
	"tv.guide": {
		params: {
			from: string;
			to: string;
			cursor?: string;
			limit?: number;
		};
		result: {
			rows: Array<{ channelId: string; programmes: Programme[] }>;
			next?: string;
			/** Set when the provider answered from its cache: when the cache was fetched. */
			cachedAt?: string;
		};
	};
	"tv.programme": {
		params: { id: string };
		result: { programme: Programme };
	};
	"tv.recordings": {
		params: Record<string, never>;
		result: { timers: RecordingTimer[]; series: SeriesRecording[] };
	};
	"tv.playback": {
		params: { channel: string; audioTrack?: number };
		result: VideoStream;
	};
}
export type VideoQueryName = keyof VideoQueries;
export const VIDEO_LIBRARY_QUERIES: readonly VideoQueryName[] = [
	"video.home",
	"video.list",
	"video.item",
	"video.search",
	"video.playback",
];
export const TV_LIVE_QUERIES: readonly VideoQueryName[] = [
	"tv.guide",
	"tv.programme",
	"tv.recordings",
	"tv.playback",
];

export const VIDEO_LIMITS = {
	page: 200,
	children: 2000,
	home: 50,
	channels: 1000,
	/** Programmes in one guide answer. */
	programmes: 20_000,
	/** The longest guide window, in hours. */
	guideHours: 48,
	tracks: 100,
	searchText: 200,
	timers: 500,
	libraries: 100,
	/** Genres of one item. */
	itemGenres: 50,
	/** Genres in a library. */
	genres: 500,
} as const;

// ---- Checks ----------------------------------------------------------------------------------

const isId = (v: unknown): v is string =>
	isStr(v) && v.length > 0 && v.length <= 500;
const isInstant = (v: unknown): v is string =>
	isStr(v) && v.length <= 40 && !Number.isNaN(Date.parse(v));
const optStr = (v: unknown, max = 10_000) =>
	v === undefined || (isStr(v) && v.length <= max);
const optNum = (v: unknown) => v === undefined || (isNum(v) && v >= 0);
const optInt = (v: unknown) =>
	v === undefined || (Number.isInteger(v) && (v as number) >= 0);
const optId = (v: unknown) => v === undefined || isId(v);

/** Check one item against its spec (ADR-041): the problem that refuses it, or null. */
export function checkVideoItem(i: unknown): string | null {
	return check(VIDEO_ITEM_SPEC, i);
}

/**
 * Check video library state against its spec (ADR-041): the problem that refuses it, or null.
 * Invalid optional values are not problems: the core drops them.
 */
export function checkVideoLibraryState(data: unknown): string | null {
	return check(VIDEO_LIBRARY_STATE_SPEC, data);
}

/**
 * Check live TV state against its spec (ADR-041): the problem that refuses it, or null. Invalid
 * optional values are not problems: the core drops them.
 */
export function checkTvLiveState(data: unknown): string | null {
	return check(TV_LIVE_STATE_SPEC, data);
}

export function checkVideoQuery(name: string, params: unknown): string | null {
	if (!isObj(params)) return "params must be an object";
	switch (name) {
		case "video.home":
			return optLimit(params.limit, VIDEO_LIMITS.home) ? null : "bad limit";
		case "video.list":
			if (!isId(params.library)) return "needs library";
			if (
				params.sort !== undefined &&
				!["name", "added", "released"].includes(params.sort as string)
			)
				return "bad sort";
			if (!optStr(params.genre, 200)) return "bad genre";
			if (!optId(params.cursor)) return "bad cursor";
			return optLimit(params.limit, VIDEO_LIMITS.page) ? null : "bad limit";
		case "video.item":
			if (!isId(params.id)) return "needs id";
			return optBool(params.episodes) ? null : "bad episodes";
		case "video.search":
			if (
				!isStr(params.text) ||
				!params.text.trim() ||
				params.text.length > VIDEO_LIMITS.searchText
			)
				return "needs text";
			return optLimit(params.limit, VIDEO_LIMITS.page) ? null : "bad limit";
		case "video.playback":
			if (!isId(params.id)) return "needs id";
			if (!optNum(params.startSec)) return "bad startSec";
			return optInt(params.audioTrack) && optInt(params.subtitle)
				? null
				: "bad track";
		case "tv.guide": {
			if (!isInstant(params.from) || !isInstant(params.to))
				return "needs from and to";
			const span = Date.parse(params.to) - Date.parse(params.from);
			if (span <= 0 || span > VIDEO_LIMITS.guideHours * 3_600_000)
				return `the window must be up to ${VIDEO_LIMITS.guideHours} hours`;
			if (!optId(params.cursor)) return "bad cursor";
			return optLimit(params.limit, VIDEO_LIMITS.page) ? null : "bad limit";
		}
		case "tv.programme":
			return isId(params.id) ? null : "needs id";
		case "tv.recordings":
			return null;
		case "tv.playback":
			if (!isId(params.channel)) return "needs channel";
			return optInt(params.audioTrack) ? null : "bad track";
		default:
			return `unknown query ${name}`;
	}
}

/**
 * Check a provider's query result against its spec (ADR-041): the problem that refuses it, or
 * null. Invalid optional values are not problems: the core drops them.
 */
export function checkVideoResult(name: string, result: unknown): string | null {
	return checkNamed(VIDEO_RESULT_SPECS, name, result, `unknown query ${name}`);
}

// ---- Id and ref mapping (ADR-019, ADR-020) ---------------------------------------------------

const mapImage = (
	v: VideoImage | undefined,
	fn: MapString,
): VideoImage | undefined =>
	v ? { small: fn(v.small), screen: fn(v.screen), full: fn(v.full) } : v;

function itemIds(i: VideoItem, fn: MapString): VideoItem {
	return {
		...i,
		id: fn(i.id),
		...(i.seriesId ? { seriesId: fn(i.seriesId) } : {}),
		...(i.seasonId ? { seasonId: fn(i.seasonId) } : {}),
	};
}

function itemRefs(i: VideoItem, fn: MapString): VideoItem {
	const out = { ...i };
	if (i.poster) out.poster = mapImage(i.poster, fn)!;
	if (i.wide) out.wide = mapImage(i.wide, fn)!;
	return out;
}

function programmeIds(p: Programme, fn: MapString): Programme {
	return {
		...p,
		id: fn(p.id),
		channelId: fn(p.channelId),
		...(p.timer ? { timer: fn(p.timer) } : {}),
		...(p.seriesTimer ? { seriesTimer: fn(p.seriesTimer) } : {}),
	};
}

const programmeRefs = (p: Programme, fn: MapString): Programme =>
	p.image ? { ...p, image: mapImage(p.image, fn)! } : p;

function channelMap(c: Channel, fn: MapString, what: "ids" | "refs"): Channel {
	const p = what === "ids" ? programmeIds : programmeRefs;
	const out: Channel =
		what === "ids"
			? { ...c, id: fn(c.id) }
			: c.logo
				? { ...c, logo: mapImage(c.logo, fn)! }
				: { ...c };
	if (c.now) out.now = p(c.now, fn);
	if (c.next) out.next = p(c.next, fn);
	return out;
}

const HOME_LISTS = [
	"continueWatching",
	"nextUp",
	"recentlyAdded",
	"recentlyRecorded",
] as const;

/** Map every item list in a result with `f`. */
function mapResultItems(
	query: string,
	value: Obj,
	f: (i: VideoItem) => VideoItem,
): Obj {
	switch (query) {
		case "video.home":
			return Object.fromEntries(
				HOME_LISTS.map((k) => [k, ((value[k] as VideoItem[]) ?? []).map(f)]),
			);
		case "video.list":
		case "video.search":
			return { ...value, items: (value.items as VideoItem[]).map(f) };
		case "video.item":
			return {
				...value,
				item: f(value.item as VideoItem),
				children: (value.children as VideoItem[]).map(f),
			};
		default:
			return value;
	}
}

export function mapVideoIds(
	where: "state" | "params" | "result",
	query: string,
	value: unknown,
	fn: MapString,
): unknown {
	if (!isObj(value)) return value;
	if (where === "state") {
		if (Array.isArray(value.libraries))
			return {
				...value,
				libraries: (value.libraries as VideoLibrary[]).map((l) => ({
					...l,
					id: fn(l.id),
				})),
			};
		if (Array.isArray(value.channels))
			return {
				...value,
				channels: (value.channels as Channel[]).map((c) =>
					channelMap(c, fn, "ids"),
				),
			};
		return value;
	}
	if (where === "params") {
		const p = { ...value };
		for (const k of ["id", "library", "cursor", "channel"])
			if (isStr(p[k])) p[k] = fn(p[k]);
		return p;
	}
	switch (query) {
		case "video.home":
		case "video.search":
		case "video.list":
		case "video.item": {
			const out = mapResultItems(query, value, (i) => itemIds(i, fn));
			if (isStr(value.next)) out.next = fn(value.next);
			if (isStr(value.nextUp)) out.nextUp = fn(value.nextUp);
			return out;
		}
		case "tv.guide":
			return {
				...value,
				rows: (
					value.rows as Array<{ channelId: string; programmes: Programme[] }>
				).map((r) => ({
					channelId: fn(r.channelId),
					programmes: r.programmes.map((p) => programmeIds(p, fn)),
				})),
				...(isStr(value.next) ? { next: fn(value.next) } : {}),
			};
		case "tv.programme":
			return { programme: programmeIds(value.programme as Programme, fn) };
		case "tv.recordings":
			return {
				timers: (value.timers as RecordingTimer[]).map((t) => ({
					...t,
					id: fn(t.id),
					channelId: fn(t.channelId),
					...(t.programmeId ? { programmeId: fn(t.programmeId) } : {}),
				})),
				series: (value.series as SeriesRecording[]).map((s) => ({
					...s,
					id: fn(s.id),
					...(s.channelId ? { channelId: fn(s.channelId) } : {}),
				})),
			};
		default:
			return value;
	}
}

export function mapVideoRefs(
	where: string,
	value: unknown,
	fn: MapString,
): unknown {
	if (!isObj(value)) return value;
	if (where === "state") {
		if (!Array.isArray(value.channels)) return value;
		return {
			...value,
			channels: (value.channels as Channel[]).map((c) =>
				channelMap(c, fn, "refs"),
			),
		};
	}
	switch (where) {
		case "video.home":
		case "video.list":
		case "video.search":
		case "video.item":
			return mapResultItems(where, value, (i) => itemRefs(i, fn));
		case "video.playback":
		case "tv.playback": {
			const s = value as unknown as VideoStream;
			return {
				...s,
				ref: fn(s.ref),
				textTracks: s.textTracks.map((t) =>
					t.ref ? { ...t, ref: fn(t.ref) } : t,
				),
			};
		}
		case "tv.guide":
			return {
				...value,
				rows: (
					value.rows as Array<{ channelId: string; programmes: Programme[] }>
				).map((r) => ({
					...r,
					programmes: r.programmes.map((p) => programmeRefs(p, fn)),
				})),
			};
		case "tv.programme":
			return {
				programme: programmeRefs(value.programme as Programme, fn),
			};
		case "tv.recordings":
			return {
				timers: (value.timers as RecordingTimer[]).map((t) =>
					t.image ? { ...t, image: mapImage(t.image, fn)! } : t,
				),
				series: (value.series as SeriesRecording[]).map((s) =>
					s.image ? { ...s, image: mapImage(s.image, fn)! } : s,
				),
			};
		default:
			return value;
	}
}

// ---- Projection (ADR-041) -------------------------------------------------------------------

const sec = () => num({ min: 0 });
const genres = (max: number) => list(verbatim(), max);
export const VIDEO_ITEM_SPEC: Spec<VideoItem> = {
	id: id(),
	kind: oneOf({
		film: true,
		series: true,
		season: true,
		episode: true,
		recording: true,
	}),
	name: text(500),
	seriesId: opt(id()),
	seriesName: opt(text(500)),
	seasonId: opt(id()),
	seasonNumber: opt(count()),
	episodeNumber: opt(count()),
	year: opt(count()),
	runtimeSec: opt(sec()),
	rating: opt(text(50)),
	overview: opt(lines(10_000)),
	// Sent back as a filter (`video.list`), so never altered.
	genres: opt(genres(VIDEO_LIMITS.itemGenres)),
	poster: opt(MEDIA_ARTWORK_SPEC),
	wide: opt(MEDIA_ARTWORK_SPEC),
	resumeSec: opt(sec()),
	played: opt(bool),
	unplayedCount: opt(count()),
	playable: bool,
	airedAt: opt(instant()),
};
const items = (max: number) => list(VIDEO_ITEM_SPEC, max);
const programme: Spec<Programme> = {
	id: id(),
	channelId: id(),
	title: text(500),
	episodeTitle: opt(text(500)),
	start: instant(),
	end: instant(),
	overview: opt(lines(10_000)),
	rating: opt(text(50)),
	image: opt(MEDIA_ARTWORK_SPEC),
	flags: opt({
		film: opt(bool),
		series: opt(bool),
		news: opt(bool),
		kids: opt(bool),
		live: opt(bool),
		repeat: opt(bool),
	}),
	timer: opt(id()),
	seriesTimer: opt(id()),
};
const stream: Spec<VideoStream> = {
	ref: ref(),
	seek: oneOf({ range: true, restart: true, none: true }),
	durationSec: opt(sec()),
	startSec: opt(sec()),
	live: opt(bool),
	audioTracks: list(
		{
			index: num({ int: true }),
			label: text(),
			language: opt(language()),
			default: opt(bool),
		},
		VIDEO_LIMITS.tracks,
	),
	audioTrack: opt(count()),
	textTracks: list(
		{
			index: num({ int: true }),
			kind: oneOf({
				subtitles: true,
				captions: true,
				descriptions: true,
				chapters: true,
			}),
			label: text(),
			language: opt(language()),
			default: opt(bool),
			ref: opt(ref()),
		},
		VIDEO_LIMITS.tracks,
	),
	subtitle: opt(count()),
};

export const VIDEO_LIBRARY_STATE_SPEC: Spec<VideoLibraryState> = {
	version: exactly(VIDEO_SCHEMA_VERSION),
	libraries: list(
		{
			id: id(),
			name: text(),
			kind: oneOf({ films: true, series: true, recordings: true }),
			count: opt(count()),
		},
		VIDEO_LIMITS.libraries,
	),
	presentation: oneOf({ standard: true, kids: true }),
	features: { search: bool, record: bool },
	access: { allowed: bool, nextAllowedAt: opt(instant()) },
	updatedAt: instant(),
};

export const TV_LIVE_STATE_SPEC: Spec<TvLiveState> = {
	version: exactly(VIDEO_SCHEMA_VERSION),
	available: bool,
	channels: list(
		{
			id: id(),
			number: opt(text(20)),
			name: text(200),
			logo: opt(MEDIA_ARTWORK_SPEC),
			favourite: opt(bool),
			now: opt(programme),
			next: opt(programme),
		},
		VIDEO_LIMITS.channels,
	),
	features: { record: bool },
	updatedAt: instant(),
};

type Guide = VideoQueries["tv.guide"]["result"];

export const VIDEO_RESULT_SPECS: ResultSpecs<VideoQueries> = {
	"video.home": {
		continueWatching: items(VIDEO_LIMITS.home),
		nextUp: items(VIDEO_LIMITS.home),
		recentlyAdded: items(VIDEO_LIMITS.home),
		recentlyRecorded: items(VIDEO_LIMITS.home),
	},
	"video.list": {
		items: items(VIDEO_LIMITS.page),
		next: opt(cursor()),
		total: opt(count()),
		genres: opt(genres(VIDEO_LIMITS.genres)),
	},
	"video.item": {
		item: VIDEO_ITEM_SPEC,
		children: items(VIDEO_LIMITS.children),
		nextUp: opt(id()),
	},
	"video.search": { items: items(VIDEO_LIMITS.page) },
	"video.playback": stream,
	"tv.guide": refine<Guide>(
		{
			rows: list(
				{
					channelId: id(),
					programmes: list(programme, VIDEO_LIMITS.programmes),
				},
				VIDEO_LIMITS.page,
			),
			next: opt(cursor()),
			cachedAt: opt(instant()),
		},
		(g) =>
			g.rows.reduce((n, r) => n + r.programmes.length, 0) <=
			VIDEO_LIMITS.programmes
				? null
				: "too many programmes",
	),
	"tv.programme": { programme },
	"tv.recordings": {
		timers: list(
			{
				id: id(),
				channelId: id(),
				programmeId: opt(id()),
				title: text(),
				start: instant(),
				end: instant(),
				state: oneOf({ scheduled: true, recording: true }),
				image: opt(MEDIA_ARTWORK_SPEC),
			},
			VIDEO_LIMITS.timers,
		),
		series: list(
			{
				id: id(),
				title: text(),
				channelId: opt(id()),
				image: opt(MEDIA_ARTWORK_SPEC),
			},
			VIDEO_LIMITS.timers,
		),
	},
	"tv.playback": stream,
};
