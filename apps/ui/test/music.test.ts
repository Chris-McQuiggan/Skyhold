import { inProcessLauncher } from "@skyhold/core";
import type { MediaItem, MediaPlayer, PluginDefinition } from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buttonByText, fakeState, mountApp, settle } from "./helpers";

afterEach(() => {
	vi.restoreAllMocks();
	document.body.innerHTML = "";
});

/** Every command the panel sends from now on, none of which runs. */
function record(core: Awaited<ReturnType<typeof mountApp>>["core"]) {
	const sent: unknown[] = [];
	vi.spyOn(core.commands, "invoke").mockImplementation(async (id, args) => {
		sent.push([id, args]);
		return { status: "ok", value: undefined as never };
	});
	return sent;
}

const album: MediaItem = {
	id: "a1",
	kind: "album",
	name: "Blue",
	artists: ["Joni"],
	playable: true,
};
const track = (n: number): MediaItem => ({
	id: `t${n}`,
	kind: "track",
	name: `Track ${n}`,
	durationSec: 200,
	playable: true,
});

function fakeMedia(received: unknown[]): PluginDefinition {
	const players: MediaPlayer[] = [
		{
			id: "kitchen",
			name: "Kitchen speaker",
			type: "speaker",
			available: true,
			room: true,
			state: "playing",
			volume: 40,
			item: { title: "Track 1", artists: ["Joni"], durationSec: 200 },
			positionSec: 30,
			positionAt: Date.now(),
			controls: { next: true, previous: false, seek: true },
		},
		{
			id: "lounge",
			name: "Lounge",
			type: "speaker",
			available: true,
			state: "idle",
		},
	];
	const record = (c: string) => (args: unknown) =>
		void received.push([c, args]);
	return {
		pluginId: "dev-media",
		version: "0",
		provides: ["media.library", "media.players"],
		commands: Object.fromEntries(
			[
				"media.play",
				"media.pause",
				"media.enqueue",
				"media.next",
				"media.seek",
				"media.volume",
				"media.shuffle",
				"media.repeat",
				"media.queue-play",
				"media.queue-remove",
			].map((c) => [c, record(c)]),
		),
		queries: {
			"media.recent": () => ({ items: [album] }),
			"media.list": () => ({ items: [album] }),
			"media.item": () => ({ item: album, children: [track(1), track(2)] }),
			"media.search": () => ({ items: [album] }),
			"media.queue": () => ({
				currentIndex: 0,
				entries: [1, 2, 3].map((n) => ({
					id: `q${n}`,
					item: track(n),
					index: n - 1,
				})),
			}),
		},
		start(ctx) {
			ctx.publish("media.library", {
				version: 1,
				categories: ["album", "track"],
				features: { searchSources: true },
				updatedAt: "2026-01-01T08:00:00Z",
			});
			ctx.publish("media.players", {
				version: 1,
				players,
				updatedAt: "2026-01-01T08:00:00Z",
			});
		},
	};
}

async function mount() {
	await import("../src/widgets/music/MusicWidget.vue");
	const received: unknown[] = [];
	const app = await mountApp({
		pluginLauncher: inProcessLauncher({
			"dev-media": () => fakeMedia(received),
		}),
	});
	app.core.plugins.add({
		instanceId: "dev",
		pluginId: "dev-media",
		entry: "x",
		settings: {},
		credentials: {},
		grants: [],
		dataDir: "",
	});
	await settle();
	return { ...app, received };
}

