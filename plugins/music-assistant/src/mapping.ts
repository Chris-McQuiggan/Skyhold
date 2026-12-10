/**
 * Music Assistant models to the provider-neutral media schemas
 * (docs/plugins/music-assistant.md#mapping). Field names follow `music_assistant_models`.
 */
import type {
	MediaArtwork,
	MediaItem,
	MediaKind,
	MediaPlayer,
	NowPlayingItem,
	RepeatMode,
} from "@skyhold/sdk";

export interface MaImage {
	type?: string;
	path?: string;
	provider?: string;
	proxy_id?: string | null;
}

export interface MaItem {
	item_id: string;
	provider: string;
	name: string;
	uri?: string | null;
	media_type: string;
	is_playable?: boolean;
	favorite?: boolean | null;
	duration?: number | null;
	artists?: Array<{ name: string }> | null;
	album?: { name: string } | null;
	image?: MaImage | null;
	metadata?: { images?: MaImage[] | null } | null;
	available?: boolean;
}

export interface MaPlayerMedia {
	uri?: string;
	title?: string | null;
	artist?: string | null;
	album?: string | null;
	image_url?: string | null;
	duration?: number | null;
	queue_id?: string | null;
}

export interface MaPlayer {
	player_id: string;
	name: string;
	type: string;
	available: boolean;
	enabled?: boolean;
	hide_in_ui?: boolean;
	playback_state: string;
	elapsed_time?: number | null;
	elapsed_time_last_updated?: number | null;
	volume_level?: number | null;
	volume_muted?: boolean | null;
	group_members?: string[] | null;
	synced_to?: string | null;
	active_group?: string | null;
	/** The source playing: a queue id when Music Assistant's own queue plays (2.10). */
	active_source?: string | null;
	current_media?: MaPlayerMedia | null;
	group_volume?: number | null;
	/** How it can play: "native", or the id of a protocol player (for DLNA, the UDN). */
	output_protocols?: Array<{
		output_protocol_id?: string;
		protocol_domain?: string;
	}> | null;
}

export interface MaQueue {
	queue_id: string;
	shuffle_enabled?: boolean;
	repeat_mode?: string;
	elapsed_time?: number;
	elapsed_time_last_updated?: number;
	state?: string;
	current_index?: number | null;
	/** How many items the queue holds. */
	items?: number;
	next_item?: unknown;
	current_item?: {
		queue_item_id: string;
		name: string;
		duration?: number | null;
		media_item?: MaItem | null;
		image?: MaImage | null;
	} | null;
}

const KIND: Record<string, MediaKind> = {
	artist: "artist",
	album: "album",
	track: "track",
	playlist: "playlist",
	radio: "radio",
	podcast: "podcast",
	podcast_episode: "episode",
	audiobook: "audiobook",
};
export const API_BASE: Record<MediaKind, string> = {
	artist: "artists",
	album: "albums",
	track: "tracks",
	playlist: "playlists",
	radio: "radios",
	podcast: "podcasts",
	episode: "podcasts",
	audiobook: "audiobooks",
};
export const MA_TYPE: Record<MediaKind, string> = {
	artist: "artist",
	album: "album",
	track: "track",
	playlist: "playlist",
	radio: "radio",
	podcast: "podcast",
	episode: "podcast_episode",
	audiobook: "audiobook",
};

/** Image proxy sizes for the artwork refs (small, screen, full). */
export const ART_SIZE = { small: 160, screen: 512, full: 1024 } as const;

/** Proxy ids are opaque: encode them so refs stay within the media-ref alphabet. */
export function artworkRefs(
	proxyId: string | null | undefined,
): MediaArtwork | undefined {
	if (!proxyId) return undefined;
	const enc = `a${Buffer.from(proxyId, "utf8").toString("base64url")}`;
	if (enc.length > 240) return undefined;
	return {
		small: `${enc}:small`,
		screen: `${enc}:screen`,
		full: `${enc}:full`,
	};
}

export function parseArtRef(
	ref: string,
): { proxyId: string; size: number } | null {
	const m = /^a([A-Za-z0-9_-]+):(small|screen|full)$/.exec(ref);
	if (!m) return null;
	return {
		proxyId: Buffer.from(m[1]!, "base64url").toString("utf8"),
		size: ART_SIZE[m[2] as keyof typeof ART_SIZE],
	};
}

