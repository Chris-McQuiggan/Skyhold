import { inProcessLauncher } from "@skyhold/core";
import type {
	MediaProgressParams,
	PluginDefinition,
	Programme,
	VideoItem,
} from "@skyhold/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { buttonByText, mountApp, settle } from "./helpers";

afterEach(() => {
	document.body.innerHTML = "";
});

const img = (id: string) => ({
	small: `${id}-s`,
	screen: `${id}-m`,
	full: `${id}-l`,
});
const film: VideoItem = {
	id: "f1",
	kind: "film",
	name: "The Lighthouse Keeper",
	runtimeSec: 5400,
	resumeSec: 2520,
	poster: img("f1"),
	playable: true,
};
const series: VideoItem = {
	id: "s1",
	kind: "series",
	name: "Puppy Days",
	poster: img("s1"),
	playable: false,
};
const episode = (n: number, played: boolean): VideoItem => ({
	id: `e${n}`,
	kind: "episode",
	name: `Episode ${n}`,
	seriesId: "s1",
	seriesName: "Puppy Days",
	seasonId: "se1",
	seasonNumber: 1,
	episodeNumber: n,
	runtimeSec: 420,
	played,
	playable: true,
});

function fakeVideo(
	options: { kids?: boolean; allowed?: boolean },
	progress: MediaProgressParams[],
): PluginDefinition {
	const half = Math.floor(Date.now() / 1_800_000) * 1_800_000;
	const programme: Programme = {
		id: "p1",
		channelId: "c1",
		title: "News at Now",
		start: new Date(half).toISOString(),
		end: new Date(half + 1_800_000).toISOString(),
		flags: { series: true },
	};
	return {
		pluginId: "dev-video",
		version: "0",
		provides: ["video.library", "tv.live"],
		queries: {
			"video.home": () => ({
				continueWatching: [film],
				nextUp: [episode(2, false)],
				recentlyAdded: [],
				recentlyRecorded: [],
			}),
			"video.list": (p) => ({
				items:
					(p as { library: string }).library === "films" ? [film] : [series],
				genres: ["Family"],
			}),
			"video.item": (p) => {
				const id = (p as { id: string }).id;
				if (id === "s1" || id === "se1")
					return {
						item: series,
						children: [episode(1, true), episode(2, false)],
						nextUp: "e2",
					};
				if (id.startsWith("e"))
					return { item: episode(Number(id.slice(1)), false), children: [] };
				return { item: film, children: [] };
			},
			"video.search": () => ({ items: [film] }),
			"video.playback": (p) => {
				const { startSec } = p as { startSec?: number };
				return {
					ref: `st-${startSec ?? 0}`,
					seek: "restart",
					startSec: startSec ?? 0,
					durationSec: 5400,
					audioTracks: [
						{ index: 1, label: "English", default: true },
						{ index: 2, label: "Français" },
					],
					audioTrack: 1,
					textTracks: [
						{ index: 3, kind: "subtitles", label: "English", ref: "st-sub" },
					],
				};
			},
			"tv.guide": () => ({
				rows: [{ channelId: "c1", programmes: [programme] }],
			}),
			"tv.programme": () => ({ programme }),
			"tv.recordings": () => ({ timers: [], series: [] }),
			"tv.playback": () => ({
				ref: "live",
				seek: "none",
				live: true,
				audioTracks: [],
				textTracks: [],
			}),
		},
		onProgress: (p) => void progress.push(p),
		start(ctx) {
			ctx.publish("video.library", {
				version: 1,
				libraries: [
					{ id: "films", name: "Films", kind: "films" },
					{ id: "shows", name: "Shows", kind: "series" },
				],
				presentation: options.kids ? "kids" : "standard",
				features: { search: !options.kids, record: !options.kids },
				access:
					options.allowed === false
						? {
								allowed: false,
								nextAllowedAt: new Date(half + 3_600_000).toISOString(),
							}
						: { allowed: true },
				updatedAt: "x",
			});
			ctx.publish("tv.live", {
				version: 1,
				available: true,
				channels: [{ id: "c1", number: "1", name: "One", now: programme }],
				features: { record: !options.kids },
				updatedAt: "x",
			});
		},
	};
}

async function mount(options: { kids?: boolean; allowed?: boolean } = {}) {
	await import("../src/widgets/watch/WatchWidget.vue");
	const progress: MediaProgressParams[] = [];
	const app = await mountApp({
		pluginLauncher: inProcessLauncher(
			{ "dev-video": () => fakeVideo(options, progress) },
			{ media: true },
		),
	});
	app.core.plugins.add({
		instanceId: "dev",
		pluginId: "dev-video",
		entry: "x",
		settings: {},
		credentials: {},
		grants: [],
		dataDir: "",
	});
	await settle();
	await app.core.invoke(
		"widget.open",
		{ type: "watch", target: { zone: "adult" } },
		{ channel: "ui", source: "ui" },
	);
	for (let i = 0; i < 10; i++) {
		await new Promise((r) => setTimeout(r, 20));
		await settle();
	}
	const frame = () => app.wrapper.get('[data-widget-type="watch"]');
	return { ...app, frame, progress };
}

