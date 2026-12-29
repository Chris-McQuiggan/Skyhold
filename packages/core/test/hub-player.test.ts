import type { MediaProgressParams, PluginDefinition } from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inProcessLauncher } from "../src/plugins/in-process";
import { makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const chapters = [
	{ title: "One", startSec: 0, endSec: 600 },
	{ title: "Two", startSec: 600, endSec: 1200 },
	{ title: "Three", startSec: 1200, endSec: 1800 },
];

function library(
	progress: MediaProgressParams[],
	failing = new Set<string>(),
): PluginDefinition {
	const item = (id: string, kind: string, name: string) => ({
		id,
		kind,
		name,
		playable: true,
		durationSec: 1800,
	});
	return {
		pluginId: "lib",
		version: "1",
		provides: ["media.library"],
		start(ctx) {
			ctx.publish("media.library", {
				version: 1,
				categories: ["album", "audiobook"],
				features: { searchSources: false },
				updatedAt: "2026-11-26T00:00:00Z",
			});
		},
		queries: {
			"media.item": (p) => {
				const id = (p as { id: string }).id;
				if (id === "album1")
					return {
						item: { ...item("album1", "album", "Album"), playable: true },
						children: [],
					};
				if (id === "book1")
					return { item: item("book1", "audiobook", "Book"), children: [] };
				return { item: item(id, "track", id), children: [] };
			},
			"media.tracks": (p) => {
				const id = (p as { id: string }).id;
				if (id === "book1")
					return {
						items: [{ ...item("book1", "audiobook", "Book"), chapters }],
					};
				return {
					items: ["t1", "t2", "t3"].map((t) => ({
						...item(t, "track", t.toUpperCase()),
						artwork: {
							small: `a-${t}:s`,
							screen: `a-${t}:m`,
							full: `a-${t}:l`,
						},
					})),
				};
			},
			"media.playback": (p) => {
				const { id, startSec } = p as { id: string; startSec?: number };
				if (failing.has(id)) throw new Error("gone");
				return {
					ref: `s-${id}`,
					seek: "range",
					durationSec: 1800,
					...(startSec ? { startSec } : {}),
				};
			},
		},
		onProgress: (p) => void progress.push(p),
	};
}

async function setup(failing?: Set<string>) {
	const progress: MediaProgressParams[] = [];
	const core = makeCore({
		pluginLauncher: inProcessLauncher(
			{ lib: () => library(progress, failing) },
			{ media: true },
		),
	});
	core.plugins.add({
		instanceId: "lib",
		pluginId: "lib",
		entry: "in-process",
		settings: {},
		credentials: {},
		grants: [],
		dataDir: "/tmp/lib",
	});
	await vi.advanceTimersByTimeAsync(10);
	const hp = () => core.state.get("media.hubPlayer");
	const report = (event: string, positionSec = 0) =>
		core.invoke(
			"media.report",
			{ generation: hp().src!.generation, event, positionSec },
			ui,
		);
	return { core, hp, report, progress };
}

describe("the hub player (ADR-030)", () => {
	it("expands an album, plays it, advances, and reports progress to its provider", async () => {
		const { core, hp, report, progress } = await setup();
		expect(
			await core.invoke(
				"media.enqueue",
				{ player: "hub", item: "lib/album1" },
				ui,
			),
		).toMatchObject({ status: "ok" });
		await vi.advanceTimersByTimeAsync(10);
		expect(hp().queue.map((i) => i.title)).toEqual(["T1", "T2", "T3"]);
		expect(hp()).toMatchObject({
			desired: "playing",
			index: 0,
			src: { url: expect.stringMatching(/_media\/lib\/s-t1$/), seek: "range" },
		});
		expect(core.state.get("media.session")).toMatchObject({
			active: true,
			source: "hub",
		});
		await report("playing", 1);
		await report("ended", 1800);
		await vi.advanceTimersByTimeAsync(10);
		expect(hp()).toMatchObject({
			index: 1,
			src: { url: expect.stringMatching(/s-t2$/) },
		});
		expect(progress.map((p) => [p.id, p.state])).toEqual(
			expect.arrayContaining([
				["t1", "playing"],
				["t1", "ended"],
			]),
		);
		// MQTT pauses it without a player, but cannot name the hub player.
		expect(await core.invoke("media.pause", {}, mqtt)).toMatchObject({
			status: "ok",
		});
		expect(hp().desired).toBe("paused");
		expect(
			await core.invoke("media.play", { player: "hub" }, mqtt),
		).toMatchObject({ status: "failed", code: "not-allowed" });
	});

	it("moves by chapter for spoken word, sets its speed, and picks up the thread", async () => {
		const { core, hp } = await setup();
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "lib/book1" },
			ui,
		);
		await vi.advanceTimersByTimeAsync(10);
		expect(hp().queue[0]).toMatchObject({ spoken: true, chapters });
		await core.invoke("media.next", { player: "hub" }, ui);
		expect(hp().seek).toMatchObject({ seconds: 600 });
		await core.invoke("media.previous", { player: "hub" }, ui);
		expect(hp().seek).toMatchObject({ seconds: 0 });
		expect(
			await core.invoke("media.rate", { player: "hub", rate: 1.33 }, ui),
		).toMatchObject({ status: "ok" });
		expect(hp().queue[0]!.rate).toBe(1.35);
		await core.invoke("media.seek", { player: "hub", seconds: 900 }, ui);
		await core.invoke("media.pause", { player: "hub" }, ui);
		await vi.advanceTimersByTimeAsync(61_000);
		await core.invoke("media.play", { player: "hub" }, ui);
		expect(hp().seek).toMatchObject({ seconds: 895 });
	});

	it("pauses for the doorbell and for a cast, and skips items that will not play", async () => {
		const { core, hp } = await setup(new Set(["t2"]));
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "lib/album1" },
			ui,
		);
		await vi.advanceTimersByTimeAsync(10);
		await core.invoke(
			"notify.raise",
			{ urgency: "interrupt", title: "Door", key: "door" },
			ui,
		);
		expect(hp()).toMatchObject({ desired: "paused", pauseReason: "doorbell" });
		await core.invoke("notify.dismiss", { key: "door" }, ui);
		await vi.advanceTimersByTimeAsync(10);
		expect(hp().desired).toBe("playing");
		await core.invoke("media.next", { player: "hub" }, ui);
		await vi.advanceTimersByTimeAsync(10);
		// t2 fails twice (with a retry), so the player moves on to t3.
		expect(hp().queue[1]!.unplayable).toBe(true);
		expect(hp().src?.url).toMatch(/s-t3$/);
		// A cast starting pauses the hub player (ADR-022).
		core.cast.receive("dlna", "cast.load", {
			ref: "c1",
			mediaClass: "audio",
			sender: "Phone",
		});
		core.cast.transport("play", undefined, "sender");
		expect(hp()).toMatchObject({
			desired: "paused",
			pauseReason: "other-source",
		});
	});

	it("survives a restart paused, with its queue and position", async () => {
		const { core, hp, report } = await setup();
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "lib/album1" },
			ui,
		);
		await vi.advanceTimersByTimeAsync(10);
		await report("position", 42);
		await vi.advanceTimersByTimeAsync(600);
		const doc = core.state.get("media.hubPlayer");
		const restarted = makeCore({
			store: (core as unknown as { store: never }).store,
		});
		const after = restarted.state.get("media.hubPlayer");
		expect(after).toMatchObject({
			desired: "paused",
			state: "paused",
			positionSec: 42,
			src: null,
		});
		expect(after.queue).toHaveLength(doc.queue.length);
		expect(hp().queue).toHaveLength(3);
	});

	it("serves the queue's artwork again after a restart", async () => {
		const { core, hp } = await setup();
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "lib/album1" },
			ui,
		);
		await vi.advanceTimersByTimeAsync(600);
		const artwork = hp().queue[0]!.artworkUrl!;
		expect(artwork).toBe("/_media/lib/a-t1:m");
		const restarted = makeCore({
			store: (core as unknown as { store: never }).store,
		});
		const after = restarted.state.get("media.hubPlayer");
		expect(after.queue[0]!.artworkUrl).toBe(artwork);
		// Issued again: no longer refused as unknown (the plugin is not running here, so 503).
		const status = async (path: string) =>
			(await restarted.media.fetch({ path, method: "HEAD" })).status;
		expect(await status(artwork)).toBe(503);
		expect(await status("/_media/lib/a-other:m")).toBe(404);
	});
});

