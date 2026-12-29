import type {
	Channel,
	MediaProgressParams,
	PluginContext,
	PluginDefinition,
	VideoItem,
	VideoStream,
} from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inProcessLauncher } from "../src/plugins/in-process";
import { makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const stream = (
	ref: string,
	seek: VideoStream["seek"],
	extra: Partial<VideoStream> = {},
): VideoStream => ({
	ref,
	seek,
	audioTracks: [{ index: 1, label: "English" }],
	textTracks: [],
	...extra,
});

function provider(
	progress: MediaProgressParams[],
	asked: unknown[],
): PluginDefinition {
	return {
		pluginId: "tv",
		version: "1",
		provides: ["video.library", "tv.live"],
		start(ctx) {
			ctx.publish("video.library", {
				version: 1,
				libraries: [{ id: "films", name: "Films", kind: "films" }],
				presentation: "standard",
				features: { search: true, record: false },
				access: { allowed: true },
				updatedAt: "2026-11-26T18:00:00Z",
			});
		},
		queries: {
			"video.playback": (p) => {
				asked.push(p);
				const { id, startSec } = p as { id: string; startSec?: number };
				if (id === "direct")
					return stream("s-direct", "range", { durationSec: 3600 });
				if (id === "broken") throw new Error("cannot");
				return stream(`s-${id}-${startSec ?? 0}`, "restart", {
					startSec: startSec ?? 0,
					durationSec: 3600,
				});
			},
			"tv.playback": (p) => {
				asked.push(p);
				return stream("s-live", "none", { live: true });
			},
		},
		onProgress: (p) => void progress.push(p),
	};
}

async function setup() {
	const progress: MediaProgressParams[] = [];
	const asked: unknown[] = [];
	const core = makeCore({
		pluginLauncher: inProcessLauncher(
			{ tv: () => provider(progress, asked) },
			{ media: true },
		),
	});
	core.plugins.add({
		instanceId: "jf",
		pluginId: "tv",
		entry: "in-process",
		settings: {},
		credentials: {},
		grants: [],
		dataDir: "/tmp/jf",
	});
	await vi.advanceTimersByTimeAsync(10);
	const opened = await core.invoke<{ widgetId: string }>(
		"widget.open",
		{ type: "watch" },
		ui,
	);
	if (opened.status !== "ok") throw new Error("could not open watch");
	const widgetId = opened.value.widgetId;
	const v = () => core.state.get("media.video")!;
	const play = async (id: string, extra: Record<string, unknown> = {}) => {
		const r = await core.invoke(
			"video.play",
			{ widgetId, id, title: "Film", ...extra },
			ui,
		);
		await vi.advanceTimersByTimeAsync(10);
		return r;
	};
	const report = (event: string, positionSec = 0) =>
		core.invoke(
			"video.report",
			{ generation: v().generation, event, positionSec },
			ui,
		);
	return { core, widgetId, v, play, report, progress, asked };
}

describe("the native video session", () => {
	it("plays a transcode from a position and restarts it to seek, reporting progress", async () => {
		const { core, v, play, report, progress, asked } = await setup();
		expect(await play("jf/film", { startSec: 120 })).toMatchObject({
			status: "ok",
		});
		expect(v()).toMatchObject({
			desired: "playing",
			src: {
				url: expect.stringMatching(/_media\/jf\/s-film-120$/),
				seek: "restart",
				startSec: 120,
			},
		});
		expect(core.state.get("media.session")).toMatchObject({
			active: true,
			source: "video",
		});
		await report("playing", 5);
		expect(v().positionSec).toBe(125);
		await core.invoke("media.seek", { seconds: 600 }, ui);
		await vi.advanceTimersByTimeAsync(10);
		expect(v().src?.url).toMatch(/s-film-600$/);
		expect(asked).toContainEqual({ id: "film", startSec: 600 });
		// MQTT reaches the hub's own session without a player.
		expect(await core.invoke("media.pause", {}, mqtt)).toMatchObject({
			status: "ok",
		});
		expect(v()).toMatchObject({ desired: "paused", pauseReason: "hub" });
		expect(progress.map((p) => [p.id, p.state])).toEqual(
			expect.arrayContaining([
				["film", "playing"],
				["film", "paused"],
			]),
		);
	});

	it("seeks a direct stream in the element", async () => {
		const { core, v, play } = await setup();
		await play("jf/direct", { startSec: 30 });
		expect(v()).toMatchObject({
			src: { seek: "range", startSec: 0 },
			seek: { seconds: 30 },
		});
		await core.invoke("media.seek", { seconds: 90 }, ui);
		expect(v().seek?.seconds).toBe(90);
		expect(v().src?.url).toMatch(/s-direct$/);
	});

	it("frees the tuner when live TV pauses, and rejoins live on play", async () => {
		const { core, v, play, progress, asked } = await setup();
		await play("jf/ch1", { live: true });
		expect(v()).toMatchObject({ live: true, src: { seek: "none" } });
		await core.invoke("media.pause", {}, ui);
		expect(v()).toMatchObject({ desired: "paused", src: null });
		expect(progress.at(-1)).toMatchObject({ id: "ch1", state: "stopped" });
		await core.invoke("media.play", {}, ui);
		await vi.advanceTimersByTimeAsync(10);
		expect(v().src?.url).toMatch(/s-live$/);
		expect(
			asked.filter((a) => (a as { channel?: string }).channel),
		).toHaveLength(2);
		expect(await core.invoke("media.seek", { seconds: 10 }, ui)).toMatchObject({
			status: "failed",
			code: "not-supported",
		});
	});

	it("is paused by the doorbell and resumed after it, and pauses the hub player", async () => {
		const { core, v, play } = await setup();
		await play("jf/film");
		await core.invoke(
			"notify.raise",
			{ urgency: "interrupt", title: "Door", key: "door" },
			ui,
		);
		expect(v()).toMatchObject({ desired: "paused", pauseReason: "doorbell" });
		await core.invoke("notify.dismiss", { key: "door" }, ui);
		await vi.advanceTimersByTimeAsync(10);
		expect(v().desired).toBe("playing");
		core.hubPlayer.onPlaying();
		expect(v()).toMatchObject({
			desired: "paused",
			pauseReason: "other-source",
		});
	});

	it("stops when its widget closes, and reports a failed stream", async () => {
		const { core, widgetId, v, play, report, progress } = await setup();
		await play("jf/broken");
		expect(v()).toMatchObject({ state: "error", desired: "stopped" });
		await play("jf/film");
		await report("playing", 1);
		await core.invoke("widget.close", { widgetId }, ui);
		expect(v()).toMatchObject({ desired: "stopped", src: null });
		expect(progress.at(-1)).toMatchObject({ id: "film", state: "stopped" });
		expect(core.state.get("media.session")).toMatchObject({ active: false });
	});
});

describe("the episode or channel beside what plays", () => {
	const episode = (
		season: number,
		n: number,
		extra: Partial<VideoItem> = {},
	): VideoItem => ({
		id: `s${season}e${n}`,
		kind: "episode",
		name: `Part ${season}.${n}`,
		seriesId: "series",
		seriesName: "Puppy Days",
		seasonId: `season${season}`,
		seasonNumber: season,
		episodeNumber: n,
		playable: true,
		...extra,
	});
	const seasons: Record<string, VideoItem[]> = {
		season0: [episode(0, 1)],
		season1: [
			episode(1, 1),
			episode(1, 2, { resumeSec: 90 }),
			episode(1, 3, { playable: false }),
		],
		season2: [episode(2, 1)],
	};
	const film: VideoItem = {
		id: "film",
		kind: "film",
		name: "Film",
		playable: true,
	};
	const channel = (id: string, now?: string): Channel => ({
		id,
		name: `Channel ${id}`,
		...(now
			? {
					now: {
						id: `p-${id}`,
						channelId: id,
						title: now,
						start: "2026-11-21T07:00:00Z",
						end: "2026-11-21T08:00:00Z",
						flags: {},
					},
				}
			: {}),
	});

	async function setup() {
		let ctx: PluginContext | undefined;
		/** Whether the provider answers what it is asked about an item, and when. */
		const items = { fail: false, wait: Promise.resolve() as Promise<unknown> };
		const read = (id: string) => {
			if (id === "series")
				return {
					item: { ...film, id, kind: "series" as const, playable: false },
					children: [0, 1, 2].map((n) => ({
						id: `season${n}`,
						kind: "season" as const,
						name: `Season ${n}`,
						seasonNumber: n,
						playable: false,
					})),
				};
			if (seasons[id]) return { item: { ...film, id }, children: seasons[id] };
			const found = Object.values(seasons)
				.flat()
				.find((e) => e.id === id);
			return { item: found ?? { ...film, id }, children: [] };
		};
		const tv: PluginDefinition = {
			pluginId: "tv",
			version: "1",
			provides: ["video.library", "tv.live"],
			start(c) {
				ctx = c;
				c.publish("video.library", {
					version: 1,
					libraries: [{ id: "shows", name: "Shows", kind: "series" }],
					presentation: "standard",
					features: { search: true, record: false },
					access: { allowed: true },
					updatedAt: "2026-11-26T18:00:00Z",
				});
			},
			queries: {
				"video.item": async (p) => {
					await items.wait;
					if (items.fail) throw new Error("away");
					return read((p as { id: string }).id);
				},
				"video.playback": (p) => {
					const { id, startSec } = p as { id: string; startSec?: number };
					return stream(`${id}-${startSec ?? 0}`, "restart", {
						startSec: startSec ?? 0,
						durationSec: 1200,
					});
				},
				"tv.playback": (p) =>
					stream((p as { channel: string }).channel, "none", { live: true }),
			},
		};
		const core = makeCore({
			pluginLauncher: inProcessLauncher({ tv: () => tv }, { media: true }),
		});
		core.plugins.add({
			instanceId: "tv",
			pluginId: "tv",
			entry: "in-process",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: "/tmp/tv",
		});
		const tick = () => vi.advanceTimersByTimeAsync(10);
		await tick();
		const channels = async (...list: Channel[]) => {
			ctx!.publish("tv.live", {
				version: 1,
				available: true,
				channels: list,
				features: { record: false },
				updatedAt: "2026-11-26T18:00:00Z",
			});
			await tick();
		};
		await channels(channel("a", "News"), channel("b"), channel("c", "Quiz"));
		const opened = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ type: "watch" },
			ui,
		);
		if (opened.status !== "ok") throw new Error("could not open watch");
		const { widgetId } = opened.value;
		/** "ok", or why not. */
		const run = async (
			commandId: string,
			args: object = {},
			as: typeof ui | typeof mqtt = ui,
		) => {
			const r = await core.invoke(commandId, args, as);
			await tick();
			return r.status === "ok"
				? "ok"
				: r.status === "failed"
					? r.code
					: r.status;
		};
		const play = (id: string, live = false) =>
			run("video.play", {
				widgetId,
				id: `tv/${id}`,
				title: id,
				...(live ? { live } : {}),
			});
		const v = () => core.state.get("media.video")!;
		const report = (event: string) =>
			run("video.report", {
				generation: v().generation,
				event,
				positionSec: 1200,
			});
		/** What plays: its title, its second line and where it starts. */
		const now = () => [v().title, v().detail, v().src?.startSec];
		return { core, run, play, v, now, report, items, channels, widgetId };
	}

	it("goes through a series, on into the next season, each part from where it was left", async () => {
		const { run, play, v, now } = await setup();
		await play("s1e1");
		expect(v()).toMatchObject({ next: { title: "Part 1.2" } });
		// Specials come before nothing.
		expect(v().previous).toBeUndefined();
		expect(await run("media.previous")).toBe("no-previous");
		expect(await run("media.next")).toBe("ok");
		expect(now()).toEqual(["Part 1.2", "Puppy Days · S1 E2", 90]);
		// The one after it cannot be played, so the next season's first is next.
		expect(v()).toMatchObject({
			next: { title: "Part 2.1" },
			previous: { title: "Part 1.1" },
		});
		expect(await run("media.next")).toBe("ok");
		expect(now()).toEqual(["Part 2.1", "Puppy Days · S2 E1", 0]);
		// The last one plays on when there is none after it.
		expect(v().next).toBeUndefined();
		expect(await run("media.next")).toBe("no-next");
		expect(now()).toEqual(["Part 2.1", "Puppy Days · S2 E1", 0]);
		expect(v().desired).toBe("playing");
		expect(await run("media.previous")).toBe("ok");
		expect(now()).toEqual(["Part 1.2", "Puppy Days · S1 E2", 90]);
	});

	it("goes round the channels as they are now, live", async () => {
		const { run, play, v, now, channels } = await setup();
		await play("a", true);
		expect(v()).toMatchObject({
			next: { title: "Channel b" },
			previous: { title: "Channel c" },
		});
		expect(await run("media.previous")).toBe("ok");
		expect(now()).toEqual(["Channel c", "Quiz", 0]);
		expect(v().live).toBe(true);
		expect(await run("media.next")).toBe("ok");
		expect(now()).toEqual(["Channel a", "News", 0]);
		await channels(channel("a"), channel("d"));
		expect(await run("media.next")).toBe("ok");
		expect(now()).toEqual(["Channel d", undefined, 0]);
		await channels(channel("d"));
		expect(await run("media.next")).toBe("no-next");
		// No longer among them.
		await channels(channel("a"), channel("b"));
		expect(await run("media.previous")).toBe("no-previous");
		expect(now()).toEqual(["Channel d", undefined, 0]);
	});

	it("leaves a film alone, and says so when its library is away", async () => {
		const { run, play, v, items } = await setup();
		await play("film");
		expect(await run("media.next")).toBe("no-next");
		expect(await run("media.previous")).toBe("no-previous");
		items.fail = true;
		await play("s1e1");
		expect(v().next).toBeUndefined();
		expect(await run("media.next")).toBe("unavailable");
		expect(v()).toMatchObject({ title: "s1e1", desired: "playing" });
		// Asked again each time, so it works once the library is back.
		items.fail = false;
		expect(await run("media.next")).toBe("ok");
		expect(v().title).toBe("Part 1.2");
	});

	it.each(["ended", "error"])(
		"goes on from one that %s, which then no longer shows",
		async (event) => {
			const { run, play, v, report } = await setup();
			await play("s1e1");
			await report(event);
			expect(v().desired).toBe("stopped");
			expect(await run("media.next")).toBe("ok");
			expect(v()).toMatchObject({ title: "Part 1.2", desired: "playing" });
			await report(event);
			expect(await run("media.stop")).toBe("ok");
			expect(v().state).toBe("stopped");
			expect(await run("media.next")).toBe("nothing-playing");
		},
	);

	it("gives way to what someone chose or stopped while it was looking", async () => {
		const { run, play, v, items } = await setup();
		for (const [other, title, desired] of [
			[() => play("film"), "film", "playing"],
			[() => run("media.stop"), "s1e1", "stopped"],
		] as const) {
			await play("s1e1");
			let answer = () => {};
			items.wait = new Promise<void>((done) => (answer = done));
			const skip = run("media.next");
			await other();
			answer();
			await skip;
			expect(v()).toMatchObject({ title, desired });
			items.wait = Promise.resolve();
		}
	});

	it("stays muted for the one beside it and another audio track, not for another choice", async () => {
		const { run, play, v } = await setup();
		await play("s1e1");
		await run("media.mute", { muted: true });
		await run("media.next");
		expect(v()).toMatchObject({ title: "Part 1.2", muted: true });
		await play("s1e2");
		expect(v().muted).toBe(true);
		await play("film");
		expect(v().muted).toBe(false);
	});

	it("has buttons that never reach something else that plays (video.media)", async () => {
		const { core, run, play, v, widgetId } = await setup();
		const media = (args: object, as?: typeof mqtt) =>
			run("video.media", { widgetId, ...args }, as);
		expect(await media({ action: "play" })).toBe("nothing-playing");
		await play("s1e1");
		await media({ action: "pause" });
		core.cast.receive("dlna", "cast.load", {
			ref: "c1",
			mediaClass: "audio",
			sender: "Phone",
		});
		core.cast.transport("play", undefined, "sender");
		const cast = () => core.state.get("media.cast")!.desired;
		expect(await media({ action: "seek", seconds: 300 })).toBe("ok");
		expect(v()).toMatchObject({ desired: "paused", positionSec: 300 });
		expect(cast()).toBe("playing");
		expect(await media({ action: "seek" })).toBe("invalid-args");
		expect(await media({ action: "play" })).toBe("ok");
		expect([v().desired, cast()]).toEqual(["playing", "paused"]);
		expect(await media({ action: "next" })).toBe("ok");
		expect(await media({ action: "previous" })).toBe("ok");
		expect(v().title).toBe("Part 1.1");
		expect(await media({ action: "stop", widgetId: "other" })).toBe(
			"nothing-playing",
		);
		expect(await media({ action: "stop" }, mqtt)).toBe("rejected");
		expect(await media({ action: "stop" })).toBe("ok");
		expect(v().state).toBe("stopped");
	});
});

