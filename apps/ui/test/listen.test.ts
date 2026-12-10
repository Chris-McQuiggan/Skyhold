import { inProcessLauncher } from "@skyhold/core";
import type { PluginDefinition, SpokenItem } from "@skyhold/sdk";
import { afterEach, describe, expect, it } from "vitest";
import {
	chapterAt,
	hoursMinutes,
	resumePlace,
} from "../src/widgets/listen/model";
import { buttonByText, mountApp, settle } from "./helpers";

afterEach(() => {
	document.body.innerHTML = "";
});

const ui = { channel: "ui", source: "ui" } as const;
const chapters = [
	{ title: "An Unexpected Party", startSec: 0, endSec: 900 },
	{ title: "Roast Mutton", startSec: 900, endSec: 1800 },
];
const book: SpokenItem = {
	id: "b1",
	kind: "audiobook",
	title: "The Hobbit",
	authors: ["J. R. R. Tolkien"],
	durationSec: 1800,
	progress: { positionSec: 1200, finished: false },
	playable: true,
};

function fakeSpoken(received: unknown[]): PluginDefinition {
	return {
		pluginId: "dev-spoken",
		version: "0",
		provides: ["spoken.library"],
		queries: {
			"spoken.home": () => ({
				shelves: [{ kind: "continue", items: [book] }],
			}),
			"spoken.list": () => ({ items: [book] }),
			"spoken.item": () => ({
				item: { ...book, chapters },
				children: [],
				owner: "Sam",
			}),
			"spoken.search": () => ({ items: [book] }),
			"spoken.play": (p) => {
				const { startSec } = p as { startSec?: number };
				received.push(["play", p]);
				return {
					tracks: [{ ref: "t1", startSec: 0, durationSec: 1800 }],
					chapters,
					durationSec: 1800,
					startSec: startSec ?? 1200,
				};
			},
			"spoken.progress": () => ({}),
			"spoken.history": () => ({
				entries: [
					{
						at: "2026-11-27T11:00:00Z",
						fromSec: 900,
						toSec: 1200,
						device: "Pixel 8",
						listenedSec: 300,
					},
					{
						at: "2026-11-27T10:00:00Z",
						fromSec: 700,
						toSec: 20,
						here: true,
						reason: "jump",
					},
				],
			}),
		},
		commands: {
			"plugin.dev-spoken.set-finished": (args) =>
				void received.push(["set-finished", args]),
			"plugin.dev-spoken.set-position": (args) =>
				void received.push(["set-position", args]),
		},
		commandDecls: [
			{
				commandId: "plugin.dev-spoken.set-position",
				args: {
					type: "object",
					required: ["item", "positionSec"],
					properties: {
						item: { type: "string" },
						positionSec: { type: "number" },
					},
				},
			},
			{
				commandId: "plugin.dev-spoken.set-finished",
				args: {
					type: "object",
					required: ["item", "finished"],
					properties: {
						item: { type: "string" },
						finished: { type: "boolean" },
					},
				},
			},
		],
		start(ctx) {
			ctx.publish("spoken.library", {
				version: 1,
				owner: "Sam",
				categories: ["audiobook", "author", "series", "podcast"],
				features: { search: true },
				updatedAt: "2026-11-27T10:00:00Z",
			});
		},
	};
}

async function mount() {
	await import("../src/widgets/listen/ListenWidget.vue");
	const received: unknown[] = [];
	const app = await mountApp({
		pluginLauncher: inProcessLauncher(
			{ "dev-spoken": () => fakeSpoken(received) },
			{ media: true },
		),
	});
	app.core.plugins.add({
		instanceId: "sam",
		pluginId: "dev-spoken",
		entry: "x",
		settings: {},
		credentials: {},
		grants: [],
		dataDir: "",
	});
	await settle();
	await app.core.invoke(
		"widget.open",
		{ type: "listen", target: { zone: "adult" } },
		ui,
	);
	await new Promise((r) => setTimeout(r, 100));
	await settle();
	const frame = () => app.wrapper.get('[data-widget-type="listen"]');
	return { ...app, received, frame };
}