describe("the next and the previous one, asked for without a player", () => {
	async function playing(item: string, failing?: Set<string>) {
		const s = await setup(failing);
		/** "ok", or why not. */
		const run = async (commandId: string, args: object = {}) => {
			const r = await s.core.invoke(commandId, args, ui);
			await vi.advanceTimersByTimeAsync(10);
			return r.status === "ok"
				? "ok"
				: r.status === "failed"
					? r.code
					: r.status;
		};
		await run("media.enqueue", { player: "hub", item: `lib/${item}` });
		return { ...s, run };
	}

	it("go through the queue, and at its ends leave what plays alone", async () => {
		const { run, hp, report } = await playing("album1");
		await report("position", 100);
		expect(await run("media.previous")).toBe("no-previous");
		expect(hp()).toMatchObject({
			index: 0,
			positionSec: 100,
			desired: "playing",
		});
		expect(await run("media.next")).toBe("ok");
		// The panel's button starts this one again first; asked for in words, it is the one before.
		await report("position", 100);
		await run("media.previous", { player: "hub" });
		expect(hp()).toMatchObject({ index: 1, seek: { seconds: 0 } });
		await report("position", 100);
		expect(await run("media.previous")).toBe("ok");
		expect(hp().index).toBe(0);
		await run("media.next");
		await run("media.next");
		await report("position", 100);
		expect(await run("media.next")).toBe("no-next");
		expect(hp()).toMatchObject({
			index: 2,
			positionSec: 100,
			desired: "playing",
		});
	});

	it("go round a queue that repeats, past what cannot be played", async () => {
		const { run, hp } = await playing("album1", new Set(["t3"]));
		await run("media.repeat", { player: "hub", mode: "all" });
		await run("media.next");
		await run("media.next");
		// The last one failed, so it went on to the first.
		expect(hp().queue[2]!.unplayable).toBe(true);
		expect(hp().index).toBe(0);
		expect(await run("media.previous")).toBe("ok");
		expect(hp().index).toBe(1);
		expect(await run("media.next")).toBe("ok");
		expect(hp().index).toBe(0);
	});

	it("go by chapter in a book, and play it on", async () => {
		const { run, hp, report } = await playing("book1");
		const at = async (positionSec: number, command: string) => {
			await report("position", positionSec);
			const answer = await run(command);
			return [answer, hp().positionSec, hp().desired];
		};
		expect(await at(700, "media.previous")).toEqual(["ok", 0, "playing"]);
		expect(await at(100, "media.previous")).toEqual([
			"no-previous",
			100,
			"playing",
		]);
		expect(await at(700, "media.next")).toEqual(["ok", 1200, "playing"]);
		expect(await at(1300, "media.next")).toEqual(["no-next", 1300, "playing"]);
		await run("media.pause");
		expect(await at(1300, "media.previous")).toEqual(["ok", 600, "playing"]);
	});

	it("say so when nothing they reach can be played", async () => {
		const { run, hp } = await playing("album1", new Set(["t2", "t3"]));
		expect(await run("media.next")).toBe("unavailable");
		expect(hp().src).toBeNull();
	});

	it("keep a mute, which ends when something is chosen and with the queue", async () => {
		const { run, hp, report } = await playing("album1");
		const mute = async () => {
			await run("media.mute", { muted: true });
			expect(hp().muted).toBe(true);
		};
		await mute();
		await report("ended", 1800);
		await run("media.next");
		expect(hp()).toMatchObject({ index: 2, muted: true });
		await run("media.queue-play", { player: "hub", entry: "hub/2/lib/t3" });
		expect(hp().muted).toBe(false);
		await mute();
		await report("ended", 1800);
		expect(hp()).toMatchObject({ desired: "paused", muted: false });
		await mute();
		await run("media.enqueue", { player: "hub", item: "lib/book1" });
		expect(hp().muted).toBe(false);
	});
});

