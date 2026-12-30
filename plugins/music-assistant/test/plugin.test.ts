import {
	createCore,
	inProcessLauncher,
	type Core,
	type NowPlaying,
} from "@skyhold/core";
import type { MediaLibraryState, MediaPlayersState } from "@skyhold/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { tokenExpiry } from "../src/client";
import { createMusicAssistantPlugin } from "../src/plugin";
import { BASE, fakeMa, TOKEN, type FakeMa } from "./fake-ma";

let cleanup: Array<() => void> = [];
afterEach(() => {
	cleanup.forEach((f) => f());
	cleanup = [];
});
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const ui = { channel: "ui", source: "ui" } as const;
const mqtt = { channel: "mqtt", source: "mqtt:x" } as const;

async function start(
	options: {
		token?: string;
		fake?: FakeMa;
		settings?: Record<string, unknown>;
	} = {},
) {
	const fake = options.fake ?? fakeMa();
	const fetched: string[] = [];
	const core = createCore({
		logSink: () => {},
		pluginLauncher: inProcessLauncher(
			{
				"music-assistant": () =>
					createMusicAssistantPlugin({
						socket: fake.socket,
						backoff: () => 10,
						cache: false,
						keepAlive: { everyMs: 40, timeoutMs: 40 },
						fetch: (async (url: string | URL) => {
							fetched.push(String(url));
							return new Response(new Uint8Array([0xff, 0xd8, 1]), {
								headers: { "content-type": "image/jpeg" },
							});
						}) as typeof fetch,
					}),
			},
			{ media: true },
		),
	});
	core.start();
	core.plugins.add({
		instanceId: "ma",
		pluginId: "music-assistant",
		entry: "in-process",
		settings: {
			url: BASE,
			hubPlayer: "hub_dlna",
			roomPlayer: "kitchen",
			allowedPlayers: ["hub_dlna", "kitchen", "bedroom"],
			maxVolume: { kitchen: 50 },
			...options.settings,
		},
		credentials: { token: options.token ?? TOKEN },
		grants: [],
		dataDir: "",
	});
	cleanup.push(() => core.stop());
	await settle();
	return { core, fake, fetched };
}

const players = (core: Core) =>
	(
		core.state.get("plugins.capabilities.media.players") as {
			data: MediaPlayersState;
		}
	).data.players;