describe("Listen widget", () => {
	it("puts progress first, says whose it is, and continues from the person's place", async () => {
		const { core, frame, received } = await mount();
		expect(frame().text()).toContain("Sam's books");
		const shelf = frame().get('[data-shelf="continue"]');
		expect(shelf.text()).toContain("The Hobbit");
		expect(shelf.text()).toContain("67%");
		expect(shelf.text()).toContain("10 min left");
		await buttonByText(shelf as never, "The Hobbit").trigger("click");
		await settle();
		expect(frame().text()).toContain("An Unexpected Party");
		await frame().get('[data-continue="here"]').trigger("click");
		await settle();
		// The provider's own place: no start given.
		expect(received.at(-1)).toEqual(["play", { id: "b1" }]);
		const hp = core.state.get("media.hubPlayer");
		expect(hp.queue[0]).toMatchObject({ owner: "Sam", spoken: true });
		// The player bar: the chapter and what is left in it, skip, speed.
		const bar = frame().get("[data-listen-bar]");
		expect(bar.text()).toContain("The Hobbit · Sam");
		expect(bar.text()).toContain("Roast Mutton");
		core.stop();
	});

	it("carries on from the phone's place when someone listened there since", async () => {
		const { core, frame, received } = await mount();
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "sam/b1", startSec: 300 },
			ui,
		);
		await core.invoke("media.pause", {}, ui);
		await frame().get('[data-shelf="continue"] button').trigger("click");
		await settle();
		// One place to carry on from: the provider's, no longer the hub's 5 min.
		expect(frame().find('[data-continue="elsewhere"]').exists()).toBe(false);
		expect(frame().get('[data-continue="here"]').text()).toBe(
			"Continue from 20 min",
		);
		await frame().get('[data-play="start"]').trigger("click");
		await settle();
		expect(received.at(-1)).toEqual(["play", { id: "b1", startSec: 0 }]);
		core.stop();
	});

	it.each<["action" | "play", string]>([
		["action", "Updated to 50:00, where you last listened. Tap again."],
		["play", "Continuing from 50:00, where you last listened"],
	])("says when it moved to the phone's place (%s)", async (by, text) => {
		const { core, wrapper } = await mount();
		await core.invoke("media.enqueue", { player: "hub", item: "sam/b1" }, ui);
		await settle();
		core.state.set("media.hubPlayer", {
			...core.state.get("media.hubPlayer"),
			caughtUp: { seq: 1, positionSec: 3000, by },
		});
		await settle();
		expect(wrapper.text()).toContain(text);
		core.stop();
	});

	it("shows where an item was listened to, and puts its place back without playing", async () => {
		const { core, frame, received } = await mount();
		await frame().get('[data-shelf="continue"] button').trigger("click");
		await settle();
		await frame().get("[data-open-history]").trigger("click");
		await settle();
		const rows = () => frame().findAll("[data-history]");
		expect(rows()[0]!.text()).toContain("Pixel 8");
		expect(rows()[0]!.text()).toContain("15:00 to 20:00");
		expect(rows()[0]!.text()).toContain("listened for 5 min");
		// Its end is where the book is now.
		expect(rows()[0]!.text()).toContain("You are here");
		expect(rows()[0]!.find("[data-history-back]").exists()).toBe(false);
		// A change goes back to the place before it.
		expect(rows()[1]!.text()).toContain("Jumped from 11:40 to 0:20");
		const back = rows()[1]!.get("[data-history-back]");
		expect(back.text()).toBe("Go back to 11:40");
		await back.trigger("click");
		await settle();
		expect(received).toEqual([
			["set-position", { item: "sam/b1", positionSec: 700 }],
		]);
		expect(rows()[1]!.text()).toContain("You are here");
		core.stop();
	});

	it.each([true, false])(
		"moves the hub too when it has the item (playing: %s)",
		async (playing) => {
			const { core, frame, received } = await mount();
			await core.invoke("media.enqueue", { player: "hub", item: "sam/b1" }, ui);
			if (!playing) await core.invoke("media.pause", { player: "hub" }, ui);
			await settle();
			// History is behind More on the player bar.
			await frame().get("[data-listen-more]").trigger("click");
			await settle();
			await frame().get("[data-bar-history]").trigger("click");
			await settle();
			await frame().get("[data-history-back]").trigger("click");
			await settle();
			const hub = core.state.get("media.hubPlayer");
			expect(hub.positionSec).toBe(700);
			expect(hub.desired).toBe(playing ? "playing" : "paused");
			expect(received.at(-1)).toEqual([
				"set-position",
				{ item: "sam/b1", positionSec: 700 },
			]);
			core.stop();
		},
	);

	it("marks an item finished through its provider's own command", async () => {
		const { core, frame, received } = await mount();
		await frame().get('[data-shelf="continue"] button').trigger("click");
		await settle();
		await frame().get("[data-finished]").trigger("click");
		await settle();
		expect(received).toContainEqual([
			"set-finished",
			{ item: "sam/b1", finished: true },
		]);
		core.stop();
	});

	it("sets the speed and skips by the configured lengths", async () => {
		const { core, frame, wrapper } = await mount();
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "sam/b1", startSec: 600 },
			ui,
		);
		await core.invoke("media.pause", {}, ui);
		await settle();
		const bar = frame().get("[data-listen-bar]");
		await bar.get('[data-skip="back"]').trigger("click");
		await settle();
		expect(core.state.get("media.hubPlayer").positionSec).toBe(590);
		// Speed is behind More, laid over the bar.
		expect(bar.find("[data-rate]").exists()).toBe(false);
		await bar.get("[data-listen-more]").trigger("click");
		await settle();
		await bar.get("[data-listen-more-panel] [data-rate]").trigger("click");
		await settle();
		await buttonByText(wrapper as never, "1.5×").trigger("click");
		await settle();
		expect(core.state.get("media.hubPlayer").queue[0]!.rate).toBe(1.5);
		core.stop();
	});
});

