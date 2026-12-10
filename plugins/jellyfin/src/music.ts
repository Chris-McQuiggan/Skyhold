/**
 * `media.library` (D6): music and audiobooks for the hub player, while the instance's `music`
 * setting is on. An audiobook picks up where Jellyfin left it.
 */
import {
	PluginError,
	type MediaKind,
	type MediaQueries,
	type QueryHandler,
} from "@skyhold/sdk";
import type { JellyfinApi } from "./api";
import type { Connection } from "./connection";
import {
	chapters,
	ITEM_TYPES,
	mediaItem,
	mediaItems,
	normaliseId,
	toSec,
	type JItem,
	type JQueryResult,
} from "./mapping";
import type { Playback } from "./playback";

const MUSIC_FIELDS = "Chapters,RunTimeTicks,DateCreated";

type Query<K extends keyof MediaQueries> = (
	p: MediaQueries[K]["params"],
) => Promise<MediaQueries[K]["result"]>;

/** A query handler for the plugin definition; the core has checked the parameters. */
const answer =
	<K extends keyof MediaQueries>(fn: Query<K>): QueryHandler =>
	(p) =>
		fn(p as MediaQueries[K]["params"]);

/** The `media.*` query handlers, by query id. */
export function createMusic(
	conn: Connection,
	playback: () => Playback,
): Record<string, QueryHandler> {
	const musicOn = () => {
		if (!conn.s.music)
			throw new PluginError("not-supported", "Music is off for this instance");
	};

	const list: Query<"media.list"> = async (p) => {
		musicOn();
		const type = ITEM_TYPES[p.kind];
		if (!type) return { items: [] };
		const start = p.cursor ? Number(p.cursor) || 0 : 0;
		const limit = p.limit ?? 60;
		return conn.call("Listing music", async (a) => {
			const r = await a.get<JQueryResult>("/Items", {
				userId: conn.userId(),
				recursive: true,
				includeItemTypes: type,
				...(p.kind === "playlist" ? { mediaTypes: "Audio" } : {}),
				sortBy:
					p.sort === "added"
						? "DateCreated,SortName"
						: p.sort === "played"
							? "DatePlayed,SortName"
							: "SortName",
				sortOrder: p.sort && p.sort !== "name" ? "Descending" : "Ascending",
				...(p.favourites ? { isFavorite: true } : {}),
				startIndex: start,
				limit,
				fields: MUSIC_FIELDS,
				enableUserData: true,
				enableTotalRecordCount: true,
				imageTypeLimit: 1,
			});
			const items = mediaItems(r.Items ?? []);
			const total = r.TotalRecordCount ?? items.length;
			return {
				items,
				total,
				...(start + limit < total ? { next: String(start + limit) } : {}),
			};
		});
	};

	/** An artist's albums, an album's or playlist's tracks; empty for a track or book. */
	async function children(
		a: JellyfinApi,
		raw: JItem,
		limit = 2000,
	): Promise<JItem[]> {
		const id = normaliseId(raw.Id);
		const userId = conn.userId();
		switch (raw.Type) {
			case "MusicArtist":
				return (
					await a.get<JQueryResult>("/Items", {
						userId,
						recursive: true,
						includeItemTypes: "MusicAlbum",
						albumArtistIds: id,
						sortBy: "ProductionYear,SortName",
						sortOrder: "Descending",
						limit,
						enableUserData: true,
					})
				).Items;
			case "MusicAlbum":
				return (
					await a.get<JQueryResult>("/Items", {
						userId,
						parentId: id,
						includeItemTypes: "Audio",
						sortBy: "ParentIndexNumber,IndexNumber,SortName",
						limit,
						fields: MUSIC_FIELDS,
						enableUserData: true,
					})
				).Items;
			case "Playlist":
				return (
					await a.get<JQueryResult>("/Items", {
						userId,
						parentId: id,
						limit,
						fields: MUSIC_FIELDS,
						enableUserData: true,
					})
				).Items;
			default:
				return [];
		}
	}

	const item: Query<"media.item"> = async (p) => {
		musicOn();
		return conn.call("Reading music", async (a) => {
			const raw = await a.get<JItem>(`/Items/${normaliseId(p.id)}`, {
				userId: conn.userId(),
			});
			const m = mediaItem(raw);
			if (!m) throw new PluginError("not-found", "Not music");
			return { item: m, children: mediaItems(await children(a, raw)) };
		});
	};

	const tracks: Query<"media.tracks"> = async (p) => {
		musicOn();
		return conn.call("Listing tracks", async (a) => {
			const raw = await a.get<JItem>(`/Items/${normaliseId(p.id)}`, {
				userId: conn.userId(),
			});
			let entries: JItem[];
			if (raw.Type === "Audio" || raw.Type === "AudioBook") entries = [raw];
			else if (raw.Type === "MusicArtist")
				entries = (
					await a.get<JQueryResult>("/Items", {
						userId: conn.userId(),
						recursive: true,
						includeItemTypes: "Audio",
						artistIds: normaliseId(raw.Id),
						sortBy: "Album,ParentIndexNumber,IndexNumber",
						limit: p.limit ?? 2000,
						fields: MUSIC_FIELDS,
					})
				).Items;
			else entries = await children(a, raw, p.limit ?? 2000);
			return {
				items: entries.flatMap((i) => {
					const m = mediaItem(i);
					if (!m || (m.kind !== "track" && m.kind !== "audiobook")) return [];
					const c = m.kind === "audiobook" ? chapters(i) : undefined;
					return [{ ...m, ...(c ? { chapters: c } : {}) }];
				}),
			};
		});
	};

	const search: Query<"media.search"> = async (p) => {
		musicOn();
		const types = (
			p.kinds ??
			(["artist", "album", "track", "playlist", "audiobook"] as MediaKind[])
		)
			.map((k) => ITEM_TYPES[k])
			.filter(Boolean);
		return conn.call("Searching music", async (a) => {
			const r = await a.get<JQueryResult>("/Items", {
				userId: conn.userId(),
				searchTerm: p.text.trim(),
				recursive: true,
				includeItemTypes: types.join(","),
				limit: p.limit ?? 40,
				enableUserData: true,
				imageTypeLimit: 1,
			});
			return { items: mediaItems(r.Items ?? []) };
		});
	};

	const recent: Query<"media.recent"> = async (p) => {
		musicOn();
		return conn.call("Reading recent music", async (a) => {
			const r = await a.get<JQueryResult>("/Items", {
				userId: conn.userId(),
				recursive: true,
				includeItemTypes: "MusicAlbum,Playlist,AudioBook",
				sortBy: "DatePlayed",
				sortOrder: "Descending",
				filters: "IsPlayed",
				limit: p.limit ?? 20,
				// Counting every match is slow on a big library, and unused here.
				enableTotalRecordCount: false,
				enableUserData: true,
				imageTypeLimit: 1,
			});
			return { items: mediaItems(r.Items ?? []) };
		});
	};

	const play: Query<"media.playback"> = async (p) => {
		musicOn();
		const id = normaliseId(p.id);
		let start = p.startSec ?? 0;
		// An audiobook picks up where Jellyfin left it, on the first stream of a session.
		if (p.startSec === undefined && !playback().session(id)) {
			const raw = await conn.call("Reading an item", (a) =>
				a.get<JItem>(`/Items/${id}`, { userId: conn.userId() }),
			);
			if (raw.Type === "AudioBook")
				start = toSec(raw.UserData?.PlaybackPositionTicks) ?? 0;
		}
		return conn.call("Starting audio", () => playback().audio(id, start));
	};

	return {
		"media.list": answer(list),
		"media.item": answer(item),
		"media.search": answer(search),
		"media.recent": answer(recent),
		"media.playback": answer(play),
		"media.tracks": answer(tracks),
	};
}
