/**
 * Audiobookshelf JSON to `spoken.library` (docs/plugins/audiobookshelf.md#mapping). Only the
 * fields the plugin reads are typed; everything is treated as untrusted and optional.
 *
 * Ids: a library item's own id for books and podcasts; `<itemId>/<episodeId>` for an episode;
 * `author:<id>` and `series:<id>` for authors and series. Covers are refs `<itemId>:<size>`.
 */
import { Parser } from "htmlparser2";
import type {
	MediaArtwork,
	MediaChapter,
	SpokenItem,
	SpokenHistoryEntry,
	SpokenProgress,
	SpokenSeriesRef,
} from "@skyhold/sdk";

export interface AProgress {
	libraryItemId: string;
	episodeId?: string | null;
	currentTime?: number;
	duration?: number;
	isFinished?: boolean;
	lastUpdate?: number;
}

export interface AUser {
	id: string;
	username?: string;
	/** `root`, `admin`, `user` or `guest`, or a newer server's own. */
	type?: string;
	isActive?: boolean;
	mediaProgress?: AProgress[];
}

export interface ALibrary {
	id: string;
	name?: string;
	/** `book` or `podcast`, or a newer server's own. */
	mediaType?: string;
}

export interface AChapter {
	id?: number;
	start?: number;
	end?: number;
	title?: string;
}

export interface AEpisode {
	id: string;
	libraryItemId?: string;
	title?: string;
	description?: string | null;
	pubDate?: string | null;
	publishedAt?: number | null;
	addedAt?: number;
	duration?: number;
	audioFile?: { duration?: number; mimeType?: string } | null;
	audioTrack?: { duration?: number } | null;
	chapters?: AChapter[];
}

type ASeriesMeta = { id: string; name?: string; sequence?: string | null };

export interface AItem {
	id: string;
	libraryId?: string;
	/** `book` or `podcast`, or a newer server's own. */
	mediaType?: string;
	addedAt?: number;
	isMissing?: boolean;
	isInvalid?: boolean;
	media?: {
		coverPath?: string | null;
		duration?: number;
		numTracks?: number;
		numAudioFiles?: number;
		numEpisodes?: number;
		chapters?: AChapter[];
		tracks?: unknown[];
		episodes?: AEpisode[];
		metadata?: {
			title?: string;
			authorName?: string;
			narratorName?: string;
			author?: string;
			description?: string | null;
			authors?: Array<{ id: string; name?: string }>;
			narrators?: string[];
			series?: ASeriesMeta[] | ASeriesMeta | null;
		};
	};
	recentEpisode?: AEpisode;
	userMediaProgress?: AProgress | null;
}

export interface AAuthor {
	id: string;
	name?: string;
	numBooks?: number;
}

export interface ASeries {
	id: string;
	name?: string;
	books?: AItem[];
}

export type ProgressMap = Map<string, AProgress>;

export const progressKey = (itemId: string, episodeId?: string | null) =>
	episodeId ? `${itemId}/${episodeId}` : itemId;

export function progressMap(list: AProgress[] | undefined): ProgressMap {
	const map: ProgressMap = new Map();
	for (const p of list ?? [])
		if (p && typeof p.libraryItemId === "string")
			map.set(progressKey(p.libraryItemId, p.episodeId), p);
	return map;
}

const sec = (v: unknown) =>
	typeof v === "number" && Number.isFinite(v) && v >= 0
		? Math.min(v, 7 * 86_400)
		: undefined;
const iso = (ms: unknown) =>
	typeof ms === "number" && Number.isFinite(ms) && ms > 0
		? new Date(ms).toISOString()
		: undefined;
const clip = (s: unknown, max = 1000) =>
	typeof s === "string" ? s.slice(0, max) : "";
const names = (s: string | undefined) =>
	(s ?? "")
		.split(",")
		.map((n) => n.trim())
		.filter(Boolean)
		.slice(0, 50)
		.map((n) => n.slice(0, 500));
/** A cover's refs, when the item has a cover. */
export const SIZES = { small: 240, screen: 720, full: 1440 } as const;
export type CoverSize = keyof typeof SIZES;

export function coverOf(item: AItem): MediaArtwork | undefined {
	if (!item.media?.coverPath || !/^[A-Za-z0-9._~-]{1,200}$/.test(item.id))
		return undefined;
	return {
		small: `${item.id}:small`,
		screen: `${item.id}:screen`,
		full: `${item.id}:full`,
	};
}

export function parseCoverRef(
	ref: string,
): { itemId: string; size: CoverSize } | null {
	const m = /^([A-Za-z0-9._~-]{1,200}):(small|screen|full)$/.exec(ref);
	return m ? { itemId: m[1]!, size: m[2] as CoverSize } : null;
}