describe("Music Assistant plugin: connection", () => {
	it("authenticates with the auth command and publishes players and categories", async () => {
		const { core, fake } = await start();
		expect(fake.urls).toEqual(["ws://music.test:8095/ws"]);
		expect(fake.commands[0]).toEqual({
			command: "auth",
			args: { token: TOKEN },
		});
		expect(core.state.get("plugins.instances.ma.status")).toBe("ok");
		expect(players(core).map((p) => [p.id, p.type])).toEqual([
			["ma/hub_dlna", "hub"],
			["ma/kitchen", "speaker"],
			["ma/downstairs", "group"],
			["ma/bedroom", "speaker"],
		]);
		const group = players(core).find((p) => p.id === "ma/downstairs")!;
		expect(group).toMatchObject({
			state: "playing",
			members: ["ma/hub_dlna", "ma/kitchen"],
			volume: 35,
			repeat: "all",
			shuffle: false,
			positionSec: 42,
			item: { title: "Track 1", artists: ["Joni"], durationSec: 201 },
			// Its own queue, repeating: every control is available.
			controls: { next: true, previous: true, seek: true },
			ownSource: true,
		});
		expect(group.item!.artwork!.screen).toMatch(/^\/_media\/ma\/a.+:screen$/);
		expect(players(core).find((p) => p.id === "ma/kitchen")).toMatchObject({
			room: true,
			activeGroup: "ma/downstairs",
			maxVolume: 50,
		});
		const library = (
			core.state.get("plugins.capabilities.media.library") as {
				data: MediaLibraryState;
			}
		).data;
		expect(library.categories).toEqual(["album", "track"]);
	});

	it.each([
		["another source", "spotify", "playing"],
		["no source named", null, "playing"],
		["a queue left over from before", "downstairs", "idle"],
	])("does not claim what plays from %s", async (_, source, state) => {
		const fake = fakeMa();
		fake.data.players.find((p) => p.player_id === "downstairs")!.active_source =
			source;
		fake.data.queues[0]!.state = state;
		const { core } = await start({ fake });
		const group = players(core).find((p) => p.id === "ma/downstairs")!;
		expect(group.state).toBe("playing");
		expect(group.ownSource).toBeUndefined();
	});

	it("reports down for a rejected token or an old server", async () => {
		const a = await start({ token: "wrong" });
		expect(a.core.state.get("plugins.instances.ma")).toMatchObject({
			status: "down",
			reason: "Music Assistant rejected the access token",
		});
		const old = fakeMa();
		old.schema = 60;
		const b = await start({ fake: old });
		expect(b.core.state.get("plugins.instances.ma.reason")).toContain(
			"2.10.13",
		);
	});

	it("reconnects after the server drops the connection", async () => {
		const { core, fake } = await start();
		fake.drop();
		await settle(80);
		expect(fake.urls).toHaveLength(2);
		expect(core.state.get("plugins.instances.ma.status")).toBe("ok");
	});

	it("reconnects when the server stops answering but keeps the connection open", async () => {
		const { core, fake } = await start();
		fake.hang();
		await settle(200);
		// The quiet connection was given up and replaced.
		expect(fake.urls).toHaveLength(2);
		expect(core.state.get("plugins.instances.ma.status")).toBe("ok");
	});

	it("follows player events", async () => {
		const { core, fake } = await start();
		fake.emit("player_updated", "kitchen", {
			...fake.data.players[1],
			synced_to: null,
			playback_state: "paused",
		});
		await settle();
		expect(players(core).find((p) => p.id === "ma/kitchen")).not.toHaveProperty(
			"activeGroup",
		);
	});

	it("shows a stream that reports a negative length, without its length", async () => {
		const { core, fake } = await start();
		const group = fake.data.players[2] as { current_media: object };
		fake.emit("player_updated", "downstairs", {
			...group,
			current_media: { ...group.current_media, title: "Radio", duration: -1 },
		});
		await settle();
		const item = players(core).find((p) => p.id === "ma/downstairs")!.item!;
		expect(item.title).toBe("Radio");
		expect(item).not.toHaveProperty("durationSec");
	});

	it("does not republish players for events that change nothing it shows", async () => {
		const { core, fake } = await start();
		let sent = 0;
		const off = core.state.subscribe(
			"plugins.capabilities.media.players",
			() => sent++,
			{ immediate: false },
		);
		// A player the hub does not show, updated many times.
		const hidden = { ...fake.data.players[1]!, player_id: "garage" };
		for (let i = 0; i < 50; i++) fake.emit("player_updated", "garage", hidden);
		// The same kitchen player, unchanged.
		for (let i = 0; i < 50; i++)
			fake.emit("player_updated", "kitchen", fake.data.players[1]);
		await settle();
		expect(sent).toBe(0);
		// A real change goes at once.
		fake.emit("player_updated", "kitchen", {
			...fake.data.players[1],
			playback_state: "paused",
		});
		await settle();
		expect(sent).toBe(1);
		off();
	});

	it("reads a JWT's expiry", () => {
		const body = Buffer.from(
			JSON.stringify({ exp: 1_000_000 + 10 * 86_400 }),
		).toString("base64url");
		expect(tokenExpiry(`x.${body}.y`, 1_000_000_000)).toBe(10 * 86_400);
		expect(tokenExpiry("opaque", 0)).toBeNull();
	});

	it("warns of a token that expires soon, and leaves the players usable", async () => {
		const exp = Math.floor(Date.now() / 1000) + 10 * 86_400;
		const token = `x.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.y`;
		const fake = fakeMa();
		fake.token = token;
		const { core } = await start({ token, fake });
		expect(core.state.get("plugins.instances.ma")).toMatchObject({
			status: "degraded",
			reason: "The Music Assistant token expires in 10 days",
			visibility: "display",
		});
		expect(core.state.get("plugins.capabilities.media.players")).toMatchObject({
			stale: false,
		});
	});
});