describe("the hub player's queue by entry", () => {
	it("plays and removes entries, keeps what plays, and refuses an entry that moved", async () => {
		vi.useFakeTimers();
		const core = makeCore({
			pluginLauncher: inProcessLauncher(
				{ lib: () => library([]) },
				{ media: true },
			),
		});
		core.plugins.add({
			instanceId: "jf",
			pluginId: "lib",
			entry: "x",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: "",
		});
		await vi.advanceTimersByTimeAsync(10);
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "jf/album1", mode: "play" },
			ui,
		);
		const hub = () => core.state.get("media.hubPlayer");
		const run = (c: string, entry: string, ctx = ui) =>
			core.invoke(c, { player: "hub", entry }, ctx);
		const titles = () => hub().queue.map((i) => i.title);
		expect(titles()).toEqual(["T1", "T2", "T3"]);
		expect((await run("media.queue-play", "hub/2/jf/t3")).status).toBe("ok");
		expect(hub().index).toBe(2);
		expect((await run("media.queue-remove", "hub/0/jf/t1")).status).toBe("ok");
		expect(titles()).toEqual(["T2", "T3"]);
		expect(hub().queue[hub().index]!.title).toBe("T3");
		for (const [c, e, code] of [
			["media.queue-remove", "hub/1/jf/t3", "in-use"],
			["media.queue-remove", "hub/0/jf/t1", "unknown-item"],
			["media.queue-play", "hub/9/jf/t2", "unknown-item"],
			["media.queue-play", "nonsense", "unknown-item"],
		] as const)
			expect(await run(c, e)).toMatchObject({ status: "failed", code });
		expect(
			(await run("media.queue-play", "hub/0/jf/t2", mqtt as never)).status,
		).toBe("rejected");
		core.stop();
	});
});

