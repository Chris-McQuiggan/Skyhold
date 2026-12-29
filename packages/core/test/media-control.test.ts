import type { MediaPlayer, PluginDefinition } from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inProcessLauncher } from "../src/plugins/in-process";
import type { NowPlaying } from "../src/services/media-control";
import { fakeState, makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const player = (id: string, extra: Partial<MediaPlayer> = {}): MediaPlayer => ({
	id,
	name: id,
	type: "speaker",
	available: true,
	state: "idle",
	...extra,
});

function plugin(players: MediaPlayer[], received: unknown[]): PluginDefinition {
	const handler = (commandId: string) => (args: unknown) => {
		received.push([commandId, args]);
	};
	return {
		pluginId: "ma",
		version: "1",
		provides: ["media.players"],
		commands: Object.fromEntries(
			[
				"media.play",
				"media.pause",
				"media.volume",
				"media.enqueue",
				"media.next",
				"media.previous",
			].map((c) => [c, handler(c)]),
		),
		start(ctx) {
			ctx.publish("media.players", {
				version: 1,
				players,
				updatedAt: "2026-11-23T08:00:00Z",
			});
		},
	};
}

async function setup(players: MediaPlayer[]) {
	const received: unknown[] = [];
	const core = makeCore({
		pluginLauncher: inProcessLauncher({ ma: () => plugin(players, received) }),
	});
	core.plugins.add({
		instanceId: "ma",
		pluginId: "ma",
		entry: "x",
		settings: {},
		credentials: {},
		grants: [],
		dataDir: "",
	});
	await vi.advanceTimersByTimeAsync(0);
	return { core, received };
}

describe("media commands on players (ADR-021)", () => {
	it("routes a command with a player to its provider, capping volume", async () => {
		const { core, received } = await setup([
			player("kitchen", { maxVolume: 60 }),
		]);
		expect(
			await core.invoke("media.pause", { player: "ma/kitchen" }, ui),
		).toMatchObject({ status: "ok" });
		await core.invoke("media.volume", { player: "ma/kitchen", level: 90 }, ui);
		await core.invoke(
			"media.enqueue",
			{ player: "ma/kitchen", item: "ma/library://album/1" },
			ui,
		);
		expect(received).toEqual([
			["media.pause", { player: "kitchen" }],
			["media.volume", { level: 60, player: "kitchen" }],
			[
				"media.enqueue",
				{ mode: "play", player: "kitchen", item: "library://album/1" },
			],
		]);
		core.stop();
	});

	it("refuses MQTT requests with a player, keeps new commands UI-only, and needs a session without one", async () => {
		const { core, received } = await setup([player("kitchen")]);
		expect(
			await core.invoke("media.pause", { player: "ma/kitchen" }, mqtt),
		).toMatchObject({
			status: "failed",
			code: "not-allowed",
		});
		expect(
			await core.invoke("media.next", { player: "ma/kitchen" }, mqtt),
		).toMatchObject({
			status: "rejected",
			reason: "not-exposed",
		});
		expect(await core.invoke("media.pause", {}, mqtt)).toMatchObject({
			status: "failed",
			code: "nothing-playing",
		});
		expect(received).toEqual([]);
		core.stop();
	});

	it("refuses unknown and unavailable players and mixed ids", async () => {
		const { core } = await setup([
			player("kitchen"),
			player("garage", { available: false, unavailableReason: "Off" }),
		]);
		expect(
			await core.invoke("media.play", { player: "ma/nope" }, ui),
		).toMatchObject({ code: "unknown-player" });
		expect(
			await core.invoke("media.play", { player: "ma/garage" }, ui),
		).toMatchObject({ code: "unavailable", message: "Off" });
		expect(
			await core.invoke(
				"media.enqueue",
				{ player: "ma/kitchen", item: "other/x" },
				ui,
			),
		).toMatchObject({ code: "mixed-providers" });
		expect(
			await core.invoke(
				"media.repeat",
				{ player: "ma/kitchen", mode: "all" },
				ui,
			),
		).toMatchObject({
			code: "not-supported",
		});
		core.stop();
	});
});

describe("Now playing (ADR-021, D4)", () => {
	const nowPlaying = (core: ReturnType<typeof makeCore>) =>
		core.state.get("media.nowPlaying") as NowPlaying | null;

	it("shows the group the hub plays in, with the room's members", async () => {
		const { core } = await setup([
			player("hub", { type: "hub", hub: true, activeGroup: "downstairs" }),
			player("kitchen", { room: true, activeGroup: "downstairs" }),
			player("downstairs", {
				type: "group",
				name: "Downstairs",
				state: "playing",
				members: ["hub", "kitchen"],
				item: { title: "Song" },
			}),
		]);
		expect(nowPlaying(core)).toMatchObject({
			player: "ma/downstairs",
			via: "ma/hub",
			name: "Downstairs",
			here: ["hub", "kitchen"],
			state: "playing",
			item: { title: "Song" },
		});
		// The now playing element shows.
		const instances = core.state.get("widgets.instances") as Record<
			string,
			{ type: string }
		>;
		expect(Object.values(instances).some((w) => w.type === "now-playing")).toBe(
			true,
		);
		core.stop();
	});

	it("falls back to the room player, and to nothing when idle", async () => {
		const room = await setup([
			player("hub", { type: "hub", hub: true }),
			player("kitchen", { room: true, state: "paused" }),
		]);
		expect(nowPlaying(room.core)).toMatchObject({
			player: "ma/kitchen",
			here: [],
		});
		room.core.stop();
		const idle = await setup([player("kitchen", { room: true })]);
		expect(nowPlaying(idle.core)).toBeNull();
		idle.core.stop();
	});
});

describe("Whose stream an audio cast is", () => {
	const hub = (extra: Partial<MediaPlayer> = {}) =>
		player("hub", { hub: true, ownSource: true, state: "playing", ...extra });
	type Provider = { id: string; players: MediaPlayer[]; restricted?: boolean };
	async function source(
		providers: Provider[],
		desired = "playing",
		widgets: Parameters<
			ReturnType<typeof makeCore>["settings"]["update"]
		>[0]["widgets"] = [],
	) {
		const core = makeCore({
			pluginLauncher: inProcessLauncher(
				Object.fromEntries(
					providers.map((p) => [
						p.id,
						() => ({ ...plugin(p.players, []), pluginId: p.id }),
					]),
				),
			),
		});
		for (const { id, restricted } of providers)
			core.plugins.add({
				instanceId: id,
				pluginId: id,
				entry: "x",
				settings: {},
				credentials: {},
				grants: [],
				dataDir: "",
				...(restricted ? { restricted } : {}),
			});
		await vi.advanceTimersByTimeAsync(0);
		core.settings.update({ widgets });
		fakeState(core, "media.cast", { mediaClass: "audio", desired });
		const out = core.state.get("media.castSource");
		core.stop();
		return out;
	}

	it("is the provider playing its own queue here, any plugin and not only the default one", async () => {
		const idle = { id: "ma", players: [hub({ state: "idle" })] };
		const other = { id: "other", players: [hub()] };
		const found = { player: "other/hub", next: true, previous: true };
		expect(await source([idle, other])).toEqual(found);
		expect(await source([other, idle])).toEqual(found);
	});

	it("is nobody's without its own queue, a hub player, or a match in state", async () => {
		const from = (p: MediaPlayer, desired?: string) =>
			source([{ id: "ma", players: [p] }], desired);
		expect(await from(hub({ ownSource: false }))).toBeNull();
		expect(await from(hub({ hub: false, room: true }))).toBeNull();
		expect(await from(hub({ state: "paused" }))).toBeNull();
		expect(await from(hub(), "stopped")).toBeNull();
		expect(await from(hub({ state: "paused" }), "paused")).toMatchObject({
			player: "ma/hub",
		});
	});

	it("is nobody's when two providers claim it", async () => {
		expect(
			await source([
				{ id: "ma", players: [hub()] },
				{ id: "other", players: [hub()] },
			]),
		).toBeNull();
	});

	it("is a restricted provider's only when an app maps it", async () => {
		const kids = [{ id: "kids", players: [hub()], restricted: true }];
		expect(await source(kids)).toBeNull();
		expect(
			await source(kids, "playing", [
				{
					id: "kids-music",
					type: "music",
					sources: { "media.library": { mode: "prefer", instances: ["kids"] } },
				},
			]),
		).toMatchObject({ player: "kids/hub" });
	});

	it("is the queue in which the cast is skipped, for every speaker that plays it", async () => {
		const skip = async (
			players: MediaPlayer[],
			commandId = "media.next",
			from = "playing",
		) => {
			const { core, received } = await setup(players);
			core.cast.receive("dlna", "cast.load", {
				ref: "m1",
				mediaClass: "audio",
				sender: "Music",
			});
			core.cast.transport("play", undefined, "sender");
			if (from === "paused") core.cast.transport("pause", undefined, "sender");
			const r = await core.invoke(commandId, {}, ui);
			core.stop();
			return [r.status === "failed" ? r.code : r.status, ...received];
		};
		expect(await skip([hub()])).toEqual([
			"ok",
			["media.next", { player: "hub" }],
		]);
		// The one before, never this one from its start.
		expect(await skip([hub()], "media.previous")).toEqual([
			"ok",
			["media.previous", { player: "hub", before: true }],
		]);
		expect(
			await skip([hub({ state: "paused" })], "media.next", "paused"),
		).toEqual(["ok", ["media.next", { player: "hub" }]]);
		const group = player("downstairs", {
			type: "group",
			state: "playing",
			ownSource: true,
			members: ["hub", "kitchen"],
		});
		expect(await skip([hub({ activeGroup: "downstairs" }), group])).toEqual([
			"ok",
			["media.next", { player: "downstairs" }],
		]);
		expect(await skip([hub({ controls: { next: false } })])).toEqual([
			"no-next",
		]);
		// Nobody's: only on to what its sender queued.
		expect(await skip([hub({ ownSource: false })])).toEqual(["cannot-skip"]);
	});
});