describe("Music Assistant plugin: Now playing and commands", () => {
	it("shows the group the hub plays in, and pauses the group from the screen only", async () => {
		const { core, fake } = await start();
		expect(core.state.get("media.nowPlaying") as NowPlaying).toMatchObject({
			player: "ma/downstairs",
			name: "Downstairs",
			here: ["Kitchen hub", "Kitchen speaker"],
		});
		expect(
			await core.invoke("media.pause", { player: "ma/downstairs" }, ui),
		).toMatchObject({ status: "ok" });
		expect(fake.commands.at(-1)).toEqual({
			command: "player_queues/pause",
			args: { queue_id: "downstairs" },
		});
		expect(
			await core.invoke("media.pause", { player: "ma/downstairs" }, mqtt),
		).toMatchObject({ code: "not-allowed" });
	});

	it("caps volume, mutes groups as a whole, and plays an album replacing the queue", async () => {
		const { core, fake } = await start();
		await core.invoke("media.volume", { player: "ma/kitchen", level: 80 }, ui);
		expect(fake.commands.at(-1)).toEqual({
			command: "players/cmd/volume_set",
			args: { player_id: "kitchen", volume_level: 50 },
		});
		await core.invoke(
			"media.volume",
			{ player: "ma/downstairs", muted: true },
			ui,
		);
		expect(fake.commands.at(-1)).toEqual({
			command: "players/cmd/group_volume_mute",
			args: { player_id: "downstairs", muted: true },
		});
		await core.invoke(
			"media.enqueue",
			{ player: "ma/kitchen", item: "ma/library://album/12" },
			ui,
		);
		expect(fake.commands.at(-1)).toEqual({
			command: "player_queues/play_media",
			args: {
				queue_id: "downstairs",
				media: "library://album/12",
				option: "replace",
			},
		});
		await core.invoke(
			"media.repeat",
			{ player: "ma/kitchen", mode: "one" },
			ui,
		);
		expect(fake.commands.at(-1)!.args).toEqual({
			queue_id: "downstairs",
			repeat_mode: "one",
		});
		expect(
			await core.invoke("media.play", { player: "ma/bedroom" }, ui),
		).toMatchObject({ code: "unavailable" });
	});
});

describe("Music Assistant plugin: library", () => {
	it("lists, opens, searches and reads the queue with prefixed ids and artwork through the media path", async () => {
		const { core, fetched } = await start();
		const listed = await core.queries.query("media.library", "media.list", {
			kind: "album",
		});
		expect(listed).toMatchObject({
			ok: true,
			result: {
				items: [{ id: "ma/library://album/12", name: "Blue", kind: "album" }],
			},
		});
		const opened = await core.queries.query("media.library", "media.item", {
			id: "ma/library://album/12",
		});
		const children = (
			opened as {
				result: { children: Array<{ name: string; durationSec: number }> };
			}
		).result.children;
		expect(children.map((c) => c.name)).toEqual([
			"Track 1",
			"Track 2",
			"Track 3",
		]);
		const found = await core.queries.query("media.library", "media.search", {
			text: "blue",
		});
		expect(found).toMatchObject({
			result: { items: [{ id: "ma/library://album/12", name: "Blue" }] },
		});
		const queue = await core.queries.query("media.players", "media.queue", {
			player: "ma/downstairs",
		});
		expect(queue).toMatchObject({
			ok: true,
			result: { currentIndex: 0, entries: [{ id: "ma/q1" }, {}, {}] },
		});
		const art = (
			listed as { result: { items: Array<{ artwork: { small: string } }> } }
		).result.items[0]!.artwork.small;
		const res = await core.media.fetch({ path: art, method: "GET" });
		expect(res.status).toBe(200);
		expect(fetched).toEqual([
			"http://music.test:8095/imageproxy/abc123?size=160&fmt=jpeg",
		]);
	});
});

describe("searching the library", () => {
	it("finds a song by its name and who sings it, which are written in two places", async () => {
		const { core, fake } = await start();
		const found = async (text: string) => {
			fake.commands.length = 0;
			const r = await core.queries.query("media.library", "media.search", {
				text,
			});
			return (r as { result: { items: { name: string }[] } }).result.items.map(
				({ name }) => name,
			);
		};
		const asked = () =>
			fake.commands.map(({ args }) => [args.search_query, args.library_only]);
		expect(await found("track 2 by Joni")).toEqual(["Track 2"]);
		// Only the library is asked for single words: a streaming service understands them all.
		expect(asked()).toEqual([
			["track 2 by Joni", false],
			["track", true],
		]);
		expect(await found("track 2")).toEqual(["Track 2"]);
		expect(asked()).toEqual([["track 2", false]]);
		expect(await found("something else")).toEqual([]);
	});
});