/** The proxy id inside an `image_url` that points at `/imageproxy/<id>`. */
export function proxyIdFromUrl(
	url: string | null | undefined,
): string | undefined {
	const m = /\/imageproxy\/([^/?#]+)/.exec(url ?? "");
	return m ? decodeURIComponent(m[1]!) : undefined;
}

function imageOf(i: MaItem): MaImage | undefined {
	return (
		i.image ??
		i.metadata?.images?.find((im) => im.type === "thumb") ??
		i.metadata?.images?.[0] ??
		undefined
	);
}

export function mediaItem(i: MaItem): MediaItem | null {
	const kind = KIND[i.media_type];
	if (!kind || !i.uri) return null;
	const art = artworkRefs(imageOf(i)?.proxy_id);
	const artists = (i.artists ?? []).map((a) => a.name).filter(Boolean);
	return {
		id: i.uri,
		kind,
		name: i.name ?? "",
		...(artists.length ? { artists: artists.slice(0, 20) } : {}),
		...(i.album?.name ? { album: i.album.name } : {}),
		...(i.duration && i.duration > 0 ? { durationSec: i.duration } : {}),
		...(art ? { artwork: art } : {}),
		playable: i.is_playable !== false && i.available !== false,
		...(i.favorite ? { favourite: true } : {}),
	};
}

/** `library://album/12` → provider `library`, item id `12`. */
export function parseUri(
	uri: string,
): { provider: string; type: string; itemId: string } | null {
	const m = /^([^:]+):\/\/([^/]+)\/(.+)$/.exec(uri);
	return m ? { provider: m[1]!, type: m[2]!, itemId: m[3]! } : null;
}

const STATE: Record<string, MediaPlayer["state"]> = {
	playing: "playing",
	paused: "paused",
};
const REPEAT: Record<string, RepeatMode> = {
	off: "off",
	one: "one",
	all: "all",
};

export interface PlayerOptions {
	hubPlayer?: string;
	roomPlayer?: string;
	maxVolume?: Record<string, number>;
}

/**
 * The queue the player is playing from. Music Assistant 2.10 leaves `current_media.queue_id`
 * empty and names the queue as `active_source`; null when neither says.
 */
export function sourceQueueId(p: MaPlayer): string | null {
	return p.current_media?.queue_id ?? p.active_source ?? null;
}

export function mediaPlayer(
	p: MaPlayer,
	queue: MaQueue | undefined,
	options: PlayerOptions,
): MediaPlayer {
	const media = p.current_media;
	const queueItem = queue?.current_item;
	const art = artworkRefs(
		queueItem?.image?.proxy_id ?? proxyIdFromUrl(media?.image_url),
	);
	const title = media?.title ?? queueItem?.name;
	const duration = media?.duration ?? queueItem?.duration;
	const item: NowPlayingItem | undefined = title
		? {
				title,
				...(media?.artist ? { artists: [media.artist] } : {}),
				...(media?.album ? { album: media.album } : {}),
				...(art ? { artwork: art } : {}),
				// A stream with no length (radio) can report a negative one.
				...(typeof duration === "number" && duration > 0
					? { durationSec: duration }
					: {}),
			}
		: undefined;
	const group = p.type === "group";
	const hub = options.hubPlayer === p.player_id;
	const elapsed = queue?.elapsed_time ?? p.elapsed_time;
	const at = queue?.elapsed_time_last_updated ?? p.elapsed_time_last_updated;
	const volume = group ? (p.group_volume ?? p.volume_level) : p.volume_level;
	const activeGroup = p.active_group ?? p.synced_to ?? undefined;
	const max = options.maxVolume?.[p.player_id];
	// Skipping and seeking act on the Music Assistant queue; a player showing another source
	// (for example a cast from a phone) has none it controls.
	const source = sourceQueueId(p);
	const queued =
		!!queue && !!queueItem && (source === null || source === queue.queue_id);
	// Stricter than `queued`: a queue left over from before another source took the player does
	// not count, so the player must name it and the queue itself must be in use.
	const ownSource =
		!!queue &&
		!!queueItem &&
		source === queue.queue_id &&
		queue.state !== "idle";
	const index = queue?.current_index ?? null;
	const controls = {
		next:
			queued &&
			(!!queue.next_item ||
				(index !== null && (queue.items ?? 0) > index + 1) ||
				queue.repeat_mode === "all"),
		previous: queued,
		seek: queued && !!item?.durationSec,
	};
	return {
		id: p.player_id,
		name: p.name,
		type: hub ? "hub" : group ? "group" : "speaker",
		available: p.available,
		...(!p.available
			? { unavailableReason: "Not available in Music Assistant" }
			: {}),
		state: STATE[p.playback_state] ?? "idle",
		...(item ? { item } : {}),
		...(typeof elapsed === "number"
			? { positionSec: Math.max(0, elapsed) }
			: {}),
		...(typeof at === "number" ? { positionAt: Math.round(at * 1000) } : {}),
		...(typeof volume === "number"
			? { volume: Math.min(100, Math.max(0, volume)) }
			: {}),
		...(typeof p.volume_muted === "boolean" ? { muted: p.volume_muted } : {}),
		...(typeof queue?.shuffle_enabled === "boolean"
			? { shuffle: queue.shuffle_enabled }
			: {}),
		...(queue?.repeat_mode && REPEAT[queue.repeat_mode]
			? { repeat: REPEAT[queue.repeat_mode] }
			: {}),
		...(group && p.group_members?.length ? { members: p.group_members } : {}),
		...(activeGroup && activeGroup !== p.player_id ? { activeGroup } : {}),
		...(hub ? { hub: true } : {}),
		...(options.roomPlayer === p.player_id ? { room: true } : {}),
		...(typeof max === "number" ? { maxVolume: max } : {}),
		...(media || queueItem ? { controls } : {}),
		...(ownSource ? { ownSource } : {}),
	};
}
