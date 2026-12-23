/**
 * Immich responses to the provider-neutral `photos` schema (docs/plugins/immich.md#mapping-to-the-photos-schema).
 * Field names follow the Immich OpenAPI document (`test/fixtures/openapi-subset.json`).
 */
import type {
	DeckItem,
	PhotoAsset,
	PhotoBox,
	PhotoCamera,
	PhotoDetail,
	PhotoPlace,
	PhotoSource,
} from "@skyhold/sdk";

export interface IExif {
	city?: string | null;
	state?: string | null;
	country?: string | null;
	latitude?: number | null;
	longitude?: number | null;
	dateTimeOriginal?: string | null;
	timeZone?: string | null;
	description?: string | null;
	exifImageWidth?: number | null;
	exifImageHeight?: number | null;
	orientation?: string | null;
	make?: string | null;
	model?: string | null;
	lensModel?: string | null;
	fNumber?: number | null;
	exposureTime?: string | null;
	iso?: number | null;
	focalLength?: number | null;
	rating?: number | null;
}

export interface IPerson {
	id: string;
	/** `null` for an unnamed person from Immich 4.0 (`""` before). */
	name: string | null;
	isHidden?: boolean;
	isFavorite?: boolean;
}

export interface ITag {
	id: string;
	name: string;
	value: string;
	parentId?: string | null;
}

export interface IAsset {
	id: string;
	type: "IMAGE" | "VIDEO" | "AUDIO" | "OTHER";
	width?: number | null;
	height?: number | null;
	localDateTime: string;
	fileCreatedAt?: string;
	duration?: number | string | null;
	livePhotoVideoId?: string | null;
	isFavorite?: boolean;
	isTrashed?: boolean;
	visibility?: "archive" | "timeline" | "hidden" | "locked";
	exifInfo?: IExif | null;
	people?: IPerson[] | null;
	tags?: ITag[] | null;
}

export interface IAlbum {
	id: string;
	albumName: string;
	albumThumbnailAssetId?: string | null;
	assetCount: number;
	shared?: boolean;
}

export interface IFace {
	boundingBoxX1: number;
	boundingBoxX2: number;
	boundingBoxY1: number;
	boundingBoxY2: number;
	imageWidth: number;
	imageHeight: number;
	person?: IPerson | null;
}

export interface IMarker {
	id: string;
	lat: number;
	lon: number;
	city?: string | null;
	state?: string | null;
	country?: string | null;
}

/** Refs this plugin issues: `<id>:small|screen|full|video|face`. */
export type RefKind = "small" | "screen" | "full" | "video" | "face";
export const THUMBNAIL_SIZE: Record<"small" | "screen" | "full", string> = {
	small: "thumbnail",
	screen: "preview",
	full: "fullsize",
};

export function parseRef(ref: string): { id: string; kind: RefKind } | null {
	const m = /^([0-9a-fA-F-]{8,64}):(small|screen|full|video|face)$/.exec(ref);
	return m ? { id: m[1]!, kind: m[2] as RefKind } : null;
}

/** Shown photos only: never archived, hidden, locked or trashed (Privacy). */
export function visible(a: IAsset): boolean {
	return (
		!a.isTrashed &&
		(a.visibility === undefined || a.visibility === "timeline") &&
		(a.type === "IMAGE" || a.type === "VIDEO")
	);
}