describe("a photo provider's video (Immich)", () => {
	const photos = (progress: unknown[]): PluginDefinition => ({
		pluginId: "pics",
		version: "1",
		provides: ["photos"],
		start() {},
		queries: {
			"photos.get": (p) => {
				const { id } = p as { id: string };
				return {
					id,
					kind: id === "pic" ? "image" : "video",
					takenAt: "2024-08-11T13:32:00",
					width: 4,
					height: 3,
					image: { small: `${id}:s`, screen: `${id}:m`, full: `${id}:l` },
					...(id === "pic" ? {} : { video: `${id}:video`, durationMs: 9000 }),
					people: [],
					tags: [],
					albums: [],
				};
			},
		},
		onProgress: (p) => void progress.push(p),
	});

	it("plays as a hub source, seeks by range, pauses for the door, and reports nothing", async () => {
		const progress: unknown[] = [];
		const core = makeCore({
			pluginLauncher: inProcessLauncher(
				{ pics: () => photos(progress) },
				{ media: true },
			),
		});
		core.plugins.add({
			instanceId: "im",
			pluginId: "pics",
			entry: "x",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: "",
		});
		await vi.advanceTimersByTimeAsync(10);
		const opened = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ type: "photos", target: { zone: "adult" } },
			ui,
		);
		if (opened.status !== "ok") throw new Error("not opened");
		const { widgetId } = opened.value;
		const play = (id: string) =>
			core.invoke(
				"video.play",
				{ widgetId, id, photo: true, title: "Video" },
				ui,
			);
		const video = () => core.state.get("media.video")!;
		expect((await play("im/clip")).status).toBe("ok");
		expect(video()).toMatchObject({
			photo: true,
			desired: "playing",
			durationSec: 9,
			src: { seek: "range", url: expect.stringMatching(/im\/clip:video$/) },
		});
		expect(core.state.get("media.session")).toMatchObject({
			source: "video",
			title: "Video",
		});
		await core.invoke("media.seek", { seconds: 4 }, mqtt);
		expect(video().seek).toMatchObject({ seconds: 4 });
		await core.invoke(
			"notify.raise",
			{ urgency: "interrupt", title: "Door", key: "door" },
			ui,
		);
		expect(video()).toMatchObject({
			desired: "paused",
			pauseReason: "doorbell",
		});
		await core.invoke("notify.dismiss", { key: "door" }, ui);
		expect(video().desired).toBe("playing");
		expect(progress).toEqual([]);
		// The photos have their own next and previous.
		expect(await core.invoke("media.next", {}, ui)).toMatchObject({
			status: "failed",
			code: "cannot-skip",
		});
		expect(video().desired).toBe("playing");
		await play("im/pic");
		expect(video()).toMatchObject({ state: "error", error: "cannot-play" });
		core.stop();
	});
});
