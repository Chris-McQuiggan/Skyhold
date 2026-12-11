import { describe, expect, it, vi } from "vitest";
import type { Connection } from "../src/connection";
import type { JItem } from "../src/mapping";
import { createMusic } from "../src/music";
import type { Playback } from "../src/playback";

const ID = (n: number) => n.toString(16).padStart(32, "0");
const item = (n: number, Type: string, over: Partial<JItem> = {}): JItem =>
	({ Id: ID(n), Name: `${Type} ${n}`, Type, ...over }) as JItem;

/** What the queries answer, loosely: each test reads its own part. */
type Answer = {
	items: Array<{ kind: string; chapters?: unknown }>;
	item?: { kind: string };
	children?: unknown[];
	total?: number;
	next?: string;
};

/** A fake Jellyfin: `/Items/<id>` from `items`, `/Items` lists from `list(query)`. */
function setup(options: { music?: boolean } = {}) {
	const items = new Map<string, JItem>([
		[ID(1), item(1, "MusicArtist")],
		[ID(2), item(2, "MusicAlbum", { AlbumArtist: "Band" })],
		[ID(3), item(3, "Playlist")],
		[ID(4), item(4, "Audio", { RunTimeTicks: 1_800_000_000, Album: "A" })],
		[
			ID(5),
			item(5, "AudioBook", {
				UserData: { PlaybackPositionTicks: 600_000_000 },
				Chapters: [
					{ Name: "One", StartPositionTicks: 0 },
					{ Name: "Two", StartPositionTicks: 18_000_000_000 },
				],
				RunTimeTicks: 36_000_000_000,
			} as never),
		],
		[ID(6), item(6, "Movie")],
	]);
	const queries: Array<Record<string, unknown>> = [];
	let listed: JItem[] = [item(4, "Audio"), item(7, "Folder")];
	let total: number | undefined = 3;
	const api = {
		get: async (path: string, q: Record<string, unknown>) => {
			if (path === "/Items") {
				queries.push(q);
				return { Items: listed, TotalRecordCount: total };
			}
			return items.get(path.split("/").at(-1)!)!;
		},
	};
	const session = vi.fn((_id: string) => undefined as unknown);
	const audio = vi.fn(async (id: string, start: number) => ({ id, start }));
	const conn = {
		s: { music: options.music ?? true },
		userId: () => "u1",
		call: (_what: string, fn: (a: unknown) => Promise<unknown>) => fn(api),
	} as unknown as Connection;
	const q = createMusic(
		conn,
		() => ({ session, audio }) as unknown as Playback,
	);
	const run = (name: string, p: unknown) =>
		q[name]!(p, {} as never) as Promise<Answer>;
	return {
		run,
		queries,
		session,
		audio,
		setList: (l: JItem[], t?: number) => {
			listed = l;
			total = t;
		},
	};
}