describe("Now playing and Music", () => {
	it("shows the room player in Now playing and pauses it", async () => {
		const { wrapper, core, received } = await mount();
		const element = wrapper.get('[data-widget-type="now-playing"]');
		expect(element.text()).toContain("Track 1");
		expect(element.text()).toContain("Kitchen speaker");
		await element.get('button[aria-label="Pause"]').trigger("click");
		await settle();
		expect(received).toEqual([["media.pause", { player: "kitchen" }]]);
		core.stop();
	});

	it("seeks when the progress bar is dragged and let go", async () => {
		const { wrapper, core, received } = await mount();
		const element = wrapper.get('[data-widget-type="now-playing"]');
		const bar = element.get<HTMLInputElement>('input[type="range"]');
		bar.element.value = "120";
		await bar.trigger("input");
		expect(element.text()).toContain("2:00");
		await bar.trigger("change");
		await settle();
		expect(received.at(-1)).toEqual([
			"media.seek",
			{ player: "kitchen", seconds: 120 },
		]);
		core.stop();
	});

	it("opens an album and plays a track from it on the chosen player", async () => {
		const { wrapper, core, received } = await mount();
		await core.invoke(
			"widget.open",
			{ type: "music", target: { zone: "adult" } },
			{ channel: "ui", source: "ui" },
		);
		await new Promise((r) => setTimeout(r, 100));
		await settle();
		const frame = () => wrapper.get('[data-widget-type="music"]');
		expect(frame().text()).toContain("on Kitchen speaker");
		await frame().get(".music__card").trigger("click");
		await settle();
		expect(frame().text()).toContain("Track 2");
		await buttonByText(frame() as never, "Track 2").trigger("click");
		await settle();
		expect(received.at(-1)).toEqual([
			"media.enqueue",
			{ player: "kitchen", item: "a1", mode: "play", startItem: "t2" },
		]);
		core.stop();
	});

	it("sets the player's volume from a slider laid over the bar", async () => {
		const { wrapper, core, received } = await mount();
		await core.invoke(
			"widget.open",
			{ type: "music", target: { zone: "adult" } },
			{ channel: "ui", source: "ui" },
		);
		await new Promise((r) => setTimeout(r, 100));
		await settle();
		const frame = () => wrapper.get('[data-widget-type="music"]');
		// Volume and the player choice are icons, so the bar's buttons keep one line.
		expect(frame().get("[data-music-choose-player]").text()).toBe("");
		expect(frame().find("[data-music-volume-panel]").exists()).toBe(false);
		await frame().get("[data-music-volume]").trigger("click");
		await settle();
		const slider = frame().get<HTMLInputElement>(
			'[data-music-volume-panel] input[type="range"]',
		);
		expect(slider.element.value).toBe("40");
		slider.element.value = "65";
		await slider.trigger("input");
		await slider.trigger("change");
		await settle();
		expect(received.at(-1)).toEqual([
			"media.volume",
			{ player: "kitchen", level: 65 },
		]);
		await frame()
			.get('[data-music-volume-panel] button[aria-label="Close"]')
			.trigger("click");
		await settle();
		expect(frame().find("[data-music-volume-panel]").exists()).toBe(false);
		core.stop();
	});

	it("mutes what this hub plays beside its volume, and one touch turns the sound on", async () => {
		await import("../src/widgets/music/MusicWidget.vue");
		// A library without speakers of its own plays on this hub.
		const { wrapper, core } = await mountApp({
			pluginLauncher: inProcessLauncher({
				"dev-media": () => ({
					...fakeMedia([]),
					provides: ["media.library"],
					start: (ctx) =>
						ctx.publish("media.library", {
							version: 1,
							categories: ["album"],
							features: { searchSources: false },
							updatedAt: "2026-01-01T08:00:00Z",
						}),
				}),
			}),
		});
		core.plugins.add({
			instanceId: "dev",
			pluginId: "dev-media",
			entry: "x",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: "",
		});
		const play = async (muted: boolean) => {
			fakeState(core, "media.hubPlayer", {
				queue: [{ id: "dev/t1", title: "Track 1", spoken: false, rate: 1 }],
				index: 0,
				state: "playing",
				desired: "playing",
				positionSec: 1,
				measuredAt: Date.now(),
				muted,
				repeat: "off",
				src: null,
			});
			await settle();
		};
		await play(false);
		await core.invoke(
			"widget.open",
			{ type: "music", target: { zone: "adult" } },
			{ channel: "ui", source: "ui" },
		);
		await new Promise((r) => setTimeout(r, 100));
		await settle();
		const sent = record(core);
		const frame = () => wrapper.get('[data-widget-type="music"]');
		const press = async (what: string) => {
			await frame().get(what).trigger("click");
			await settle();
		};
		await press("[data-music-volume]");
		await press("[data-music-volume-panel] [data-media-mute]");
		expect(sent.at(-1)).toEqual(["media.mute", { muted: true }]);
		await play(true);
		expect(frame().find("[data-music-volume-panel]").exists()).toBe(false);
		expect(frame().get("[data-music-volume]").attributes("aria-label")).toBe(
			"Turn the sound on",
		);
		await press("[data-music-volume]");
		expect(sent.at(-1)).toEqual(["media.mute", { muted: false }]);
		expect(frame().find("[data-music-volume-panel]").exists()).toBe(false);
		core.stop();
	});
});

