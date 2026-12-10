/**
 * Jellyfin API shapes (12.4 OpenAPI, the subset used) and their mapping to `video.library`,
 * `tv.live` and `media.library` (docs/plugins/jellyfin.md#mapping).
 *
 * - Ids are Jellyfin's item, channel, programme and timer ids.
 * - Image refs are `<itemId>:<type>:<size>:<tag>`: type P (primary), T (thumb), B (backdrop);
 *   size s, m or l for 240, 720 and 1440 pixels wide. No Jellyfin URL reaches the renderer.
 * - Ticks (100 ns) become seconds; dates are passed on as instants.
 */
import type {
	Channel,
	MediaItem,
	MediaKind,
	Programme,
	RecordingTimer,
	SeriesRecording,
	VideoImage,
	VideoItem,
	VideoKind,
} from "@skyhold/sdk";

export const TICKS_PER_SECOND = 10_000_000;
export const toSec = (ticks: number | undefined | null) =>
	ticks ? Math.round(ticks / TICKS_PER_SECOND) : undefined;
export const toTicks = (sec: number) => Math.round(sec * TICKS_PER_SECOND);

export interface JUserData {
	PlaybackPositionTicks?: number;
	Played?: boolean;
	UnplayedItemCount?: number;
	IsFavorite?: boolean;
}

export interface JItem {
	Id: string;
	Name?: string;
	Type?: string;
	CollectionType?: string;
	MediaType?: string;
	IsFolder?: boolean;
	SeriesId?: string;
	SeriesName?: string;
	SeasonId?: string;
	ParentIndexNumber?: number;
	IndexNumber?: number;
	ProductionYear?: number;
	RunTimeTicks?: number;
	OfficialRating?: string;
	Overview?: string;
	Genres?: string[];
	ImageTags?: Record<string, string>;
	BackdropImageTags?: string[];
	SeriesPrimaryImageTag?: string;
	ParentThumbItemId?: string;
	ParentThumbImageTag?: string;
	AlbumId?: string;
	AlbumPrimaryImageTag?: string;
	Album?: string;
	Artists?: string[];
	AlbumArtist?: string;
	UserData?: JUserData;
	ChildCount?: number;
	RecursiveItemCount?: number;
	PremiereDate?: string;
	DateCreated?: string;
	LocationType?: string;
	Chapters?: Array<{ StartPositionTicks?: number; Name?: string }>;
	// Live TV
	ChannelId?: string;
	ChannelName?: string;
	ChannelNumber?: string;
	ChannelPrimaryImageTag?: string;
	StartDate?: string;
	EndDate?: string;
	EpisodeTitle?: string;
	TimerId?: string;
	SeriesTimerId?: string;
	IsSeries?: boolean;
	IsMovie?: boolean;
	IsNews?: boolean;
	IsKids?: boolean;
	IsLive?: boolean;
	IsRepeat?: boolean;
	CurrentProgram?: JItem;
}

export interface JQueryResult<T = JItem> {
	Items: T[];
	TotalRecordCount?: number;
	StartIndex?: number;
}

export interface JTimer {
	Id: string;
	ChannelId?: string;
	ProgramId?: string;
	Name?: string;
	StartDate?: string;
	EndDate?: string;
	Status?: string;
	SeriesTimerId?: string;
	ProgramInfo?: JItem;
}

export interface JSeriesTimer {
	Id: string;
	Name?: string;
	ChannelId?: string;
	ProgramId?: string;
	ImageTags?: Record<string, string>;
	ParentPrimaryImageItemId?: string;
	ParentPrimaryImageTag?: string;
}

export interface JAccessSchedule {
	DayOfWeek?: string;
	StartHour?: number;
	EndHour?: number;
}

export interface JPolicy {
	IsAdministrator?: boolean;
	IsDisabled?: boolean;
	MaxParentalRating?: number | null;
	BlockUnratedItems?: string[];
	AccessSchedules?: JAccessSchedule[];
	EnableLiveTvAccess?: boolean;
	EnableLiveTvManagement?: boolean;
	EnableAllFolders?: boolean;
	EnableContentDeletion?: boolean;
	EnableContentDeletionFromFolders?: string[];
	EnableRemoteControlOfOtherUsers?: boolean;
	EnableSharedDeviceControl?: boolean;
	EnableVideoPlaybackTranscoding?: boolean;
}