describe("Jellyfin music and audiobooks", () => {
	it("refuses every query while music is off", async () => {
		const s = setup({ music: false });
		for (const name of [
			"media.list",
			"media.item",
			"media.search",
			"media.recent",
			"media.playback",
			"media.tracks",
		])
			await expect(
				s.run(name, { id: ID(4), kind: "album", text: "x" }),
			).rejects.toThrow("Music is off");
	});

	it("lists a kind in pages, sorted as asked, only music", async () => {
		const s = setup();
		const r = await s.run("media.list", {
			kind: "playlist",
			sort: "added",
			favourites: true,
			limit: 1,
		});
		expect(r).toMatchObject({ total: 3, next: "1" });
		expect(r.items.map((i: { kind: string }) => i.kind)).toEqual(["track"]);
		expect(s.queries[0]).toMatchObject({
			includeItemTypes: "Playlist",
			mediaTypes: "Audio",
			sortBy: "DateCreated,SortName",
			sortOrder: "Descending",
			isFavorite: true,
			startIndex: 0,
			limit: 1,
		});
		s.setList([item(4, "Audio")]);
		const last = await s.run("media.list", {
			kind: "album",
			sort: "played",
			cursor: "2",
		});
		expect(last.next).toBeUndefined();
		expect(last.total).toBe(1);
		expect(s.queries[1]).toMatchObject({
			sortBy: "DatePlayed,SortName",
			startIndex: 2,
		});
		await s.run("media.list", { kind: "artist", sort: "name" });
		expect(s.queries[2]).toMatchObject({
			sortBy: "SortName",
			sortOrder: "Ascending",
		});
		expect(await s.run("media.list", { kind: "podcast" })).toEqual({
			items: [],
		});
	});

	it("opens an artist, album or playlist with what is in it", async () => {
		const s = setup();
		const artist = await s.run("media.item", { id: ID(1) });
		expect(artist.item).toMatchObject({ kind: "artist" });
		expect(s.queries[0]).toMatchObject({
			includeItemTypes: "MusicAlbum",
			albumArtistIds: ID(1),
		});
		await s.run("media.item", { id: ID(2) });
		expect(s.queries[1]).toMatchObject({
			parentId: ID(2),
			includeItemTypes: "Audio",
		});
		await s.run("media.item", { id: ID(3) });
		expect(s.queries[2]).toMatchObject({ parentId: ID(3) });
		const track = await s.run("media.item", { id: ID(4) });
		expect(track.children).toEqual([]);
		await expect(s.run("media.item", { id: ID(6) })).rejects.toThrow(
			"Not music",
		);
	});

	it("lists the tracks to play, with an audiobook's chapters", async () => {
		const s = setup();
		const one = await s.run("media.tracks", { id: ID(4) });
		expect(one.items).toEqual([
			expect.objectContaining({ kind: "track", durationSec: 180 }),
		]);
		const book = await s.run("media.tracks", { id: ID(5) });
		expect(book.items[0]!.chapters).toEqual([
			{ title: "One", startSec: 0, endSec: 1800 },
			{ title: "Two", startSec: 1800, endSec: 3600 },
		]);
		s.setList([item(4, "Audio"), item(2, "MusicAlbum")]);
		const artist = await s.run("media.tracks", { id: ID(1), limit: 5 });
		expect(artist.items).toHaveLength(1);
		expect(s.queries.at(-1)).toMatchObject({ artistIds: ID(1), limit: 5 });
		await s.run("media.tracks", { id: ID(2) });
		expect(s.queries.at(-1)).toMatchObject({ parentId: ID(2) });
	});

	it("searches all music kinds or those asked, and lists what was played", async () => {
		const s = setup();
		await s.run("media.search", { text: "  blue " });
		expect(s.queries[0]).toMatchObject({
			searchTerm: "blue",
			includeItemTypes: "MusicArtist,MusicAlbum,Audio,Playlist,AudioBook",
			limit: 40,
		});
		await s.run("media.search", {
			text: "x",
			kinds: ["album", "nope"],
			limit: 3,
		});
		expect(s.queries[1]).toMatchObject({
			includeItemTypes: "MusicAlbum",
			limit: 3,
		});
		await s.run("media.recent", {});
		expect(s.queries[2]).toMatchObject({ filters: "IsPlayed", limit: 20 });
	});

	it("starts an audiobook where Jellyfin left it, and music from the start", async () => {
		const s = setup();
		expect(await s.run("media.playback", { id: ID(5) })).toEqual({
			id: ID(5),
			start: 60,
		});
		expect(await s.run("media.playback", { id: ID(4) })).toEqual({
			id: ID(4),
			start: 0,
		});
		expect(await s.run("media.playback", { id: ID(5), startSec: 5 })).toEqual({
			id: ID(5),
			start: 5,
		});
		// Within a session, the stream follows the session, not Jellyfin's position.
		s.session.mockReturnValueOnce({});
		expect(await s.run("media.playback", { id: ID(5) })).toEqual({
			id: ID(5),
			start: 0,
		});
	});
});
