import { inProcessLauncher } from "@skyhold/core";
import type {
	MediaProgressParams,
	PluginDefinition,
	Programme,
	VideoItem,
} from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buttonByText, mountApp, settle } from "./helpers";

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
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

type FakeOptions = { kids?: boolean; allowed?: boolean; recordings?: boolean };

function fakeVideo(
	options: FakeOptions,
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
				rows: [
					{ channelId: "c1", programmes: [programme] },
					{
						channelId: "c2",
						programmes: [
							{ ...programme, id: "p2", channelId: "c2", title: "Cartoons" },
						],
					},
				],
			}),
			"tv.programme": () => ({ programme }),
			"tv.recordings": () =>
				options.recordings
					? {
							timers: [
								{
									id: "dev/t1",
									programmeId: "p1",
									channelId: "c1",
									title: "Quiz Night",
									start: programme.start,
									end: programme.end,
									state: "scheduled" as const,
								},
							],
							series: [{ id: "dev/sr1", title: "Puppy Days" }],
						}
					: { timers: [], series: [] },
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
					...(options.recordings
						? [{ id: "rec", name: "Recordings", kind: "recordings" as const }]
						: []),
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
				updatedAt: "2026-01-01T08:00:00Z",
			});
			ctx.publish("tv.live", {
				version: 1,
				available: true,
				channels: [
					{ id: "c1", number: "1", name: "One", now: programme },
					{
						id: "c2",
						number: "2",
						name: "Two",
						now: { ...programme, id: "p2", channelId: "c2", title: "Cartoons" },
					},
				],
				features: { record: !options.kids },
				updatedAt: "2026-01-01T08:00:00Z",
			});
		},
	};
}