export interface JUser {
	Id: string;
	Name?: string;
	Policy?: JPolicy;
	Configuration?: {
		AudioLanguagePreference?: string;
		SubtitleLanguagePreference?: string;
		SubtitleMode?: string;
	};
}

// ---- Images ---------------------------------------------------------------------------------

export const IMAGE_WIDTH = { s: 240, m: 720, l: 1440 } as const;
export type ImageSize = keyof typeof IMAGE_WIDTH;
const IMAGE_TYPES = { P: "Primary", T: "Thumb", B: "Backdrop" } as const;
export type ImageCode = keyof typeof IMAGE_TYPES;

const GUID = /^[0-9a-f]{32}$/;
const TAG = /^[A-Za-z0-9]{1,64}$/;

/** Jellyfin item ids are GUIDs without dashes; normalise any with them. */
export const normaliseId = (id: string) => id.replace(/-/g, "").toLowerCase();
export const isItemId = (id: string) => GUID.test(id);

export function image(
	itemId: string | undefined,
	code: ImageCode,
	tag: string | undefined,
): VideoImage | undefined {
	if (!itemId || !tag || !TAG.test(tag)) return undefined;
	const id = normaliseId(itemId);
	if (!isItemId(id)) return undefined;
	const ref = (size: ImageSize) => `${id}:${code}:${size}:${tag}`;
	return { small: ref("s"), screen: ref("m"), full: ref("l") };
}

export function parseImageRef(ref: string): {
	itemId: string;
	type: string;
	width: number;
	tag: string;
} | null {
	const m = /^([0-9a-f]{32}):([PTB]):([sml]):([A-Za-z0-9]{1,64})$/.exec(ref);
	if (!m) return null;
	return {
		itemId: m[1]!,
		type: IMAGE_TYPES[m[2] as ImageCode],
		width: IMAGE_WIDTH[m[3] as ImageSize],
		tag: m[4]!,
	};
}

const primary = (i: JItem) => image(i.Id, "P", i.ImageTags?.Primary);
const thumb = (i: JItem) =>
	image(i.Id, "T", i.ImageTags?.Thumb) ??
	image(i.Id, "B", i.BackdropImageTags?.[0]) ??
	image(i.ParentThumbItemId, "T", i.ParentThumbImageTag);

// ---- video.library --------------------------------------------------------------------------

const VIDEO_KIND: Record<string, VideoKind> = {
	Movie: "film",
	Series: "series",
	Season: "season",
	Episode: "episode",
	Recording: "recording",
	Video: "film",
	MusicVideo: "film",
};

export const PLAYABLE_VIDEO = [
	"Movie",
	"Episode",
	"Recording",
	"Video",
	"MusicVideo",
];

export function videoItem(i: JItem, inRecordings = false): VideoItem | null {
	let kind = VIDEO_KIND[i.Type ?? ""];
	if (!kind) return null;
	if (inRecordings && (kind === "film" || kind === "episode"))
		kind = "recording";
	const item: VideoItem = {
		id: normaliseId(i.Id),
		kind,
		name: i.Name ?? "",
		playable:
			PLAYABLE_VIDEO.includes(i.Type ?? "") && i.LocationType !== "Virtual",
	};
	if (i.SeriesId) item.seriesId = normaliseId(i.SeriesId);
	if (i.SeriesName) item.seriesName = i.SeriesName;
	if (i.SeasonId) item.seasonId = normaliseId(i.SeasonId);
	if (i.Type === "Season" && i.IndexNumber !== undefined)
		item.seasonNumber = i.IndexNumber;
	if (i.Type !== "Season") {
		if (i.ParentIndexNumber !== undefined && i.SeriesId)
			item.seasonNumber = i.ParentIndexNumber;
		if (i.IndexNumber !== undefined && i.SeriesId)
			item.episodeNumber = i.IndexNumber;
	}
	if (i.ProductionYear) item.year = i.ProductionYear;
	const runtime = toSec(i.RunTimeTicks);
	if (runtime) item.runtimeSec = runtime;
	if (i.OfficialRating) item.rating = i.OfficialRating.slice(0, 50);
	if (i.Overview) item.overview = i.Overview.slice(0, 10_000);
	if (i.Genres?.length) item.genres = i.Genres.slice(0, 50);
	// Episodes show their series' poster and their own still.
	const poster =
		i.Type === "Episode" || i.Type === "Season"
			? (image(i.SeriesId, "P", i.SeriesPrimaryImageTag) ?? primary(i))
			: primary(i);
	if (poster) item.poster = poster;
	const wide =
		i.Type === "Episode" ? (primary(i) ?? thumb(i)) : (thumb(i) ?? undefined);
	if (wide) item.wide = wide;
	const resume = toSec(i.UserData?.PlaybackPositionTicks);
	if (resume) item.resumeSec = resume;
	if (i.UserData?.Played !== undefined) item.played = i.UserData.Played;
	if (i.UserData?.UnplayedItemCount !== undefined)
		item.unplayedCount = i.UserData.UnplayedItemCount;
	if (kind === "recording" && (i.PremiereDate || i.DateCreated))
		item.airedAt = (i.PremiereDate ?? i.DateCreated)!;
	return item;
}

