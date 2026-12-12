/**
 * `photos` capability, schema version 1 (draft; design 5.3, capability catalog).
 *
 * Provider-neutral: nothing here is specific to Immich. A provider publishes `PhotosState`
 * through `state.update` and answers the queries in `PhotosQueries` through `capability.query`
 * (ADR-020). Image and video bytes never travel in these messages: a provider gives a
 * `MediaRef`, and consumers load it through the media path (ADR-019).
 *
 * Ids are the provider's own. Consumers see them prefixed with the provider instance
 * (`immich/<id>`) and pass them back that way; the core adds and strips the prefix (ADR-020).
 *
 * Times: `takenAt` is an ISO 8601 date-time. It carries an offset when the provider knows one
 * (`2024-08-17T14:32:00+01:00`) and is a local date-time without an offset otherwise
 * (`2024-08-17T14:32:00`), so consumers parse it with `Temporal.ZonedDateTime`/`Instant` or
 * `Temporal.PlainDateTime` respectively (ADR-007). `timeZone` is an IANA name when known.
 */

import type { MediaRef } from "./media-ref";
import { isObj, isStr } from "./check";
import {
	bool,
	check,
	checkNamed,
	count,
	cursor,
	dateTime,
	exactly,
	id,
	instant,
	lines,
	list,
	num,
	oneOf,
	opt,
	ref,
	text,
	timeZone,
	verbatim,
	yearMonth,
	type ResultSpecs,
	type Spec,
} from "./project";

export const PHOTOS_SCHEMA_VERSION = 1;

// ---- State (`state.update`) ----------------------------------------------------------------

export type PhotoSourceKind =
	"album" | "folder" | "person" | "tag" | "favourites" | "memories";

/** Something a slideshow can show or the widget can browse. */
export interface PhotoSource {
	/** Unique within its kind. Folders use their path; special kinds use their kind name. */
	id: string;
	kind: PhotoSourceKind;
	name: string;
	/** Folder or tag hierarchy. */
	parentId?: string;
	/** Number of photos and videos, when the provider knows it cheaply. */
	count?: number;
	cover?: MediaRef;
}

/** What this provider can do; consumers hide what is false. */
export interface PhotosFeatures {
	people: boolean;
	tags: boolean;
	folders: boolean;
	/** Place names (`photos.places`) and coordinates in detail. */
	places: boolean;
	/** Coordinates for a map (`photos.markers`). */
	markers: boolean;
	/** Free-text description search (`PhotoFilter.text`). */
	textSearch: boolean;
	memories: boolean;
	video: boolean;
}

export interface PhotosState {
	version: typeof PHOTOS_SCHEMA_VERSION;
	features: PhotosFeatures;
	/** At most `PHOTOS_LIMITS.sources`. */
	sources: PhotoSource[];
	updatedAt: string;
}

// ---- Assets ---------------------------------------------------------------------------------