describe("asking for the next stream ahead of time (ADR-030)", () => {
	async function ahead() {
		vi.useFakeTimers();
		const asked: string[] = [];
		const failing = new Set<string>();
		const base = library([], failing);
		const core = makeCore({
			pluginLauncher: inProcessLauncher(
				{
					lib: () => ({
						...base,
						queries: {
							...base.queries,
							"media.playback": (p, c) => {
								asked.push((p as { id: string }).id);
								return base.queries!["media.playback"]!(p, c);
							},
						},
					}),
				},
				{ media: true },
			),
		});
		core.plugins.add({
			instanceId: "lib",
			pluginId: "lib",
			entry: "x",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: "",
		});
		await vi.advanceTimersByTimeAsync(10);
		const run = (c: string, args: object = {}) =>
			core.invoke(c, { player: "hub", ...args }, ui);
		await run("media.enqueue", { item: "lib/album1" });
		await vi.advanceTimersByTimeAsync(10);
		const hp = () => core.state.get("media.hubPlayer");
		const report = async (event: string, positionSec: number) => {
			await core.invoke(
				"media.report",
				{ generation: hp().src!.generation, event, positionSec },
				ui,
			);
			await vi.advanceTimersByTimeAsync(10);
		};
		return { core, asked, failing, run, hp, report };
	}

	it("asks once, in the last 30 s, and uses the answer", async () => {
		const { core, asked, report, hp } = await ahead();
		await report("position", 1700);
		expect(asked).toEqual(["t1"]);
		await report("position", 1775);
		await report("position", 1780);
		expect(asked).toEqual(["t1", "t2"]);
		await report("ended", 1800);
		expect(asked).toEqual(["t1", "t2"]);
		expect(hp()).toMatchObject({
			index: 1,
			src: { url: expect.stringMatching(/s-t2$/), startSec: 0 },
		});
		core.stop();
	});

	it("asks again when the queue changed meanwhile, the answer is old, or it failed", async () => {
		const a = await ahead();
		await a.report("position", 1780);
		await a.run("media.queue-remove", { entry: "hub/1/lib/t2" });
		await a.report("ended", 1800);
		expect(a.asked).toEqual(["t1", "t2", "t3"]);
		a.core.stop();

		const b = await ahead();
		await b.report("position", 1780);
		await vi.advanceTimersByTimeAsync(3 * 60_000);
		await b.report("ended", 1800);
		expect(b.asked).toEqual(["t1", "t2", "t2"]);
		b.core.stop();

		const c = await ahead();
		c.failing.add("t2");
		await c.report("position", 1780);
		c.failing.delete("t2");
		await c.report("ended", 1800);
		expect(c.asked).toEqual(["t1", "t2", "t2"]);
		expect(c.hp().index).toBe(1);
		c.core.stop();
	});

	it("asks for nothing at the end, while repeating one, or while paused", async () => {
		const a = await ahead();
		await a.run("media.repeat", { mode: "one" });
		await a.report("position", 1790);
		await a.run("media.repeat", { mode: "off" });
		await a.run("media.pause");
		await a.report("position", 1791);
		expect(a.asked).toEqual(["t1"]);
		await a.run("media.queue-play", { entry: "hub/2/lib/t3" });
		await vi.advanceTimersByTimeAsync(10);
		await a.report("position", 1790);
		expect(a.asked).toEqual(["t1", "t3"]);
		a.core.stop();
	});
});