async function mount(options: FakeOptions = {}) {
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

/** Let the widget's queries and the core's commands finish. */
const wait = async (rounds = 5) => {
	for (let i = 0; i < rounds; i++) {
		await new Promise((r) => setTimeout(r, 20));
		await settle();
	}
};
const tab = async (
	frame: () => ReturnType<Awaited<ReturnType<typeof mount>>["frame"]>,
	name: string,
) => {
	await frame()
		.findAll('[role="tab"]')
		.find((b) => b.text() === name)!
		.trigger("click");
	await wait(2);
};

describe("the Watch widget, browsing and playing", () => {
	it("opens a series, plays an episode and offers the next one when it ends", async () => {
		const { frame, core } = await mount();
		await tab(frame, "Series");
		await buttonByText(frame() as never, "Puppy Days").trigger("click");
		await wait();
		const item = frame().get("[data-watch-item]");
		expect(item.text()).toContain("Episode 1");
		expect(item.text()).toContain("Episode 2");
		// An episode in the list plays at once.
		await buttonByText(frame() as never, "Episode 1").trigger("click");
		await wait();
		expect(core.state.get("media.video")).toMatchObject({
			title: "Episode 1",
			detail: expect.stringContaining("Puppy Days"),
		});
		// The episode ends: the next one counts down, and can be played at once.
		const video = frame().get("video").element as HTMLVideoElement;
		video.dispatchEvent(new Event("ended"));
		await wait();
		expect(frame().get("[data-watch-player]").text()).toContain("Episode 2");
		await buttonByText(frame() as never, "Play now").trigger("click");
		await wait();
		expect(core.state.get("media.video")).toMatchObject({ title: "Episode 2" });
		core.stop();
	});

	it("plays the next episode by itself once the countdown is over", async () => {
		const { frame, core } = await mount();
		await tab(frame, "Series");
		await buttonByText(frame() as never, "Puppy Days").trigger("click");
		await wait();
		await buttonByText(frame() as never, "Episode 1").trigger("click");
		await wait();
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		(frame().get("video").element as HTMLVideoElement).dispatchEvent(
			new Event("ended"),
		);
		await wait();
		const title = () => core.state.get("media.video")!.title;
		vi.advanceTimersByTime(9_000);
		await wait(1);
		expect(title()).toBe("Episode 1");
		vi.advanceTimersByTime(1_000);
		await wait();
		expect(title()).toBe("Episode 2");
		core.stop();
	});

	it("keeps up with someone who asks for the next one elsewhere", async () => {
		const { frame, core } = await mount();
		await tab(frame, "Series");
		await buttonByText(frame() as never, "Puppy Days").trigger("click");
		await wait();
		await buttonByText(frame() as never, "Episode 1").trigger("click");
		await wait();
		const widgetId = frame().attributes("data-widget-id")!;
		const kept = () =>
			core.state.get(`widgets.instances.${widgetId}.snapshot.playing`);
		expect(kept()).toMatchObject({ id: "dev/e1", title: "Episode 1" });
		expect(
			await core.invoke("media.next", {}, { channel: "ui", source: "ui" }),
		).toMatchObject({ status: "ok" });
		await wait();
		expect(frame().get("[data-watch-player]").text()).toContain("Episode 2");
		// What it offers to carry on with later.
		expect(kept()).toMatchObject({ id: "dev/e2", title: "Episode 2" });
		core.stop();
	});

	it("mutes a film beside its volume, and keeps the way back in sight", async () => {
		const { frame, core } = await mount();
		await tab(frame, "Films");
		await buttonByText(frame() as never, "The Lighthouse Keeper").trigger(
			"click",
		);
		await wait();
		await frame().get('[data-watch="resume"]').trigger("click");
		await wait();
		const video = frame().get("video").element as HTMLVideoElement;
		const bar = () => frame().get(".player__bar").element as HTMLElement;
		await frame().get(".player__bar [data-media-mute]").trigger("click");
		await wait(1);
		expect(video.muted).toBe(true);
		expect(frame().find(".player__muted").exists()).toBe(false);
		// The buttons hide after a while; the one for the sound stays.
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		frame()
			.get("[data-watch-player]")
			.element.dispatchEvent(new Event("pointerdown"));
		vi.advanceTimersByTime(4_000);
		vi.useRealTimers();
		await wait(1);
		expect(bar().style.display).toBe("none");
		await frame().get(".player__muted").trigger("click");
		await wait(1);
		expect(video.muted).toBe(false);
		expect(frame().find(".player__muted").exists()).toBe(false);
		core.stop();
	});

	it("says so when the next channel cannot be started", async () => {
		const { frame, core, wrapper } = await mount();
		await buttonByText(frame() as never, "News at Now").trigger("click");
		await wait(3);
		await buttonByText(
			frame().get("[data-watch-programme]") as never,
			"Watch",
		).trigger("click");
		await wait();
		vi.spyOn(core.video, "skip").mockRejectedValue(new Error("away"));
		await frame().get('[data-watch="channel-up"]').trigger("click");
		await wait(2);
		expect(wrapper.text()).toContain("That did not work. Try again.");
		expect(core.state.get("media.video")).toMatchObject({ title: "One" });
		core.stop();
	});

	it("opens a series' next episode and plays it", async () => {
		const { frame, core } = await mount();
		await tab(frame, "Series");
		await buttonByText(frame() as never, "Puppy Days").trigger("click");
		await wait();
		await buttonByText(frame() as never, "Next episode").trigger("click");
		await wait();
		expect(frame().get("[data-watch-item]").text()).toContain("Episode 2");
		await frame().get('[data-watch="play"]').trigger("click");
		await wait();
		expect(core.state.get("media.video")).toMatchObject({ title: "Episode 2" });
		core.stop();
	});

	it("lets the countdown to the next episode be cancelled", async () => {
		const { frame, core } = await mount();
		await tab(frame, "Series");
		await buttonByText(frame() as never, "Puppy Days").trigger("click");
		await wait();
		await buttonByText(frame() as never, "Episode 1").trigger("click");
		await wait();
		(frame().get("video").element as HTMLVideoElement).dispatchEvent(
			new Event("ended"),
		);
		await wait();
		await buttonByText(
			frame().get("[data-watch-player]") as never,
			"Cancel",
		).trigger("click");
		await wait(2);
		expect(frame().get("[data-watch-player]").text()).not.toContain("Play now");
		core.stop();
	});

	it("watches live TV from the guide, changes channel and stops for the guide", async () => {
		const { frame, core } = await mount();
		await buttonByText(frame() as never, "News at Now").trigger("click");
		await wait(3);
		await buttonByText(
			frame().get("[data-watch-programme]") as never,
			"Watch",
		).trigger("click");
		await wait();
		expect(core.state.get("media.video")).toMatchObject({
			live: true,
			title: "One",
			detail: "News at Now",
		});
		const player = () => frame().get("[data-watch-player]");
		await player().get('button[aria-label="Next channel"]').trigger("click");
		await wait();
		expect(core.state.get("media.video")).toMatchObject({ title: "Two" });
		await player()
			.get('button[aria-label="Previous channel"]')
			.trigger("click");
		await wait();
		expect(core.state.get("media.video")).toMatchObject({ title: "One" });
		await buttonByText(player() as never, "Guide").trigger("click");
		await wait();
		expect(frame().find("[data-watch-player]").exists()).toBe(false);
		expect(core.state.get("media.video")?.desired ?? "stopped").toBe("stopped");
		core.stop();
	});

	it("says a recording could not be set when the source refuses", async () => {
		const { frame, core, wrapper } = await mount();
		await buttonByText(frame() as never, "News at Now").trigger("click");
		await wait(3);
		await frame().get('[data-watch="record"]').trigger("click");
		await wait();
		expect(wrapper.text()).toContain("Jellyfin did not accept that");
		await buttonByText(frame() as never, "Record series").trigger("click");
		await wait();
		await buttonByText(frame() as never, "Back").trigger("click");
		await wait(2);
		expect(frame().find("[data-watch-programme]").exists()).toBe(false);
		core.stop();
	});

	it("lists recordings and series recordings, each with Cancel", async () => {
		const { frame, core } = await mount({ recordings: true });
		await tab(frame, "Recordings");
		expect(frame().text()).toContain("Quiz Night");
		expect(frame().text()).toContain("Puppy Days");
		const cancels = frame()
			.findAll("button")
			.filter((b) => b.text() === "Cancel");
		expect(cancels).toHaveLength(2);
		await cancels[0]!.trigger("click");
		await cancels[1]!.trigger("click");
		await wait();
		expect(frame().text()).toContain("Quiz Night");
		core.stop();
	});

	it("searches, filters by genre, and stops playback", async () => {
		const { frame, core } = await mount();
		await tab(frame, "Films");
		await buttonByText(frame() as never, "Family").trigger("click");
		await wait();
		await buttonByText(frame() as never, "All").trigger("click");
		await wait();
		await tab(frame, "Search");
		await frame().get('input[type="search"]').setValue("lighthouse");
		await frame().get("form").trigger("submit");
		await wait();
		await frame()
			.get(".watch__posters")
			.findAll("button")
			.find((b) => b.text().includes("The Lighthouse Keeper"))!
			.trigger("click");
		await wait();
		await buttonByText(frame() as never, "Start from the beginning").trigger(
			"click",
		);
		await wait();
		expect(core.state.get("media.video")).toMatchObject({
			title: "The Lighthouse Keeper",
		});
		// Audio and subtitle choices replay from where it is.
		await buttonByText(
			frame().get("[data-watch-player]") as never,
			"Audio",
		).trigger("click");
		await wait(2);
		await buttonByText(frame() as never, "Français").trigger("click");
		await wait();
		await buttonByText(
			frame().get("[data-watch-player]") as never,
			"Subtitles",
		).trigger("click");
		await wait(2);
		await buttonByText(frame() as never, "Off").trigger("click");
		await wait();
		await frame().get('[data-watch="stop"]').trigger("click");
		await wait();
		expect(core.state.get("media.video")?.desired ?? "stopped").toBe("stopped");
		expect(frame().find("[data-watch-player]").exists()).toBe(false);
		core.stop();
	});

	it("offers Try again after a playback error", async () => {
		const { frame, core } = await mount();
		await tab(frame, "Films");
		await buttonByText(frame() as never, "The Lighthouse Keeper").trigger(
			"click",
		);
		await wait();
		await frame().get('[data-watch="resume"]').trigger("click");
		await wait();
		(frame().get("video").element as HTMLVideoElement).dispatchEvent(
			new Event("error"),
		);
		await wait();
		expect(frame().find("[data-watch-error]").exists()).toBe(true);
		await buttonByText(frame() as never, "Try again").trigger("click");
		await wait();
		expect(core.state.get("media.video")).toMatchObject({
			title: "The Lighthouse Keeper",
			state: expect.not.stringMatching(/^error$/),
		});
		core.stop();
	});

	it("keeps watching, opens a series and watches TV in the kids presentation", async () => {
		const { frame, core } = await mount({ kids: true });
		await buttonByText(frame() as never, "Puppy Days").trigger("click");
		await wait();
		expect(frame().text()).toContain("Episode 2");
		await buttonByText(frame() as never, "Back").trigger("click");
		await wait();
		await buttonByText(frame() as never, "On TV now").trigger("click");
		await wait(2);
		expect(frame().text()).toContain("Cartoons");
		await buttonByText(frame() as never, "Back").trigger("click");
		await wait(2);
		await buttonByText(frame() as never, "Keep watching").trigger("click");
		await wait();
		expect(core.state.get("media.video")?.desired).toBe("playing");
		core.stop();
	});

	it("offers to carry on with what was playing when it comes back", async () => {
		const { frame, core } = await mount();
		const widgetId = frame().attributes("data-widget-id")!;
		await core.invoke(
			"widget.snapshot",
			{
				widgetId,
				snapshot: {
					tab: "films",
					playing: {
						id: "dev/f1",
						positionSec: 60,
						title: "The Lighthouse Keeper",
					},
				},
			},
			{ channel: "ui", source: "ui" },
		);
		await wait();
		await buttonByText(frame() as never, "Carry on").trigger("click");
		await wait();
		expect(core.state.get("media.video")).toMatchObject({
			title: "The Lighthouse Keeper",
		});
		core.stop();
	});
});