export const videoItems = (items: JItem[], inRecordings = false) =>
	items.flatMap((i) => {
		const v = videoItem(i, inRecordings);
		return v ? [v] : [];
	});

// ---- tv.live --------------------------------------------------------------------------------

export function programme(p: JItem): Programme | null {
	if (!p.Id || !p.ChannelId || !p.StartDate || !p.EndDate) return null;
	const out: Programme = {
		id: normaliseId(p.Id),
		channelId: normaliseId(p.ChannelId),
		title: (p.Name ?? "").slice(0, 500),
		start: p.StartDate,
		end: p.EndDate,
	};
	if (p.EpisodeTitle) out.episodeTitle = p.EpisodeTitle.slice(0, 500);
	if (p.Overview) out.overview = p.Overview.slice(0, 10_000);
	if (p.OfficialRating) out.rating = p.OfficialRating.slice(0, 50);
	const img = primary(p) ?? thumb(p);
	if (img) out.image = img;
	const flags = {
		...(p.IsMovie ? { film: true } : {}),
		...(p.IsSeries ? { series: true } : {}),
		...(p.IsNews ? { news: true } : {}),
		...(p.IsKids ? { kids: true } : {}),
		...(p.IsLive ? { live: true } : {}),
		...(p.IsRepeat ? { repeat: true } : {}),
	};
	if (Object.keys(flags).length) out.flags = flags;
	if (p.TimerId) out.timer = p.TimerId;
	if (p.SeriesTimerId) out.seriesTimer = p.SeriesTimerId;
	return out;
}

export function channel(c: JItem): Channel {
	const out: Channel = {
		id: normaliseId(c.Id),
		name: (c.Name ?? "").slice(0, 200),
	};
	if (c.ChannelNumber) out.number = c.ChannelNumber.slice(0, 20);
	const logo = primary(c);
	if (logo) out.logo = logo;
	if (c.UserData?.IsFavorite) out.favourite = true;
	return out;
}

export function timer(t: JTimer): RecordingTimer | null {
	if (!t.Id || !t.ChannelId || !t.StartDate || !t.EndDate) return null;
	if (t.Status !== "New" && t.Status !== "InProgress") return null;
	const out: RecordingTimer = {
		id: t.Id,
		channelId: normaliseId(t.ChannelId),
		title: (t.Name ?? "").slice(0, 500),
		start: t.StartDate,
		end: t.EndDate,
		state: t.Status === "InProgress" ? "recording" : "scheduled",
	};
	if (t.ProgramId) out.programmeId = normaliseId(t.ProgramId);
	const img = t.ProgramInfo ? primary(t.ProgramInfo) : undefined;
	if (img) out.image = img;
	return out;
}

export function seriesTimer(s: JSeriesTimer): SeriesRecording {
	const out: SeriesRecording = {
		id: s.Id,
		title: (s.Name ?? "").slice(0, 500),
	};
	if (s.ChannelId) out.channelId = normaliseId(s.ChannelId);
	const img =
		image(s.Id, "P", s.ImageTags?.Primary) ??
		image(s.ParentPrimaryImageItemId, "P", s.ParentPrimaryImageTag);
	if (img) out.image = img;
	return out;
}