describe("Now playing in the dock", () => {
	it("appears when a widget replaces the ambient layout, and pauses the player", async () => {
		const { wrapper, core, received } = await mount();
		expect(wrapper.find('[data-dock="now-playing"]').exists()).toBe(false);
		await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "shared" } },
			{ channel: "ui", source: "ui" },
		);
		await settle();
		const chip = wrapper.get('[data-dock="now-playing"]');
		expect(chip.text()).toContain("Track 1");
		expect(chip.find("img, .dock-np__art").exists()).toBe(true);
		expect(chip.text()).toContain("0:30 / 3:20");
		// Next is offered; previous is not, because the source does not accept it.
		expect(chip.find('button[aria-label="Previous"]').exists()).toBe(false);
		await chip.get('button[aria-label="Next"]').trigger("click");
		await chip.get('button[aria-label="Pause"]').trigger("click");
		await settle();
		expect(received.slice(-2)).toEqual([
			["media.next", { player: "kitchen" }],
			["media.pause", { player: "kitchen" }],
		]);
		core.stop();
	});

	it.each([
		["the hub player", "media.hubPlayer", ["media.pause", { player: "hub" }]],
		["an audio cast", "media.cast", ["cast.media", { action: "pause" }]],
	])("shows %s when its element is covered", async (_, path, pause) => {
		const { wrapper, core } = await mountApp();
		const ui = { channel: "ui" as const, source: "ui" };
		core.state.set(
			path,
			path === "media.cast"
				? {
						mediaClass: "audio",
						title: "Blue",
						sender: "Phone",
						volume: 50,
						muted: false,
						desired: "playing",
					}
				: {
						queue: [{ id: "t1", title: "Blue", spoken: false, rate: 1 }],
						index: 0,
						state: "playing",
						desired: "playing",
						positionSec: 1,
						measuredAt: Date.now(),
						src: null,
					},
		);
		await settle();
		const chip = () => wrapper.find('[data-dock="now-playing"]');
		expect(chip().exists()).toBe(false);
		await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "shared" } },
			ui,
		);
		await settle();
		expect(chip().text()).toContain("Blue");
		const sent = record(core);
		await chip().get('button[aria-label="Pause"]').trigger("click");
		await settle();
		expect(sent).toContainEqual(pause);
		core.stop();
	});
});

describe("Clearing Now playing", () => {
	for (const place of ["element", "dock"])
		it(`offers Clear only while paused, and takes the hub player away (${place})`, async () => {
			const { wrapper, core } = await mountApp();
			const play = (desired: "playing" | "paused") =>
				fakeState(core, "media.hubPlayer", {
					queue: [{ id: "b/1", title: "Book", spoken: true, rate: 1 }],
					index: 0,
					state: desired,
					desired,
					positionSec: 1,
					measuredAt: Date.now(),
					src: null,
				});
			play("playing");
			if (place === "dock")
				await core.invoke(
					"widget.open",
					{ type: "recipes", target: { zone: "shared" } },
					{ channel: "ui", source: "ui" },
				);
			await settle();
			const root = () =>
				wrapper.find(
					place === "dock"
						? '[data-dock="now-playing"]'
						: "[data-hub-now-playing]",
				);
			expect(root().exists()).toBe(true);
			// While playing, Clear keeps its place but is hidden and cannot be used.
			const clear = () => root().get("[data-now-playing-clear]");
			expect(clear().attributes("disabled")).toBeDefined();
			expect(clear().attributes("aria-hidden")).toBe("true");
			play("paused");
			await settle();
			expect(clear().attributes("disabled")).toBeUndefined();
			await root().get("[data-now-playing-clear]").trigger("click");
			await settle();
			expect(root().exists()).toBe(false);
			core.stop();
		});
});