describe("Listen widget model", () => {
	it("rounds durations up to a minute", () => {
		expect(hoursMinutes(59)).toEqual({ h: 0, m: 1 });
		expect(hoursMinutes(4 * 3600 + 12 * 60)).toEqual({ h: 4, m: 12 });
	});

	it("finds the chapter that holds a place", () => {
		expect(chapterAt(chapters, 950)?.index).toBe(1);
		expect(chapterAt(chapters, 1800)?.index).toBe(1);
		expect(chapterAt([], 10)).toBeNull();
	});

	it("resumes from the hub's place only when nobody listened elsewhere since", () => {
		const hub = (positionSec: number, syncedSec?: number, playing = false) => ({
			positionSec,
			playing,
			...(syncedSec === undefined ? {} : { syncedSec }),
		});
		expect(resumePlace(book, null)).toBe(1200);
		expect(resumePlace(book, hub(1200.5, 1200.5))).toBe(1200.5);
		expect(resumePlace(book, hub(300, 300))).toBe(1200);
		expect(resumePlace(book, hub(1500, 1500))).toBe(1200);
		expect(resumePlace(book, hub(1500, 1500, true))).toBe(1500);
		expect(resumePlace({ ...book, progress: undefined }, null)).toBeNull();
	});
});

describe("Now playing goes to the app that is playing", () => {
	const add = (core: Awaited<ReturnType<typeof mount>>["core"], id: string) =>
		core.plugins.add({
			instanceId: id,
			pluginId: "dev-spoken",
			entry: "x",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: "",
			restricted: true,
		});
	const openApps = (core: Awaited<ReturnType<typeof mount>>["core"]) =>
		Object.values(core.state.get("widgets.instances"))
			.filter((w) => w.status === "open" && !w.element)
			.map((w) => w.configured ?? w.type);
	const play = (core: Awaited<ReturnType<typeof mount>>["core"], id: string) =>
		core.invoke("media.enqueue", { player: "hub", item: `${id}/b1` }, ui);
	const alexsBooks = {
		id: "alexs-books",
		type: "listen",
		name: "Alex's books",
		sources: {
			"spoken.library": { mode: "prefer" as const, instances: ["alex"] },
		},
	};

	it("opens the person's own app from the element and from the dock", async () => {
		const { wrapper, core } = await mount();
		add(core, "alex");
		await settle();
		core.settings.update({ widgets: [alexsBooks] });
		await core.invoke("layout.apply", { layoutId: "ambient" }, ui);
		expect((await play(core, "alex")).status).toBe("ok");
		await settle();
		expect(openApps(core)).toEqual([]);
		const element = wrapper.get("[data-hub-now-playing] .np");
		expect(element.attributes("aria-label")).toBe("Open Alex's books");
		// Its controls are not taps on it.
		await element.get('button[aria-label="Pause"]').trigger("click");
		await settle();
		expect(openApps(core)).toEqual([]);
		await element.trigger("click");
		await settle();
		expect(openApps(core)).toEqual(["alexs-books"]);

		await core.invoke("layout.apply", { layoutId: "ambient" }, ui);
		await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "shared" } },
			ui,
		);
		await settle();
		const chip = wrapper.get('[data-dock="now-playing"] .dock-np__open');
		expect(chip.attributes("aria-label")).toBe("Open Alex's books");
		await chip.trigger("click");
		await settle();
		expect(openApps(core).sort()).toEqual(["alexs-books", "recipes"]);
		core.stop();
	});

	it.each([
		["playing", false],
		["paused", true],
	])(
		"shows only its own person's book in the player bar (%s)",
		async (_, pause) => {
			const { core, frame } = await mount();
			add(core, "alex");
			await settle();
			// The open app is Sam's (the default); Alex's has its own.
			core.settings.update({ widgets: [alexsBooks] });
			await settle();
			expect((await play(core, "alex")).status).toBe("ok");
			if (pause) await core.invoke("media.pause", { player: "hub" }, ui);
			await settle();
			expect(frame().find("[data-listen-bar]").exists()).toBe(false);
			// Its own is shown, playing or paused.
			expect((await play(core, "sam")).status).toBe("ok");
			if (pause) await core.invoke("media.pause", { player: "hub" }, ui);
			await settle();
			expect(frame().find("[data-listen-bar]").exists()).toBe(true);
			core.stop();
		},
	);

	it("shows Alex's book in Alex's app, and not Sam's", async () => {
		const { core, wrapper } = await mount();
		add(core, "alex");
		await settle();
		core.settings.update({ widgets: [alexsBooks] });
		await core.invoke("layout.apply", { layoutId: "ambient" }, ui);
		await core.invoke(
			"widget.open",
			{ type: "listen", configured: "alexs-books", target: { zone: "adult" } },
			ui,
		);
		await new Promise((r) => setTimeout(r, 100));
		await settle();
		const bar = () =>
			wrapper
				.findAll('[data-widget-type="listen"]')
				.map((f) => f.find("[data-listen-bar]").exists());
		await play(core, "sam");
		await settle();
		expect(bar()).toEqual([false]);
		await play(core, "alex");
		await settle();
		expect(bar()).toEqual([true]);
		core.stop();
	});

	it("leaves an open app where it is", async () => {
		const { wrapper, core } = await mount();
		await core.invoke("layout.apply", { layoutId: "ambient" }, ui);
		await core.invoke(
			"widget.open",
			{ type: "listen", target: { zone: "shared" } },
			ui,
		);
		await play(core, "sam");
		await settle();
		await wrapper
			.get('[data-dock="now-playing"] .dock-np__open')
			.trigger("click");
		await settle();
		const bands = core.state.get("layout.resolved").bands;
		expect(bands.some((b) => b.bandId === "app-shared")).toBe(true);
		expect(bands.some((b) => b.bandId === "app-adult")).toBe(false);
		core.stop();
	});

	it("never opens another person's app", async () => {
		const { wrapper, core } = await mount();
		add(core, "alex");
		await settle();
		// Sam's instance is the default; nothing is mapped to Alex's once the app is removed.
		core.settings.update({ widgets: [alexsBooks] });
		await core.invoke("layout.apply", { layoutId: "ambient" }, ui);
		await play(core, "alex");
		core.settings.update({ widgets: [] });
		await settle();
		const element = wrapper.get("[data-hub-now-playing] .np");
		expect(element.text()).toContain("The Hobbit");
		expect(element.attributes("role")).toBeUndefined();
		await element.trigger("click");
		await settle();
		expect(openApps(core)).toEqual([]);
		core.stop();
	});
});