describe("the Watch widget", () => {
	it("shows the guide first, with continue watching at the bottom", async () => {
		const { frame, core } = await mount();
		expect(frame().find("[data-watch-guide]").exists()).toBe(true);
		expect(frame().text()).toContain("News at Now");
		expect(frame().get("[data-watch-continue]").text()).toContain(
			"Continue watching",
		);
		const tabs = frame()
			.findAll('[role="tab"]')
			.map((b) => b.text());
		expect(tabs).toEqual(["Guide", "Films", "Series", "Search"]);
		core.stop();
	});

	it("offers to resume a film and plays it in the widget, holding the view", async () => {
		const { frame, core } = await mount();
		await buttonByText(frame() as never, "Films").trigger("click");
		await settle();
		await buttonByText(frame() as never, "The Lighthouse Keeper").trigger(
			"click",
		);
		await settle();
		expect(frame().get("[data-watch-item]").text()).toContain(
			"Start from the beginning",
		);
		await frame().get('[data-watch="resume"]').trigger("click");
		for (let i = 0; i < 5; i++) {
			await new Promise((r) => setTimeout(r, 20));
			await settle();
		}
		const session = core.state.get("media.video")!;
		expect(session).toMatchObject({
			title: "The Lighthouse Keeper",
			desired: "playing",
			src: {
				url: expect.stringMatching(/_media\/dev\/st-2520$/),
				seek: "restart",
			},
		});
		const video = frame().get("video").element as HTMLVideoElement;
		expect(video.getAttribute("src")).toMatch(/st-2520$/);
		expect(frame().findAll("track")).toHaveLength(1);
		expect(core.state.get(`widgets.instances.${session.widgetId}.holds`)).toBe(
			true,
		);
		expect(core.state.get("media.session")).toMatchObject({
			active: true,
			source: "video",
		});
		await frame().get('[data-watch="toggle"]').trigger("click");
		await settle();
		expect(core.state.get("media.video")!.desired).toBe("paused");
		core.stop();
	});

	it("opens a programme from the guide with Watch and Record", async () => {
		const { frame, core } = await mount();
		await buttonByText(frame() as never, "News at Now").trigger("click");
		for (let i = 0; i < 3; i++) await settle();
		const details = frame().get("[data-watch-programme]");
		expect(details.text()).toContain("Watch");
		expect(details.text()).toContain("Record series");
		expect(details.find('[data-watch="record"]').exists()).toBe(true);
		core.stop();
	});

	it("shows the kids presentation: posters, Keep watching and On TV now, no guide", async () => {
		const { frame, core } = await mount({ kids: true });
		expect(frame().find("[data-watch-kids]").exists()).toBe(true);
		expect(frame().find("[data-watch-guide]").exists()).toBe(false);
		expect(frame().text()).toContain("Puppy Days");
		expect(frame().text()).toContain("Keep watching");
		expect(frame().text()).toContain("On TV now");
		expect(frame().text()).not.toContain("Record");
		core.stop();
	});

	it("says 'Not now' outside the access schedule", async () => {
		const { frame, core } = await mount({ kids: true, allowed: false });
		expect(frame().get("[data-watch-notnow]").text()).toContain("Not now");
		core.stop();
	});

	it("shows native video in the Now playing element", async () => {
		await import("../src/widgets/music/NowPlayingWidget.vue");
		const progress: MediaProgressParams[] = [];
		const { wrapper, core } = await mountApp({
			pluginLauncher: inProcessLauncher(
				{ "dev-video": () => fakeVideo({}, progress) },
				{ media: true },
			),
		});
		core.plugins.add({
			instanceId: "dev",
			pluginId: "dev-video",
			entry: "x",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: "",
		});
		await settle();
		await core.invoke(
			"video.play",
			{ widgetId: "elsewhere", id: "dev/f1", title: "The Lighthouse Keeper" },
			{ channel: "ui", source: "ui" },
		);
		await settle();
		const np = wrapper.get("[data-video-now-playing]");
		expect(np.text()).toContain("The Lighthouse Keeper");
		await np.get('button[aria-label="Pause"]').trigger("click");
		await settle();
		expect(core.state.get("media.video")!.desired).toBe("paused");
		core.stop();
	});
});