describe("Tapping an audio cast", () => {
	// Two providers of any plugin, each with its own app or, for the second, perhaps none.
	async function setup(playing: string | null, apps: string[]) {
		await import("../src/widgets/music/MusicWidget.vue");
		const provider = (id: string): PluginDefinition => ({
			...fakeMedia([]),
			pluginId: `plugin-${id}`,
			start(ctx) {
				ctx.publish("media.library", {
					version: 1,
					categories: ["album"],
					features: { searchSources: false },
					updatedAt: "2026-01-01T08:00:00Z",
				});
				ctx.publish("media.players", {
					version: 1,
					updatedAt: "2026-01-01T08:00:00Z",
					players: [
						{
							id: "lounge",
							name: `Lounge of ${id}`,
							type: "speaker",
							available: true,
							room: true,
							state: "idle",
						},
						{
							id: "hub",
							name: `Hub in ${id}`,
							type: "hub",
							available: true,
							hub: true,
							state: playing === id ? "playing" : "idle",
							...(playing === id ? { ownSource: true } : {}),
						},
					],
				});
			},
		});
		const app = await mountApp({
			pluginLauncher: inProcessLauncher({
				"plugin-one": () => provider("one"),
				"plugin-two": () => provider("two"),
			}),
		});
		for (const id of ["one", "two"])
			app.core.plugins.add({
				instanceId: id,
				pluginId: `plugin-${id}`,
				entry: "x",
				settings: {},
				credentials: {},
				grants: [],
				dataDir: "",
			});
		await settle();
		app.core.settings.update({
			widgets: [
				{ id: "music", type: "music", hidden: true },
				...apps.map((id) => ({
					id: `music-${id}`,
					type: "music",
					name: `Music ${id}`,
					sources: {
						"media.library": { mode: "prefer" as const, instances: [id] },
					},
				})),
			],
		});
		fakeState(app.core, "media.cast", {
			mediaClass: "audio",
			sender: "Phone",
			volume: 50,
			muted: false,
			desired: "playing",
		});
		await settle();
		return app;
	}
	const cases: Array<[string, string | null, string[], string | null]> = [
		["opens the first provider's app", "one", ["one", "two"], "one"],
		["opens the second provider's app", "two", ["one", "two"], "two"],
		["never opens an app mapped to another", "two", ["one"], null],
		["goes nowhere from a phone", null, ["one", "two"], null],
	];
	for (const place of ["element", "dock"])
		it.each(cases)(`%s (${place})`, async (_, playing, apps, opens) => {
			const { wrapper, core } = await setup(playing, apps);
			if (place === "dock")
				await core.invoke(
					"widget.open",
					{ type: "recipes", target: { zone: "shared" } },
					{ channel: "ui", source: "ui" },
				);
			await settle();
			const tap = wrapper.get(
				place === "dock"
					? '[data-dock="now-playing"] .dock-np__open'
					: "[data-cast-now-playing] .np",
			);
			expect(tap.attributes("aria-label")).toBe(
				opens ? `Open Music ${opens}` : undefined,
			);
			await tap.trigger("click");
			await new Promise((r) => setTimeout(r, 100));
			await settle();
			const open = Object.values(core.state.get("widgets.instances")).filter(
				(w) => w.type === "music",
			);
			expect(open.map((w) => w.configured)).toEqual(
				opens ? [`music-${opens}`] : [],
			);
			// On that provider's hub player, not the room's or the other provider's.
			if (opens)
				expect(wrapper.get('[data-widget-type="music"]').text()).toContain(
					`on Hub in ${opens}`,
				);
			core.stop();
		});
});