describe("media commands with a web widget and the hub player (ADR-022)", () => {
	const site: PluginDefinition = {
		pluginId: "site",
		version: "1",
		provides: [],
		webWidgets: () => [
			{
				key: "tube",
				name: "Tube",
				icon: "tv",
				startUrl: "https://tube.example.lan/",
				scope: { kind: "domain", host: "tube.example.lan" },
				media: true,
				holdWhileOpen: false,
				resumeWindowMs: 86_400_000,
			},
		],
		start() {},
	};

	async function both() {
		const progress: MediaProgressParams[] = [];
		const core = makeCore({
			pluginLauncher: inProcessLauncher(
				{ lib: () => library(progress), site: () => site },
				{ media: true },
			),
		});
		for (const id of ["lib", "site"])
			core.plugins.add({
				instanceId: id,
				pluginId: id,
				entry: "in-process",
				settings: {},
				credentials: {},
				grants: [],
				dataDir: `/tmp/${id}`,
			});
		await vi.advanceTimersByTimeAsync(10);
		const hp = () => core.state.get("media.hubPlayer");
		const view = (id: string) => core.state.get("widgets.web")[id]!;
		// A book plays, then a video starts in the page and pauses it.
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "lib/book1" },
			ui,
		);
		await vi.advanceTimersByTimeAsync(10);
		await core.invoke(
			"media.report",
			{ generation: hp().src!.generation, event: "playing", positionSec: 5 },
			ui,
		);
		const r = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ configured: "web-site-tube", target: { zone: "adult" } },
			ui,
		);
		if (r.status !== "ok") throw new Error("not opened");
		const id = r.value.widgetId;
		core.web.report(id, { audible: true, media: "playing", title: "A video" });
		expect(hp().desired).toBe("paused");
		return { core, hp, view, id };
	}

	it("reaches a page whose video plays, even while Electron hears nothing, not the paused book", async () => {
		const { core, hp, view, id } = await both();
		// Quiet, or muted: Electron says it is not audible, but the bridge sees it playing.
		core.web.report(id, { audible: false });
		await vi.advanceTimersByTimeAsync(60_000);
		expect(core.state.get("media.session")).toMatchObject({
			active: true,
			source: "web",
		});
		expect(await core.invoke("media.pause", {}, mqtt)).toMatchObject({
			status: "ok",
		});
		expect(view(id).control).toMatchObject({ action: "pause" });
		expect(hp().desired).toBe("paused");
		// A seek moves the video, never the book's place.
		const seekBefore = hp().seek;
		expect(
			await core.invoke("media.seek", { seconds: 60 }, mqtt),
		).toMatchObject({ status: "ok" });
		expect(view(id).control).toMatchObject({ action: "seek", seconds: 60 });
		expect(hp().seek).toEqual(seekBefore);
		expect(
			await core.invoke("media.seek", { seconds: 0, relative: -10 }, mqtt),
		).toMatchObject({ status: "ok" });
		expect(view(id).control).toMatchObject({ action: "seek", relative: -10 });
	});

	it("resumes the video it paused over MQTT, not the paused book", async () => {
		const { core, hp, view, id } = await both();
		expect(await core.invoke("media.pause", {}, mqtt)).toMatchObject({
			status: "ok",
		});
		expect(view(id).control).toMatchObject({ action: "pause" });
		core.web.report(id, { audible: false, media: "paused" });
		await vi.advanceTimersByTimeAsync(5_000);
		expect(await core.invoke("media.play", {}, mqtt)).toMatchObject({
			status: "ok",
		});
		expect(view(id).control).toMatchObject({ action: "play" });
		expect(hp().desired).toBe("paused");
	});

	it("leaves the commands with the book once it plays again over a silent page", async () => {
		const { core, hp, view, id } = await both();
		core.web.report(id, { audible: false });
		await core.invoke("media.play", { player: "hub" }, ui);
		expect(hp().desired).toBe("playing");
		const control = view(id).control;
		expect(await core.invoke("media.pause", {}, mqtt)).toMatchObject({
			status: "ok",
		});
		expect(hp().desired).toBe("paused");
		expect(view(id).control).toEqual(control);
	});
});