/** Face or subject area, normalised to 0..1 of the displayed (orientation-corrected) image. */
export interface PhotoBox {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface PhotoImageRefs {
	/** About 250 px: grids and strips. */
	small: MediaRef;
	/** About 1440 px: slideshow and detail view. */
	screen: MediaRef;
	/** Full resolution in a browser-decodable format: zooming only. */
	full: MediaRef;
}

/** Enough to lay out and show a photo or video. */
export interface PhotoAsset {
	id: string;
	kind: "image" | "video";
	takenAt: string;
	timeZone?: string;
	/** As displayed, after orientation is applied. */
	width: number;
	height: number;
	image: PhotoImageRefs;
	/** Videos only. */
	durationMs?: number;
	/** A live photo's short motion clip, played muted. */
	motion?: MediaRef;
	/** A video's playable stream (supports byte ranges). */
	video?: MediaRef;
	favourite?: boolean;
	/** Areas a crop should keep in view (faces), when known. */
	focus?: PhotoBox[];
}

export interface PhotoPlace {
	city?: string;
	region?: string;
	country?: string;
	latitude?: number;
	longitude?: number;
}

export interface PhotoPerson {
	id: string;
	name: string;
	face?: MediaRef;
	box?: PhotoBox;
}

export interface PhotoCamera {
	make?: string;
	model?: string;
	lens?: string;
	fNumber?: number;
	/** Seconds, for example 0.002 for 1/500 s. */
	exposureTime?: number;
	iso?: number;
	/** Millimetres. */
	focalLength?: number;
}

/** Everything the detail view shows. Unnamed people are omitted by the provider. */
export interface PhotoDetail extends PhotoAsset {
	place?: PhotoPlace;
	people: PhotoPerson[];
	/** `path` is the full hierarchical name, for example `Holidays/2024`. */
	tags: Array<{ id: string; name: string; path: string }>;
	albums: Array<{ id: string; name: string }>;
	description?: string;
	/** 1 to 5. */
	rating?: number;
	camera?: PhotoCamera;
}

// ---- Queries (`capability.query`, ADR-020) --------------------------------------------------

export interface SourceSelector {
	kind: PhotoSourceKind;
	/** Omitted for `favourites` and `memories`. */
	id?: string;
	/** Folders only: include subfolders. */
	recursive?: boolean;
}

export interface PhotoFilter {
	/** Union of these sources; all photos when omitted. */
	sources?: SourceSelector[];
	kinds?: Array<"image" | "video">;
	/** Inclusive ISO dates (`2024-08-01`). */
	from?: string;
	to?: string;
	/** Photos containing all of these people. */
	personIds?: string[];
	tagIds?: string[];
	place?: { country?: string; region?: string; city?: string };
	favourite?: boolean;
	/** Only when `features.textSearch`. */
	text?: string;
}

export interface Page {
	cursor?: string;
	/** 1 to `PHOTOS_LIMITS.page`. */
	limit?: number;
}

export interface DeckItem {
	id: string;
	kind: "image" | "video";
	width: number;
	height: number;
	takenAt: string;
	/** Live photo. */
	motion?: boolean;
}

/** Query name to parameters and result. */
export interface PhotosQueries {
	/** Assets in order, paged. */
	"photos.list": {
		params: PhotoFilter & Page & { order?: "newest" | "oldest" };
		result: { assets: PhotoAsset[]; nextCursor?: string; total?: number };
	};
	/** Lightweight ids for a slideshow deck; the core shuffles and keeps the position. */
	"photos.deck": {
		params: { filter: PhotoFilter; limit?: number };
		result: { items: DeckItem[]; truncated: boolean };
	};
	"photos.get": {
		params: { id: string };
		result: PhotoDetail;
	};
	/** Counts per month for the timeline scrubber. */
	"photos.timeline": {
		params: PhotoFilter;
		result: { months: Array<{ month: string; count: number }> };
	};
	"photos.places": {
		params: PhotoFilter;
		result: {
			places: Array<{
				country: string;
				region?: string;
				city?: string;
				count: number;
				cover?: MediaRef;
			}>;
		};
	};
	/** Coordinates for a map (vx), only when `features.markers`. */
	"photos.markers": {
		params: PhotoFilter;
		result: {
			markers: Array<{ id: string; latitude: number; longitude: number }>;
			truncated: boolean;
		};
	};
}

export type PhotosQueryName = keyof PhotosQueries;
export const PHOTOS_QUERIES = [
	"photos.list",
	"photos.deck",
	"photos.get",
	"photos.timeline",
	"photos.places",
	"photos.markers",
] as const satisfies readonly PhotosQueryName[];

export const PHOTOS_LIMITS = {
	sources: 5000,
	page: 200,
	deck: 20000,
	markers: 50000,
	filterIds: 100,
	textLength: 200,
	/** Two hundred years of months. */
	months: 2400,
	places: 10000,
	/** People, tags or albums on one asset. */
	perAsset: 500,
	focusBoxes: 100,
} as const;

// ---- Validation -----------------------------------------------------------------------------

const optStr = (v: unknown) => v === undefined || isStr(v);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SOURCE_KINDS: readonly string[] = [
	"album",
	"folder",
	"person",
	"tag",
	"favourites",
	"memories",
];
const ASSET_KINDS: readonly string[] = ["image", "video"];

/**
 * Check photos state against its spec (ADR-041): the problem that refuses it, or null. Invalid
 * optional values are not problems: the core drops them.
 */
export function checkPhotosState(data: unknown): string | null {
	return check(PHOTOS_STATE_SPEC, data);
}

/** Check one asset against its spec (ADR-041): the problem that refuses it, or null. */
export function checkPhotoAsset(a: unknown): string | null {
	return check(PHOTO_ASSET_SPEC, a);
}

function checkFilter(f: unknown): string | null {
	if (!isObj(f)) return "filter must be an object";
	if (f.sources !== undefined) {
		if (!Array.isArray(f.sources) || f.sources.length > PHOTOS_LIMITS.filterIds)
			return "bad sources";
		for (const s of f.sources)
			if (
				!isObj(s) ||
				!SOURCE_KINDS.includes(s.kind as string) ||
				!optStr(s.id)
			)
				return "bad source selector";
	}
	if (
		f.kinds !== undefined &&
		!(Array.isArray(f.kinds) && f.kinds.every((k) => ASSET_KINDS.includes(k)))
	)
		return "bad kinds";
	for (const k of ["from", "to"] as const)
		if (f[k] !== undefined && !(isStr(f[k]) && DATE.test(f[k])))
			return `bad ${k}`;
	for (const k of ["personIds", "tagIds"] as const)
		if (
			f[k] !== undefined &&
			!(
				Array.isArray(f[k]) &&
				f[k].length <= PHOTOS_LIMITS.filterIds &&
				f[k].every(isStr)
			)
		)
			return `bad ${k}`;
	if (
		f.text !== undefined &&
		!(isStr(f.text) && f.text.length <= PHOTOS_LIMITS.textLength)
	)
		return "bad text";
	return null;
}

const checkLimit = (v: unknown, max: number) =>
	v === undefined ||
	(Number.isInteger(v) && (v as number) >= 1 && (v as number) <= max);

/** Check query parameters before they are sent to a provider. */
export function checkPhotosQuery(name: string, params: unknown): string | null {
	if (!isObj(params)) return "params must be an object";
	switch (name) {
		case "photos.list":
			if (!checkLimit(params.limit, PHOTOS_LIMITS.page)) return "bad limit";
			if (!optStr(params.cursor)) return "bad cursor";
			return checkFilter(params);
		case "photos.deck":
			if (!checkLimit(params.limit, PHOTOS_LIMITS.deck)) return "bad limit";
			return checkFilter(params.filter);
		case "photos.get":
			return isStr(params.id) ? null : "needs id";
		case "photos.timeline":
		case "photos.places":
		case "photos.markers":
			return checkFilter(params);
		default:
			return "unknown photos query";
	}
}

/**
 * Check a provider's query result against its spec (ADR-041): the problem that refuses it, or
 * null. Invalid optional values are not problems: the core drops them.
 */
export function checkPhotosResult(
	name: string,
	result: unknown,
): string | null {
	return checkNamed(PHOTOS_RESULT_SPECS, name, result, "unknown photos query");
}

// ---- Media refs -----------------------------------------------------------------------------

type RefMap = (ref: MediaRef) => string;

function mapAssetRefs<T extends Partial<PhotoAsset>>(a: T, fn: RefMap): T {
	const out: Record<string, unknown> = { ...a };
	if (a.image)
		out.image = {
			small: fn(a.image.small),
			screen: fn(a.image.screen),
			full: fn(a.image.full),
		};
	if (a.motion !== undefined) out.motion = fn(a.motion);
	if (a.video !== undefined) out.video = fn(a.video);
	return out as T;
}

/**
 * Return a copy of validated `photos` data with every media ref replaced by `fn(ref)`. The core
 * uses it to turn provider refs into media URLs (ADR-019). `where` is `"state"` for
 * `state.update` data, or the query name for a query result.
 */
export function mapPhotosRefs(
	where: "state" | PhotosQueryName,
	value: unknown,
	fn: RefMap,
): unknown {
	const v = value as Record<string, unknown>;
	switch (where) {
		case "state":
			return {
				...v,
				sources: (v.sources as PhotoSource[]).map((s) =>
					s.cover === undefined ? s : { ...s, cover: fn(s.cover) },
				),
			};
		case "photos.list":
			return {
				...v,
				assets: (v.assets as PhotoAsset[]).map((a) => mapAssetRefs(a, fn)),
			};
		case "photos.get": {
			const d = mapAssetRefs(v as unknown as PhotoDetail, fn);
			return {
				...d,
				people: d.people.map((p) =>
					p.face === undefined ? p : { ...p, face: fn(p.face) },
				),
			};
		}
		case "photos.places":
			return {
				...v,
				places: (v.places as Array<{ cover?: MediaRef }>).map((p) =>
					p.cover === undefined ? p : { ...p, cover: fn(p.cover) },
				),
			};
		default:
			return value;
	}
}

// ---- Ids ------------------------------------------------------------------------------------

type IdMap = (id: string) => string;

function mapFilterIds(f: PhotoFilter, fn: IdMap): PhotoFilter {
	const out: PhotoFilter = { ...f };
	if (f.sources)
		out.sources = f.sources.map((s) =>
			s.id === undefined ? s : { ...s, id: fn(s.id) },
		);
	if (f.personIds) out.personIds = f.personIds.map(fn);
	if (f.tagIds) out.tagIds = f.tagIds.map(fn);
	return out;
}

/**
 * Return a copy of validated `photos` data with every id (and cursor) passed through `fn`. The
 * core prefixes ids that reach consumers with the provider instance, and strips the prefix from
 * ids coming back in query parameters (ADR-020).
 *
 * `where`: `"state"` for `state.update` data, `"params"` for query parameters, `"result"` for a
 * query result; `query` names the query for the last two.
 */
export function mapPhotosIds(
	where: "state" | "params" | "result",
	query: string,
	value: unknown,
	fn: IdMap,
): unknown {
	const v = value as Record<string, unknown>;
	if (where === "state")
		return {
			...v,
			sources: (v.sources as PhotoSource[]).map((s) => ({
				...s,
				id: fn(s.id),
				...(s.parentId !== undefined ? { parentId: fn(s.parentId) } : {}),
			})),
		};
	if (where === "params")
		switch (query) {
			case "photos.list": {
				const out = mapFilterIds(v, fn) as Record<string, unknown>;
				if (typeof v.cursor === "string") out.cursor = fn(v.cursor);
				return out;
			}
			case "photos.deck":
				return { ...v, filter: mapFilterIds(v.filter as PhotoFilter, fn) };
			case "photos.get":
				return { ...v, id: fn(v.id as string) };
			default:
				return mapFilterIds(v, fn);
		}
	switch (query) {
		case "photos.list":
			return {
				...v,
				assets: (v.assets as PhotoAsset[]).map((a) => ({ ...a, id: fn(a.id) })),
				...(typeof v.nextCursor === "string"
					? { nextCursor: fn(v.nextCursor) }
					: {}),
			};
		case "photos.deck":
			return {
				...v,
				items: (v.items as DeckItem[]).map((i) => ({ ...i, id: fn(i.id) })),
			};
		case "photos.get": {
			const d = v as unknown as PhotoDetail;
			return {
				...d,
				id: fn(d.id),
				people: d.people.map((p) => ({ ...p, id: fn(p.id) })),
				tags: d.tags.map((t) => ({ ...t, id: fn(t.id) })),
				albums: d.albums.map((a) => ({ ...a, id: fn(a.id) })),
			};
		}
		case "photos.markers":
			return {
				...v,
				markers: (v.markers as Array<{ id: string }>).map((m) => ({
					...m,
					id: fn(m.id),
				})),
			};
		default:
			return value;
	}
}

// ---- Projection (ADR-041) -------------------------------------------------------------------

const unit = () => num({ min: 0, max: 1 });
const box: Spec<PhotoBox> = {
	x: unit(),
	y: unit(),
	width: unit(),
	height: unit(),
};
const imageRefs: Spec<PhotoImageRefs> = {
	small: ref(),
	screen: ref(),
	full: ref(),
};
const assetKind = oneOf({ image: true, video: true });
const size = () => num({ min: 0, int: true });
const latitude = () => num({ min: -90, max: 90 });
const longitude = () => num({ min: -180, max: 180 });

export const PHOTO_ASSET_SPEC: Spec<PhotoAsset> = {
	id: id(),
	kind: assetKind,
	takenAt: dateTime(),
	timeZone: opt(timeZone()),
	width: num({ min: 1, int: true }),
	height: num({ min: 1, int: true }),
	image: imageRefs,
	durationMs: opt(num({ min: 0 })),
	motion: opt(ref()),
	video: opt(ref()),
	favourite: opt(bool),
	focus: opt(list(box, PHOTOS_LIMITS.focusBoxes)),
};

export const PHOTOS_STATE_SPEC: Spec<PhotosState> = {
	version: exactly(PHOTOS_SCHEMA_VERSION),
	features: {
		people: bool,
		tags: bool,
		folders: bool,
		places: bool,
		markers: bool,
		textSearch: bool,
		memories: bool,
		video: bool,
	},
	sources: list(
		{
			id: id(),
			kind: oneOf({
				album: true,
				folder: true,
				person: true,
				tag: true,
				favourites: true,
				memories: true,
			}),
			name: text(),
			parentId: opt(id()),
			count: opt(count()),
			cover: opt(ref()),
		},
		PHOTOS_LIMITS.sources,
	),
	updatedAt: instant(),
};

export const PHOTOS_RESULT_SPECS: ResultSpecs<PhotosQueries> = {
	"photos.list": {
		assets: list(PHOTO_ASSET_SPEC, PHOTOS_LIMITS.page),
		nextCursor: opt(cursor()),
		total: opt(count()),
	},
	"photos.deck": {
		items: list(
			{
				id: id(),
				kind: assetKind,
				width: size(),
				height: size(),
				takenAt: dateTime(),
				motion: opt(bool),
			},
			PHOTOS_LIMITS.deck,
		),
		truncated: bool,
	},
	"photos.get": {
		...PHOTO_ASSET_SPEC,
		// Place names go back to the provider as a filter, so they are never altered.
		place: opt({
			city: opt(verbatim()),
			region: opt(verbatim()),
			country: opt(verbatim()),
			latitude: opt(latitude()),
			longitude: opt(longitude()),
		}),
		people: list(
			{ id: id(), name: text(), face: opt(ref()), box: opt(box) },
			PHOTOS_LIMITS.perAsset,
		),
		tags: list(
			{ id: id(), name: text(), path: text() },
			PHOTOS_LIMITS.perAsset,
		),
		albums: list({ id: id(), name: text() }, PHOTOS_LIMITS.perAsset),
		description: opt(lines()),
		rating: opt(num({ min: 1, max: 5 })),
		camera: opt({
			make: opt(text()),
			model: opt(text()),
			lens: opt(text()),
			fNumber: opt(num({ min: 0 })),
			exposureTime: opt(num({ min: 0 })),
			iso: opt(num({ min: 0 })),
			focalLength: opt(num({ min: 0 })),
		}),
	},
	"photos.timeline": {
		months: list({ month: yearMonth(), count: count() }, PHOTOS_LIMITS.months),
	},
	"photos.places": {
		places: list(
			{
				country: verbatim(),
				region: opt(verbatim()),
				city: opt(verbatim()),
				count: count(),
				cover: opt(ref()),
			},
			PHOTOS_LIMITS.places,
		),
	},
	"photos.markers": {
		markers: list(
			{ id: id(), latitude: latitude(), longitude: longitude() },
			PHOTOS_LIMITS.markers,
		),
		truncated: bool,
	},
};