describe("Music from a library without speakers (D6)", () => {
	it("plays on this hub through the hub player", async () => {
		await import("../src/widgets/music/MusicWidget.vue");
		const library: PluginDefinition = {
			pluginId: "dev-library",
			version: "0",
			provides: ["media.library"],
			queries: {
				"media.recent": () => ({ items: [album] }),
				"media.list": () => ({ items: [album] }),
				"media.item": (p) =>
					(p as { id: string }).id === "a1"
						? { item: album, children: [track(1), track(2)] }
						: { item: track(1), children: [] },
				"media.tracks": () => ({ items: [track(1), track(2)] }),
				"media.playback": (p) => ({
					ref: `s-${(p as { id: string }).id}`,
					seek: "range",
					durationSec: 200,
				}),
			},
			start(ctx) {
				ctx.publish("media.library", {
					version: 1,
					categories: ["album"],
					features: { searchSources: false },
					updatedAt: "2026-01-01T08:00:00Z",
				});
			},
		};
		const { wrapper, core } = await mountApp({
			pluginLauncher: inProcessLauncher(
				{ "dev-library": () => library },
				{ media: true },
			),
		});
		core.plugins.add({
			instanceId: "lib",
			pluginId: "dev-library",
			entry: "x",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: "",
		});
		await settle();
		await core.invoke(
			"widget.open",
			{ type: "music", target: { zone: "adult" } },
			{ channel: "ui", source: "ui" },
		);
		await new Promise((r) => setTimeout(r, 100));
		await settle();
		const frame = () => wrapper.get('[data-widget-type="music"]');
		expect(frame().text()).toContain("on This hub");
		await frame().get(".music__card").trigger("click");
		await settle();
		await buttonByText(frame() as never, "Track 2").trigger("click");
		for (let i = 0; i < 5; i++) {
			await new Promise((r) => setTimeout(r, 20));
			await settle();
		}
		expect(core.state.get("media.hubPlayer")).toMatchObject({
			index: 1,
			desired: "playing",
			queue: [{ title: "Track 1" }, { title: "Track 2" }],
		});
		core.stop();
	});
});

describe("the now playing view", () => {
	it("shows the queue, with shuffle, repeat, play and remove, and goes back", async () => {
		const { wrapper, core, received } = await mount();
		await core.invoke(
			"widget.open",
			{ type: "music", target: { zone: "adult" } },
			{ channel: "ui", source: "ui" },
		);
		const frame = () => wrapper.get('[data-widget-type="music"]');
		for (
			let i = 0;
			i < 20 && !frame().find("[data-music-open-now]").exists();
			i++
		) {
			await new Promise((r) => setTimeout(r, 20));
			await settle();
		}
		await frame().get("[data-music-open-now]").trigger("click");
		await settle();
		const view = () => frame().get("[data-music-now]");
		expect(view().text()).toContain("Track 3");
		expect(view().get('[aria-current="true"]').text()).toContain("Track 1");
		// What plays, and what has played, cannot be taken out.
		expect(
			view()
				.find('button[aria-label="Take Track 1 out of the queue"]')
				.exists(),
		).toBe(false);
		received.length = 0;
		await view().get('button[aria-label="Play Track 3"]').trigger("click");
		await settle();
		await view().get("[data-music-shuffle]").trigger("click");
		await view().get("[data-music-repeat]").trigger("click");
		await settle();
		await view()
			.get('button[aria-label="Take Track 2 out of the queue"]')
			.trigger("click");
		await settle();
		expect(received).toEqual([
			["media.queue-play", { player: "kitchen", entry: "q3" }],
			["media.shuffle", { player: "kitchen", on: true }],
			["media.repeat", { player: "kitchen", mode: "all" }],
			["media.queue-remove", { player: "kitchen", entry: "q2" }],
		]);
		// The provider kept it, so the person is told.
		expect(wrapper.text()).toContain("already on its way to the speaker");
		await buttonByText(view() as never, "Back").trigger("click");
		await settle();
		expect(frame().find("[data-music-now]").exists()).toBe(false);
		core.stop();
	});
});
