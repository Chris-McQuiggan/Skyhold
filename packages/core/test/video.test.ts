import type {
	MediaProgressParams,
	PluginDefinition,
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
		await play("im/pic");
		expect(video()).toMatchObject({ state: "error", error: "cannot-play" });
		core.stop();
	});
});