export function progressOf(
	p: AProgress | undefined | null,
): SpokenProgress | undefined {
	if (!p) return undefined;
	const at = sec(p.currentTime) ?? 0;
	if (!at && !p.isFinished) return undefined;
	const last = iso(p.lastUpdate);
	return {
		positionSec: at,
		finished: p.isFinished === true,
		...(last ? { lastListenedAt: last } : {}),
	};
}

function seriesOf(meta: NonNullable<AItem["media"]>["metadata"]) {
	const raw = meta?.series;
	const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
	const out: SpokenSeriesRef[] = [];
	for (const s of list.slice(0, 20))
		if (s && typeof s.id === "string" && s.id)
			out.push({
				id: `series:${s.id}`,
				name: clip(s.name, 500),
				...(s.sequence ? { sequence: clip(s.sequence, 50) } : {}),
			});
	return out;
}

export function bookItem(li: AItem, progress: ProgressMap): SpokenItem {
	const media = li.media ?? {};
	const meta = media.metadata ?? {};
	const authors = meta.authors?.length
		? meta.authors.map((a) => clip(a.name, 500)).slice(0, 50)
		: names(meta.authorName);
	const narrators = meta.narrators?.length
		? meta.narrators.map((n) => clip(n, 500)).slice(0, 50)
		: names(meta.narratorName);
	const series = seriesOf(meta);
	const tracks =
		media.numTracks ?? media.tracks?.length ?? media.numAudioFiles ?? 0;
	const cover = coverOf(li);
	const p = progressOf(li.userMediaProgress ?? progress.get(li.id));
	const added = iso(li.addedAt);
	const duration = sec(media.duration);
	return {
		id: li.id,
		kind: "audiobook",
		title: clip(meta.title) || "—",
		...(authors.length ? { authors } : {}),
		...(narrators.length ? { narrators } : {}),
		...(series.length ? { series } : {}),
		...(duration ? { durationSec: duration } : {}),
		...(cover ? { cover } : {}),
		...(added ? { addedAt: added } : {}),
		...(p ? { progress: p } : {}),
		playable: tracks > 0 && !li.isMissing && !li.isInvalid,
	};
}

export function podcastItem(li: AItem): SpokenItem {
	const meta = li.media?.metadata ?? {};
	const cover = coverOf(li);
	const added = iso(li.addedAt);
	// A search and the shelves come without the episodes, and then say that there are none.
	const count = li.media?.numEpisodes || li.media?.episodes?.length;
	return {
		id: li.id,
		kind: "podcast",
		title: clip(meta.title) || "—",
		...(meta.author ? { authors: [clip(meta.author, 500)] } : {}),
		...(cover ? { cover } : {}),
		...(added ? { addedAt: added } : {}),
		...(count ? { count } : {}),
		playable: false,
	};
}

export function episodeItem(
	li: AItem,
	ep: AEpisode,
	progress: ProgressMap,
): SpokenItem {
	const cover = coverOf(li);
	const duration = sec(
		ep.duration ?? ep.audioFile?.duration ?? ep.audioTrack?.duration,
	);
	const published =
		iso(ep.publishedAt) ??
		(ep.pubDate && !Number.isNaN(Date.parse(ep.pubDate))
			? new Date(ep.pubDate).toISOString()
			: undefined);
	const added = iso(ep.addedAt);
	const p = progressOf(progress.get(progressKey(li.id, ep.id)));
	return {
		id: `${li.id}/${ep.id}`,
		kind: "episode",
		title: clip(ep.title) || "—",
		podcast: { id: li.id, title: clip(li.media?.metadata?.title) || "—" },
		...(duration ? { durationSec: duration } : {}),
		...(cover ? { cover } : {}),
		...(published ? { publishedAt: published } : {}),
		...(added ? { addedAt: added } : {}),
		...(p ? { progress: p } : {}),
		// Only downloaded episodes have audio on the server (D9: the hub downloads nothing).
		playable: !!(ep.audioFile || ep.audioTrack) && !li.isMissing,
	};
}

/** An item from a list or shelf: a book, a podcast, or a podcast with its recent episode. */
export function listedItem(li: AItem, progress: ProgressMap): SpokenItem {
	if (li.mediaType === "podcast")
		return li.recentEpisode
			? episodeItem(li, li.recentEpisode, progress)
			: podcastItem(li);
	return bookItem(li, progress);
}

export function authorItem(a: AAuthor): SpokenItem {
	return {
		id: `author:${a.id}`,
		kind: "author",
		title: clip(a.name) || "—",
		...(typeof a.numBooks === "number" ? { count: a.numBooks } : {}),
		playable: false,
	};
}

