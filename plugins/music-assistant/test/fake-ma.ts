/**
 * A fake Music Assistant server for tests: a socket factory speaking the WebSocket protocol of
 * the 2.10 server (server_info, auth, commands with partial results, events), with in-memory
 * players, queues and library items shaped like `music_assistant_models`. No real tokens.
 */
import type { SocketLike } from "../src/client";
import type { MaItem, MaPlayer, MaQueue } from "../src/mapping";

export const TOKEN = "test-token-not-real";
export const BASE = "http://music.test:8095";

export function fixtures() {
	const album: MaItem = {
		item_id: "12",
		provider: "library",
		name: "Blue",
		uri: "library://album/12",
		media_type: "album",
		artists: [{ name: "Joni" }],
		image: {
			type: "thumb",
			path: "x",
			provider: "library",
			proxy_id: "abc123",
		},
	};
	const tracks: MaItem[] = [1, 2, 3].map((n) => ({
		item_id: String(100 + n),
		provider: "library",
		name: `Track ${n}`,
		uri: `library://track/${100 + n}`,
		media_type: "track",
		duration: 200 + n,
		artists: [{ name: "Joni" }],
		album: { name: "Blue" },
	}));
	const players: MaPlayer[] = [
		{
			player_id: "hub_dlna",
			name: "Kitchen hub",
			type: "player",
			available: true,
			playback_state: "playing",
			volume_level: 30,
			active_group: "downstairs",
		},
		{
			player_id: "kitchen",
			name: "Kitchen speaker",
			type: "player",
			available: true,
			playback_state: "playing",
			volume_level: 40,
			synced_to: "downstairs",
		},
		{
			player_id: "downstairs",
			name: "Downstairs",
			type: "group",
			available: true,
			playback_state: "playing",
			group_members: ["hub_dlna", "kitchen"],
			group_volume: 35,
			elapsed_time: 42,
			elapsed_time_last_updated: 1795400000,
			current_media: {
				uri: "library://track/101",
				title: "Track 1",
				artist: "Joni",
				album: "Blue",
				image_url: "http://music.test:8095/imageproxy/abc123?size=512",
				duration: 201,
				// As 2.10.13 sends it: no queue id here, the queue named as the active source.
				queue_id: null,
			},
			active_source: "downstairs",
		},
		{
			player_id: "bedroom",
			name: "Bedroom",
			type: "player",
			available: false,
			playback_state: "idle",
		},
	];
	const queues: MaQueue[] = [
		{
			queue_id: "downstairs",
			shuffle_enabled: false,
			repeat_mode: "all",
			elapsed_time: 42,
			elapsed_time_last_updated: 1795400000,
			current_index: 0,
			current_item: {
				queue_item_id: "q1",
				name: "Track 1",
				duration: 201,
				image: { proxy_id: "abc123" },
			},
		},
	];
	return { album, tracks, players, queues };
}

export interface FakeMa {
	socket: (url: string) => SocketLike;
	data: ReturnType<typeof fixtures>;
	schema: number;
	commands: Array<{ command: string; args: Record<string, unknown> }>;
	urls: string[];
	/** Push an event to every open socket. */
	emit(event: string, objectId: string | undefined, data: unknown): void;
	/** Close every open socket from the server side. */
	drop(): void;
	refuse: boolean;
	/** The token it accepts. */
	token: string;
	/** The open sockets stop answering but stay open, as a hung connection; new ones work. */
	hang(): void;
}

export function fakeMa(): FakeMa {
	const open = new Set<SocketLike & { deliver(m: unknown): void }>();
	const hung = new Set<SocketLike>();
	const fake: FakeMa = {
		data: fixtures(),
		schema: 65,
		commands: [],
		urls: [],
		refuse: false,
		token: TOKEN,
		hang: () => {
			for (const s of open) hung.add(s);
		},
		emit: (event, object_id, data) => {
			for (const s of open) s.deliver({ event, object_id, data });
		},
		drop: () => {
			for (const s of [...open]) s.close();
		},
		socket: (url) => {
			fake.urls.push(url);
			let authed = false;
			const s: SocketLike & { deliver(m: unknown): void } = {
				onopen: null,
				onmessage: null,
				onclose: null,
				onerror: null,
				deliver: (m) =>
					queueMicrotask(() => s.onmessage?.({ data: JSON.stringify(m) })),
				close: () => {
					if (!open.delete(s)) return;
					queueMicrotask(() => s.onclose?.());
				},
				send: (raw) => {
					if (hung.has(s)) return;
					const { message_id, command, args } = JSON.parse(raw) as {
						message_id: string;
						command: string;
						args: Record<string, unknown>;
					};
					fake.commands.push({ command, args });
					const reply = (result: unknown) =>
						s.deliver({ message_id, result, partial: false });
					const error = (code: number, details: string) =>
						s.deliver({ message_id, error_code: code, details });
					if (command === "auth")
						return args.token === fake.token
							? ((authed = true), reply({ user: "hub" }))
							: error(20, "Invalid token");
					if (!authed) return error(20, "Not authenticated");
					const { album, tracks, players, queues } = fake.data;
					switch (command) {
						case "players/all":
							return reply(players);
						case "player_queues/all":
							// A long list arrives in parts.
							s.deliver({
								message_id,
								result: queues.slice(0, 1),
								partial: true,
							});
							return reply(queues.slice(1));
						case "player_queues/get_active_queue":
							return reply(
								args.player_id === "kitchen" ||
									args.player_id === "hub_dlna" ||
									args.player_id === "downstairs"
									? queues[0]
									: null,
							);
						case "music/albums/count":
						case "music/tracks/count":
							return reply(command.includes("albums") ? 1 : 3);
						case "music/albums/library_items":
							return reply([album]);
						case "music/item_by_uri":
							return reply(
								args.uri === album.uri
									? album
									: tracks.find((t) => t.uri === args.uri),
							);
						case "music/albums/album_tracks":
							return reply(tracks);
						case "music/search": {
							// It finds a text as it is written, in a name or in an artist's.
							const text = String(args.search_query).toLowerCase();
							const has = (i: MaItem) =>
								[i, ...(i.artists ?? [])].some(({ name }) =>
									name?.toLowerCase().includes(text),
								);
							return reply({
								albums: [album].filter(has),
								tracks: tracks.filter(has),
								artists: [],
							});
						}
						case "music/recently_played_items":
							return reply(tracks.slice(0, 2));
						case "player_queues/items":
							return reply(
								tracks.map((t, i) => ({
									queue_item_id: `q${i + 1}`,
									name: t.name,
									media_item: t,
								})),
							);
						default:
							if (/\/count$/.test(command)) return reply(0);
							if (fake.refuse) return error(999, "Refused");
							return reply(null);
					}
				},
			};
			open.add(s);
			s.deliver({
				server_id: "x",
				server_version: fake.schema >= 65 ? "2.10.13" : "2.8.0",
				schema_version: fake.schema,
				min_supported_schema_version: 28,
				onboard_done: true,
			});
			return s;
		},
	};
	return fake;
}