describe("the queue and the hub's own speaker", () => {
	it("plays and removes a queue entry by its id, from the screen only", async () => {
		const { core, fake } = await start();
		const run = (
			c: string,
			ctx: typeof ui | typeof mqtt = ui,
			entry = "ma/q2",
		) => core.invoke(c, { player: "ma/kitchen", entry }, ctx);
		expect((await run("media.queue-play")).status).toBe("ok");
		expect(fake.commands.at(-1)).toMatchObject({
			command: "player_queues/play_index",
			args: { index: "q2" },
		});
		expect((await run("media.queue-remove")).status).toBe("ok");
		expect(fake.commands.at(-1)).toMatchObject({
			command: "player_queues/delete_item",
			args: { item_id_or_index: "q2" },
		});
		expect((await run("media.queue-remove", mqtt)).status).toBe("rejected");
		expect(await run("media.queue-play", ui, "other/q2")).toMatchObject({
			status: "failed",
			code: "mixed-providers",
		});
	});

	it("goes back to the one before, however long this one has played, when asked for that", async () => {
		const { core, fake } = await start();
		// The hub plays that queue, as a cast.
		core.cast.receive("dlna", "cast.load", {
			ref: "m1",
			mediaClass: "audio",
			sender: "Music Assistant",
		});
		core.cast.transport("play", undefined, "sender");
		const run = (commandId: string, args: object = {}) =>
			core.invoke(commandId, args, ui);
		/** What moved the queue so far. */
		const moves = () =>
			fake.commands.filter((c) => /next|previous|play_index/.test(c.command));
		expect(await run("media.next")).toMatchObject({ status: "ok" });
		expect(moves()).toMatchObject([
			{ command: "player_queues/next", args: { queue_id: "downstairs" } },
		]);
		expect(await run("media.previous")).toMatchObject({
			status: "failed",
			code: "no-previous",
		});
		expect(moves()).toHaveLength(1);
		fake.emit("queue_updated", "downstairs", {
			...fake.data.queues[0]!,
			current_index: 2,
		});
		await settle();
		expect(await run("media.previous")).toMatchObject({ status: "ok" });
		expect(moves().at(-1)).toMatchObject({
			command: "player_queues/play_index",
			args: { queue_id: "downstairs", index: 1 },
		});
		// The button on the panel is Music Assistant's own, which starts this one again first.
		await run("media.previous", { player: "ma/downstairs" });
		expect(moves().at(-1)).toMatchObject({ command: "player_queues/previous" });
	});

	it("says where each entry is in the whole queue", async () => {
		const { core } = await start();
		const r = await core.queries.query("media.players", "media.queue", {
			player: "ma/kitchen",
			limit: 10,
		});
		expect(
			r.ok &&
				(r.result as { entries: Array<{ index: number }> }).entries.map(
					(e) => e.index,
				),
		).toEqual([0, 1, 2]);
	});

	const withOutputs = (outputs: Record<string, string[]>) => {
		const fake = fakeMa();
		for (const p of fake.data.players)
			p.output_protocols = (outputs[p.player_id] ?? []).map((id) => ({
				output_protocol_id: id,
				protocol_domain: "dlna",
			}));
		return fake;
	};
	const hubs = async (
		fake: FakeMa,
		hubPlayer: string | undefined,
		devices = ["uuid:hub-1"],
	) => {
		const { core } = await start({
			fake,
			settings: hubPlayer ? { hubPlayer } : { hubPlayer: undefined },
		});
		(
			core.plugins as unknown as {
				supervisors: Map<string, { notify(m: string, p: unknown): void }>;
			}
		).supervisors
			.get("ma")!
			.notify("hub.devices", { ids: devices });
		await settle();
		return players(core)
			.filter((p) => p.hub)
			.map((p) => p.id);
	};

	it("recognises this hub by its renderer, unless the administrator chose a player", async () => {
		const outputs = { bedroom: ["native", "uuid:hub-1"] };
		expect(await hubs(withOutputs(outputs), undefined)).toEqual(["ma/bedroom"]);
		expect(await hubs(withOutputs(outputs), "hub_dlna")).toEqual([
			"ma/hub_dlna",
		]);
	});

	it("guesses nothing when no player, or more than one, plays through it", async () => {
		expect(
			await hubs(withOutputs({ bedroom: ["uuid:other"] }), undefined),
		).toEqual([]);
		expect(
			await hubs(
				withOutputs({ bedroom: ["uuid:hub-1"], kitchen: ["uuid:hub-1"] }),
				undefined,
			),
		).toEqual([]);
	});
});