export function seriesItem(s: ASeries): SpokenItem {
	const first = s.books?.find((b) => b.media?.coverPath);
	const cover = first ? coverOf(first) : undefined;
	return {
		id: `series:${s.id}`,
		kind: "series",
		title: clip(s.name) || "—",
		...(s.books ? { count: s.books.length } : {}),
		...(cover ? { cover } : {}),
		playable: false,
	};
}

export function chaptersOf(
	raw: AChapter[] | undefined,
	duration?: number,
): MediaChapter[] | undefined {
	const out: MediaChapter[] = [];
	for (const c of raw ?? []) {
		const start = sec(c.start);
		const end = sec(c.end);
		if (start === undefined || end === undefined || end < start) continue;
		out.push({
			title: clip(c.title, 500),
			startSec: start,
			endSec: duration ? Math.min(end, duration) : end,
		});
		if (out.length >= 1000) break;
	}
	out.sort((a, b) => a.startSec - b.startSec);
	return out.length ? out : undefined;
}

/** Elements whose content is never description text. */
const SKIPPED = new Set(["script", "style", "template", "noscript", "title"]);
/** Elements that start and end a paragraph. */
const BLOCKS = new Set([
	"p",
	"div",
	"li",
	"ul",
	"ol",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"blockquote",
	"tr",
]);

/**
 * HTML (podcast and book descriptions) to plain-text paragraphs: tags dropped, links kept as
 * their text, entities decoded, at most 20 000 characters. A real HTML parser (htmlparser2), not
 * patterns: the server's HTML is untrusted, and the result is plain text by contract.
 */
export function paragraphs(html: string | null | undefined): string[] {
	if (!html) return [];
	let text = "";
	let skipping = 0;
	const parser = new Parser(
		{
			onopentag(name) {
				if (SKIPPED.has(name)) skipping++;
				else if (name === "br") text += "\n";
				else if (BLOCKS.has(name)) text += "\n\n";
			},
			onclosetag(name) {
				if (SKIPPED.has(name)) skipping = Math.max(0, skipping - 1);
				else if (BLOCKS.has(name)) text += "\n\n";
			},
			ontext(data) {
				if (!skipping) text += data;
			},
		},
		{ decodeEntities: true },
	);
	parser.write(html);
	parser.end();
	const out: string[] = [];
	let total = 0;
	for (const p of text.split(/\n\s*\n/)) {
		const clean = p
			.replace(/[ \t\r\f\v\u00a0]+/g, " ")
			.replace(/ ?\n ?/g, "\n")
			.trim();
		if (!clean) continue;
		const room = 20_000 - total;
		if (room <= 0) break;
		out.push(clean.slice(0, room));
		total += Math.min(clean.length, room);
	}
	return out;
}

/** Audio types the hub plays (D8) as Audiobookshelf names them; Opus is `audio/ogg` there. */
export const SUPPORTED_MIME_TYPES = [
	"audio/mpeg",
	"audio/mp4",
	"audio/aac",
	"audio/ogg",
	"audio/flac",
] as const;

/** A listening session (`GET /api/me/item/listening-sessions/...`), as far as it is used. */
export interface AListening {
	startTime?: number;
	currentTime?: number;
	timeListening?: number | string;
	startedAt?: number;
	updatedAt?: number;
	deviceInfo?: {
		deviceId?: string;
		deviceName?: string;
		model?: string;
		clientName?: string;
		browserName?: string;
		osName?: string;
	} | null;
}

/** What a device calls itself, for people: "Pixel 8", "Firefox on Linux", "Abs iOS". */
function deviceOf(d: AListening["deviceInfo"]): string | undefined {
	const word = (v: unknown) =>
		typeof v === "string" && v.trim() ? v.trim() : undefined;
	const browser = word(d?.browserName);
	const os = word(d?.osName);
	const name =
		word(d?.deviceName) ??
		word(d?.model) ??
		(browser && os ? `${browser} (${os})` : (browser ?? word(d?.clientName)));
	return name?.slice(0, 100);
}

export function sessionEntry(
	s: AListening,
	hubDeviceId: string,
): SpokenHistoryEntry | null {
	const at = iso(s.updatedAt ?? s.startedAt);
	const from = sec(s.startTime);
	const to = sec(s.currentTime);
	if (!at || from === undefined || to === undefined) return null;
	const listened = sec(Number(s.timeListening));
	const here = s.deviceInfo?.deviceId === hubDeviceId;
	const device = here ? undefined : deviceOf(s.deviceInfo);
	return {
		at,
		fromSec: from,
		toSec: to,
		...(here ? { here } : {}),
		...(device ? { device } : {}),
		...(listened ? { listenedSec: listened } : {}),
	};
}
