/**
 * `media.library` (docs/plugins/music-assistant.md): the categories the library has, published on
 * connecting and whenever the server says the library changed, and browsing, search and recently
 * played.
 */
import {
	findAsSaid,
	MEDIA_KINDS,
	PluginError,
	type MediaItem,
	type MediaKind,
	type MediaQueries,
} from "@skyhold/sdk";
import type { Connection } from "./connection";
import { API_BASE, MA_TYPE, mediaItem, parseUri, type MaItem } from "./mapping";

const SORT: Record<string, string> = {
	name: "name",
	added: "timestamp_added_desc",
	played: "last_played_desc",
};

const KINDS: MediaKind[] = [
	"artist",
	"album",
	"track",
	"playlist",
	"radio",
	"podcast",
	"audiobook",
];

/** Music Assistant's items, as the hub's; any the hub cannot show are left out. */
const items = (value: unknown): MediaItem[] =>
	(Array.isArray(value) ? (value as MaItem[]) : [])
		.map(mediaItem)
		.filter((i): i is MediaItem => i !== null);

/** The most of a kind that it finds. */
const MAX_FOUND = 50;

/** Everything that says which song, album or book it is. */
const textOf = ({ name, artists, album }: MediaItem) =>
	[name, ...(artists ?? []), album ?? ""].join(" ");

export function createLibrary(conn: Connection) {
	async function publish(): Promise<void> {
		const ctx = conn.ctx;
		if (!ctx) return;
		const counts = await Promise.all(
			KINDS.map((k) =>
				conn.cmd<number>(`music/${API_BASE[k]}/count`, {}).catch(() => 0),
			),
		);
		ctx.publish("media.library", {
			version: 1,
			categories: KINDS.filter((_, i) => Number(counts[i]) > 0),
			features: { searchSources: true },
			updatedAt: new Date(conn.now()).toISOString(),
		});
	}

	async function list(p: MediaQueries["media.list"]["params"]) {
		const offset = Number(p.cursor ?? 0) || 0;
		const limit = p.limit ?? 50;
		const result = await conn.cmd<unknown>(
			`music/${API_BASE[p.kind]}/library_items`,
			{
				limit,
				offset,
				order_by: SORT[p.sort ?? "name"],
				...(p.favourites ? { favorite: true } : {}),
			},
		);
		const rows = items(
			Array.isArray(result) ? result : (result as { items?: unknown })?.items,
		);
		return {
			items: rows,
			...(rows.length === limit ? { next: String(offset + limit) } : {}),
		};
	}

	async function item(id: string) {
		const raw = await conn.cmd<MaItem>("music/item_by_uri", { uri: id });
		const main = mediaItem(raw);
		if (!main) throw new PluginError("not-found", "That item cannot be shown");
		const ref = parseUri(id) ?? { provider: raw.provider, itemId: raw.item_id };
		const by = {
			item_id: raw.item_id ?? ref.itemId,
			provider_instance_id_or_domain: raw.provider ?? ref.provider,
		};
		let children: MediaItem[] = [];
		switch (main.kind) {
			case "album":
				children = items(await conn.cmd("music/albums/album_tracks", by));
				break;
			case "artist":
				children = [
					...items(await conn.cmd("music/artists/artist_albums", by)),
					...items(await conn.cmd("music/artists/artist_tracks", by)),
				];
				break;
			case "playlist":
				children = items(await conn.cmd("music/playlists/playlist_tracks", by));
				break;
			case "podcast":
				children = items(await conn.cmd("music/podcasts/podcast_episodes", by));
				break;
			case "audiobook":
			case "episode":
			case "radio":
			case "track":
				// Played as itself: nothing to list.
				break;
		}
		return { item: main, children: children.slice(0, 2000) };
	}

	async function search(p: MediaQueries["media.search"]["params"]) {
		const media_types = (p.kinds ?? MEDIA_KINDS).map((k) => MA_TYPE[k]);
		// A streaming service understands "Dancing Queen by Abba"; the library only finds a text as it is
		// written, so only there are the words looked up one by one.
		const lookUp = async (search_query: string, byWord: boolean) => {
			const result = await conn.cmd<Record<string, unknown>>("music/search", {
				search_query,
				media_types,
				limit: byWord ? MAX_FOUND : Math.min(p.limit ?? 25, MAX_FOUND),
				library_only: byWord || (p.libraryOnly ?? false),
			});
			return Object.values(result ?? {}).flatMap((v) => items(v));
		};
		const all = await findAsSaid(p.text, lookUp, textOf);
		return { items: all.slice(0, 200) };
	}

	async function recent(p: MediaQueries["media.recent"]["params"]) {
		return {
			items: items(
				await conn.cmd("music/recently_played_items", {
					limit: p.limit ?? 20,
				}),
			),
		};
	}

	return { publish, list, item, search, recent };
}