// ---- media.library --------------------------------------------------------------------------

const MEDIA_KIND: Record<string, MediaKind> = {
	MusicArtist: "artist",
	MusicAlbum: "album",
	Audio: "track",
	Playlist: "playlist",
	AudioBook: "audiobook",
};
export const ITEM_TYPES: Record<string, string> = {
	artist: "MusicArtist",
	album: "MusicAlbum",
	track: "Audio",
	playlist: "Playlist",
	audiobook: "AudioBook",
};

export function mediaItem(i: JItem): MediaItem | null {
	const kind = MEDIA_KIND[i.Type ?? ""];
	if (!kind) return null;
	const item: MediaItem = {
		id: normaliseId(i.Id),
		kind,
		name: i.Name ?? "",
		playable: true,
	};
	const artists = i.Artists?.length
		? i.Artists
		: i.AlbumArtist
			? [i.AlbumArtist]
			: undefined;
	if (artists && kind !== "artist") item.artists = artists.slice(0, 50);
	if (i.Album) item.album = i.Album;
	const duration = toSec(i.RunTimeTicks);
	if (duration) item.durationSec = duration;
	const art = primary(i) ?? image(i.AlbumId, "P", i.AlbumPrimaryImageTag);
	if (art) item.artwork = art;
	if (i.UserData?.IsFavorite) item.favourite = true;
	return item;
}

export const mediaItems = (items: JItem[]) =>
	items.flatMap((i) => {
		const m = mediaItem(i);
		return m ? [m] : [];
	});

export function chapters(
	i: JItem,
): Array<{ title: string; startSec: number; endSec: number }> | undefined {
	const list = (i.Chapters ?? []).filter(
		(c) => typeof c.StartPositionTicks === "number",
	);
	const total = toSec(i.RunTimeTicks);
	if (list.length < 2 || !total) return undefined;
	return list.slice(0, 1000).map((c, n) => ({
		title: (c.Name ?? `${n + 1}`).slice(0, 200),
		startSec: (c.StartPositionTicks ?? 0) / TICKS_PER_SECOND,
		endSec:
			n + 1 < list.length
				? (list[n + 1]!.StartPositionTicks ?? 0) / TICKS_PER_SECOND
				: total,
	}));
}

// ---- Access schedules (docs/plugins/jellyfin.md, kids presentation) -------------------------

const DAYS = [
	"Sunday",
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday",
];

function dayMatches(rule: string | undefined, day: number): boolean {
	if (rule === "Everyday") return true;
	if (rule === "Weekday") return day >= 1 && day <= 5;
	if (rule === "Weekend") return day === 0 || day === 6;
	return rule === DAYS[day];
}

/** Local weekday (0 = Sunday) and hour of an instant in the hub's time zone. */
function localParts(
	ms: number,
	timeZone?: string,
): { day: number; hour: number } {
	const parts = new Intl.DateTimeFormat("en-GB", {
		timeZone,
		weekday: "long",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).formatToParts(new Date(ms));
	const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
	return {
		day: DAYS.indexOf(get("weekday")),
		hour: Number(get("hour")) + Number(get("minute")) / 60,
	};
}

/**
 * Whether the user may use Jellyfin now under its access schedules, and when it next may. No
 * schedules means always. Hours are in the hub's time zone, as Jellyfin's are in the server's;
 * the two are assumed to be the same.
 */
export function access(
	schedules: JAccessSchedule[] | undefined,
	now: number,
	timeZone?: string,
): { allowed: boolean; nextAllowedAt?: string } {
	if (!schedules?.length) return { allowed: true };
	const within = (ms: number) => {
		const { day, hour } = localParts(ms, timeZone);
		return schedules.some(
			(s) =>
				dayMatches(s.DayOfWeek, day) &&
				hour >= (s.StartHour ?? 0) &&
				hour < (s.EndHour ?? 24),
		);
	};
	if (within(now)) return { allowed: true };
	// The next allowed quarter hour within a week.
	const step = 15 * 60_000;
	const start = Math.ceil(now / step) * step;
	for (let t = start; t < now + 7 * 86_400_000; t += step)
		if (within(t))
			return { allowed: false, nextAllowedAt: new Date(t).toISOString() };
	return { allowed: false };
}