describe("how long paused media takes commands that name no player", () => {
	it("resumes a recent pause from MQTT, not an old one, which the screen still resumes until it is cleared", async () => {
		const { core, hp, report } = await setup();
		expect(core.settings.get().remoteResumeMin).toBe(60);
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "lib/book1" },
			ui,
		);
		await vi.advanceTimersByTimeAsync(10);
		await report("playing", 5);
		await core.invoke("media.pause", {}, mqtt);
		await vi.advanceTimersByTimeAsync(30 * 60_000);
		expect(await core.invoke("media.play", {}, mqtt)).toMatchObject({
			status: "ok",
		});
		expect(hp().desired).toBe("playing");
		await core.invoke("media.pause", {}, mqtt);
		await vi.advanceTimersByTimeAsync(61 * 60_000);
		expect(await core.invoke("media.play", {}, mqtt)).toMatchObject({
			status: "failed",
			code: "nothing-playing",
		});
		expect(hp().desired).toBe("paused");
		// The admin lengthens it; the panel's own Play names the hub player and still works.
		core.settings.update({ remoteResumeMin: 120 });
		expect(await core.invoke("media.play", {}, mqtt)).toMatchObject({
			status: "ok",
		});
		await core.invoke("media.pause", { player: "hub" }, ui);
		await vi.advanceTimersByTimeAsync(119 * 60_000);
		expect(
			await core.invoke("media.play", { player: "hub" }, ui),
		).toMatchObject({ status: "ok" });
		expect(hp().desired).toBe("playing");
		// Two hours paused clears it from Now playing, and the hub forgets it.
		await core.invoke("media.pause", { player: "hub" }, ui);
		await vi.advanceTimersByTimeAsync(121 * 60_000);
		expect(hp()).toMatchObject({ queue: [], state: "idle" });
		// Only the admin remote sets it.
		expect(
			await core.invoke("settings.update", { remoteResumeMin: 15 }, ui),
		).toMatchObject({ status: "rejected", reason: "invalid-args" });
	});
});