/** Immich durations: milliseconds, or `H:MM:SS.ffffff` in older responses. */
export function durationMs(d: IAsset["duration"]): number | undefined {
	if (typeof d === "number") return d > 0 ? d : undefined;
	if (typeof d !== "string") return undefined;
	const m = /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(d);
	if (!m) return undefined;
	const ms = Math.round(
		(Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000,
	);
	return ms > 0 ? ms : undefined;
}

/** `2024-08-17T13:32:00Z` in `Europe/London` → `2024-08-17T14:32:00+01:00`. */
/** The calendar date (YYYY-MM-DD) of an instant in the hub's time zone, as Immich wants `for`. */
export function localDate(ms: number, timeZone?: string): string {
	const parts = new Intl.DateTimeFormat("en-GB", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).formatToParts(new Date(ms));
	const get = (type: string) => parts.find((p) => p.type === type)!.value;
	return `${get("year")}-${get("month")}-${get("day")}`;
}

export function zoned(instant: string, timeZone: string): string | null {
	const date = new Date(instant);
	if (Number.isNaN(date.getTime())) return null;
	try {
		const parts = Object.fromEntries(
			new Intl.DateTimeFormat("en-GB", {
				timeZone,
				year: "numeric",
				month: "2-digit",
				day: "2-digit",
				hour: "2-digit",
				minute: "2-digit",
				second: "2-digit",
				hourCycle: "h23",
				timeZoneName: "longOffset",
			})
				.formatToParts(date)
				.map((p) => [p.type, p.value]),
		);
		const offset =
			/GMT([+-]\d{2}:\d{2})?/.exec(parts.timeZoneName ?? "")?.[1] ?? "+00:00";
		return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${offset}`;
	} catch {
		return null;
	}
}

/** When it was taken: with an offset when the zone is known, else a local date-time. */
export function takenAt(a: IAsset): { takenAt: string; timeZone?: string } {
	const exif = a.exifInfo;
	if (exif?.dateTimeOriginal && exif.timeZone) {
		const z = zoned(exif.dateTimeOriginal, exif.timeZone);
		if (z) return { takenAt: z, timeZone: exif.timeZone };
	}
	// `localDateTime` is the local wall time written as if UTC.
	return {
		takenAt: a.localDateTime.replace(/(\.\d+)?(Z|[+-]\d{2}:\d{2})$/, ""),
	};
}

/** Dimensions as displayed. EXIF orientations 5 to 8 swap width and height. */
export function dimensions(a: IAsset): { width: number; height: number } {
	if (a.width && a.height && a.width > 0 && a.height > 0)
		return { width: a.width, height: a.height };
	const w = a.exifInfo?.exifImageWidth ?? 0;
	const h = a.exifInfo?.exifImageHeight ?? 0;
	const rotated = ["5", "6", "7", "8"].includes(
		String(a.exifInfo?.orientation ?? ""),
	);
	const width = (rotated ? h : w) || 1;
	const height = (rotated ? w : h) || 1;
	return { width, height };
}

export function deckItem(a: IAsset): DeckItem | null {
	if (!visible(a)) return null;
	return {
		id: a.id,
		kind: a.type === "VIDEO" ? "video" : "image",
		...dimensions(a),
		takenAt: takenAt(a).takenAt,
		...(a.livePhotoVideoId ? { motion: true } : {}),
	};
}

export function asset(a: IAsset): PhotoAsset | null {
	if (!visible(a)) return null;
	const video = a.type === "VIDEO";
	const ms = video ? durationMs(a.duration) : undefined;
	return {
		id: a.id,
		kind: video ? "video" : "image",
		...takenAt(a),
		...dimensions(a),
		image: {
			small: `${a.id}:small`,
			screen: `${a.id}:screen`,
			full: `${a.id}:full`,
		},
		...(ms ? { durationMs: ms } : {}),
		...(a.livePhotoVideoId ? { motion: `${a.livePhotoVideoId}:video` } : {}),
		...(video ? { video: `${a.id}:video` } : {}),
		...(a.isFavorite ? { favourite: true } : {}),
	};
}

export function faceBox(f: IFace): PhotoBox | null {
	if (!(f.imageWidth > 0 && f.imageHeight > 0)) return null;
	const clamp = (n: number) => Math.min(1, Math.max(0, n));
	const x = clamp(f.boundingBoxX1 / f.imageWidth);
	const y = clamp(f.boundingBoxY1 / f.imageHeight);
	const box = {
		x,
		y,
		width: clamp(f.boundingBoxX2 / f.imageWidth) - x,
		height: clamp(f.boundingBoxY2 / f.imageHeight) - y,
	};
	return box.width > 0 && box.height > 0 ? box : null;
}

/** "1/500" → 0.002; "2" → 2. */
export function exposure(v: string | null | undefined): number | undefined {
	if (!v) return undefined;
	const frac = /^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/.exec(v.trim());
	const n = frac ? Number(frac[1]) / Number(frac[2]) : Number(v);
	return Number.isFinite(n) && n > 0 ? n : undefined;
}

export function detail(
	a: IAsset,
	faces: IFace[],
	albums: IAlbum[],
): PhotoDetail | null {
	const base = asset(a);
	if (!base) return null;
	const exif = a.exifInfo ?? {};
	const place: PhotoPlace = {
		...(exif.city ? { city: exif.city } : {}),
		...(exif.state ? { region: exif.state } : {}),
		...(exif.country ? { country: exif.country } : {}),
		...(typeof exif.latitude === "number" ? { latitude: exif.latitude } : {}),
		...(typeof exif.longitude === "number"
			? { longitude: exif.longitude }
			: {}),
	};
	const camera: PhotoCamera = {
		...(exif.make ? { make: exif.make } : {}),
		...(exif.model ? { model: exif.model } : {}),
		...(exif.lensModel ? { lens: exif.lensModel } : {}),
		...(exif.fNumber ? { fNumber: exif.fNumber } : {}),
		...(exposure(exif.exposureTime)
			? { exposureTime: exposure(exif.exposureTime)! }
			: {}),
		...(exif.iso ? { iso: exif.iso } : {}),
		...(exif.focalLength ? { focalLength: exif.focalLength } : {}),
	};
	const boxes = new Map<string, PhotoBox>();
	const focus: PhotoBox[] = [];
	for (const f of faces) {
		const box = faceBox(f);
		if (!box) continue;
		focus.push(box);
		if (f.person?.id) boxes.set(f.person.id, box);
	}
	const people = (a.people ?? [])
		.filter((p): p is IPerson & { name: string } => !!p.name && !p.isHidden)
		.map((p) => ({
			id: p.id,
			name: p.name,
			face: `${p.id}:face`,
			...(boxes.has(p.id) ? { box: boxes.get(p.id)! } : {}),
		}));
	return {
		...base,
		...(focus.length ? { focus } : {}),
		...(Object.keys(place).length ? { place } : {}),
		people,
		tags: (a.tags ?? []).map((t) => ({
			id: t.id,
			name: t.name,
			path: t.value,
		})),
		albums: albums.map((al) => ({ id: al.id, name: al.albumName })),
		...(exif.description ? { description: exif.description } : {}),
		...(exif.rating && exif.rating >= 1 && exif.rating <= 5
			? { rating: exif.rating }
			: {}),
		...(Object.keys(camera).length ? { camera } : {}),
	};
}

export function albumSource(al: IAlbum): PhotoSource {
	return {
		id: al.id,
		kind: "album",
		name: al.albumName,
		count: al.assetCount,
		...(al.albumThumbnailAssetId
			? { cover: `${al.albumThumbnailAssetId}:small` }
			: {}),
	};
}

export function personSource(p: IPerson): PhotoSource | null {
	if (!p.name || p.isHidden) return null;
	return { id: p.id, kind: "person", name: p.name, cover: `${p.id}:face` };
}

export function tagSource(t: ITag): PhotoSource {
	return {
		id: t.id,
		kind: "tag",
		name: t.value,
		...(t.parentId ? { parentId: t.parentId } : {}),
	};
}

/** Folder paths as sources, each with its parent path. */
export function folderSources(paths: string[]): PhotoSource[] {
	const all = new Set<string>();
	for (const p of paths) {
		const parts = p.split("/").filter(Boolean);
		for (let i = 1; i <= parts.length; i++)
			all.add(`${p.startsWith("/") ? "/" : ""}${parts.slice(0, i).join("/")}`);
	}
	return [...all].sort().map((path): PhotoSource => {
		const at = path.lastIndexOf("/");
		const parent = at > 0 ? path.slice(0, at) : undefined;
		return {
			id: path,
			kind: "folder",
			name: path.slice(at + 1) || path,
			...(parent && all.has(parent) ? { parentId: parent } : {}),
		};
	});
}

/** Places grouped by country, region and city, with counts and a cover. */
export function places(markers: IMarker[]) {
	const groups = new Map<
		string,
		{
			country: string;
			region?: string;
			city?: string;
			count: number;
			cover?: string;
		}
	>();
	for (const m of markers) {
		if (!m.country) continue;
		const levels: Array<{ region?: string; city?: string }> = [
			{},
			...(m.state ? [{ region: m.state }] : []),
			...(m.state && m.city ? [{ region: m.state, city: m.city }] : []),
			...(!m.state && m.city ? [{ city: m.city }] : []),
		];
		for (const level of levels) {
			const key = [m.country, level.region ?? "", level.city ?? ""].join(
				"\u0000",
			);
			const g = groups.get(key);
			if (g) g.count++;
			else
				groups.set(key, {
					country: m.country,
					...level,
					count: 1,
					cover: `${m.id}:small`,
				});
		}
	}
	return [...groups.values()].sort(
		(a, b) =>
			a.country.localeCompare(b.country) ||
			(a.region ?? "").localeCompare(b.region ?? "") ||
			(a.city ?? "").localeCompare(b.city ?? ""),
	);
}
