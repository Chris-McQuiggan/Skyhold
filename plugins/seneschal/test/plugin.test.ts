import { createCore, inProcessLauncher, type Core } from "@skyhold/core";
import type {
	AssistantPresence,
	PluginContext,
	PluginDefinition,
	RemindersState,
	VoiceResult,
	VoiceState,
} from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cookbook } from "../../../packages/core/test/cookbook";
import manifest from "../package.json";
import { ACTIONS } from "../src/actions";
import { TIMES, type Times } from "../src/connection";
import { createSeneschalPlugin } from "../src/plugin";
import { VERSION } from "../src/surface";
import { fakeSeneschal, TOKEN, type FakeSeneschal } from "./fake-seneschal";

const EVERY = manifest.skyhold.commandRequests;
const ui = { channel: "ui", source: "ui" } as const;
/** The waits between attempts and updates, short enough for a test. */
const QUICK: Partial<Times> = { backoff: () => 30, betweenUpdatesMs: 20 };

let cleanup: Array<() => unknown> = [];
afterEach(async () => {
	const last = cleanup.reverse();
	cleanup = [];
	for (const f of last) await f();
});

/** A Seneschal that must be sent nothing wrong before its test is over. */
async function seneschalHere(): Promise<FakeSeneschal> {
	const seneschal = await fakeSeneschal();
	cleanup.push(async () => {
		await seneschal.close();
		expect(seneschal.problems).toEqual([]);
	});
	return seneschal;
}

/** A source of photos, lists and calendars, so that their apps are set up. */
const library = (): PluginDefinition => ({
	pluginId: "library",
	version: "1",
	provides: ["photos", "lists", "calendar.events"],
	start(ctx) {
		ctx.publish("lists", {
			version: 1,
			lists: [
				{ id: "shop", name: "Shopping list", kind: "shopping", items: [] },
				{ id: "jobs", name: "Jobs", kind: "todo", items: [] },
			],
			updatedAt: "2026-11-21T07:00:00Z",
		});
	},
});

/** A music library that has one album, by Abba. */
const music = (): PluginDefinition => ({
	pluginId: "music",
	version: "1",
	provides: ["media.library"],
	queries: {
		"media.search": (params) => {
			const { text } = params as { text: string };
			const album = { id: "arrival", kind: "album", name: "Arrival" };
			return { items: text === "abba" ? [{ ...album, playable: true }] : [] };
		},
	},
	start(ctx) {
		ctx.publish("media.library", {
			version: 1,
			categories: ["album"],
			features: { searchSources: false },
			updatedAt: "2026-11-21T07:00:00Z",
		});
	},
});

const SITE = "https://www.tube.example";
/** A site with videos, which can be searched. */
const tube = (): PluginDefinition => ({
	pluginId: "tube",
	version: "1",
	provides: [],
	webWidgets: () => [
		{
			key: "videos",
			name: "Tube",
			startUrl: `${SITE}/`,
			scope: { kind: "locked", origins: [SITE] },
			media: true,
			search: {
				results: { path: "/results", param: "q" },
				item: { path: "/watch", param: "v" },
				finds: "video",
			},
		},
	],
	start() {},
});

/** A phone that plays a song on the hub. */
function phone() {
	let ctx: PluginContext | undefined;
	return {
		definition: (): PluginDefinition => ({
			pluginId: "phone",
			version: "1",
			provides: [],
			kinds: ["cast-target"],
			start(c) {
				ctx = c;
			},
		}),
		play() {
			ctx!.cast.load({
				ref: "song",
				mediaClass: "audio",
				title: "Private song",
				sender: "Private phone",
			});
			ctx!.cast.transport({ action: "play" });
		},
	};
}

const TYPE_NAMES: Record<string, string[]> = {
	agenda: ["Calendar"],
	draw: ["Draw"],
	listen: ["Listen", "audiobooks"],
	lists: ["Lists"],
	music: ["Music"],
	photos: ["Photos"],
	recipes: ["Recipes"],
};

async function start(
	seneschal: FakeSeneschal,
	{
		allowed = EVERY,
		settings = seneschal.settings as object,
		token = TOKEN,
		times = QUICK,
	}: {
		allowed?: string[];
		settings?: object;
		token?: string;
		times?: Partial<Times>;
	} = {},
) {
	const logged: unknown[] = [];
	const caller = phone();
	const book = cookbook({
		dinner: [["pie", 2]],
		lunch: [["soup"], ["toast"]],
		breakfast: "Leftovers",
	});
	const core = createCore({
		instanceId: "kitchen-hub.example",
		logSink: (entry) => logged.push(entry),
		pluginLauncher: inProcessLauncher(
			{
				library,
				music,
				tube,
				cookbook: book.definition,
				phone: caller.definition,
				seneschal: () => createSeneschalPlugin(times),
			},
			{ media: true },
		),
		widgetTypeNames: (type) => TYPE_NAMES[type] ?? [],
	});
	core.start();
	cleanup.push(() => core.stop());
	// All that is ever logged, for what must never be.
	core.settings.update({ logLevel: "debug" });
	const add = (pluginId: string, more: object = {}) =>
		core.plugins.add({
			instanceId: pluginId,
			pluginId,
			entry: "in-process",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: "",
			...more,
		});
	add("library");
	add("cookbook");
	add("phone");
	await wait(20);
	add("seneschal", {
		settings,
		credentials: token ? { token } : {},
		grants: allowed,
	});
	const health = () => {
		const { status, messages } = core.state.get(
			"plugins.instances.seneschal",
		) as { status: string; messages?: Array<{ key: string }> };
		return [status, messages?.[0]?.key];
	};
	const open = async (configured: string, zone = "adult") => {
		const r = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ configured, target: { zone } },
			ui,
		);
		if (r.status !== "ok") throw new Error("not opened");
		return r.value.widgetId;
	};
	const apps = () => core.widgets.openApps().map((w) => w.configured ?? w.type);
	return { core, add, logged, health, open, apps, book, play: caller.play };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Wait for something to be so. */
const until = (check: () => void) =>
	vi.waitFor(check, { timeout: 3000, interval: 5 });
const connected = (seneschal: FakeSeneschal) =>
	until(() => expect(seneschal.ready()).toBe(true));
const hold = (core: Core, widgetId: string) =>
	core.invoke("widget.hold", { widgetId, holds: true }, ui);
const own = (key: string) => `plugins.seneschal.health.${key}`;
/** What Seneschal knows of one of the panel's lists: the names, by their values. */
const listed = (seneschal: FakeSeneschal, list: string) =>
	Object.fromEntries(
		(seneschal.lists[list]?.values ?? []).map(({ value, names }) => [
			value,
			names,
		]),
	);

describe("what Seneschal is told", () => {
	it("who the panel is, what it can do and its apps by name, once it is welcome", async () => {
		const seneschal = await seneschalHere();
		const { core, health } = await start(seneschal);
		await connected(seneschal);
		expect(seneschal.asked).toEqual([`Bearer ${TOKEN}`]);
		expect(seneschal.hellos).toEqual([
			{
				protocols: ["0.2"],
				instance: "kitchen-hub-example",
				namespace: "skyhold",
				capabilities: ["display", "avatar", "media", "reminders", "captions"],
				software: `Skyhold, plugin ${VERSION}`,
			},
		]);
		expect([...seneschal.commands.keys()].sort()).toEqual(
			Object.keys(ACTIONS).sort(),
		);
		expect(listed(seneschal, "app")).toEqual({
			photos: ["Photos"],
			agenda: ["Calendar"],
			lists: ["Lists"],
			recipes: ["Recipes"],
			draw: ["Draw"],
		});
		expect(listed(seneschal, "list")).toEqual({
			"library/shop": ["Shopping list"],
			"library/jobs": ["Jobs"],
		});
		expect(seneschal.lists.recipe).toEqual({ wildcard: true });
		expect(seneschal.lists.item).toEqual({ values: [] });
		expect(seneschal.offers).toEqual([]);
		expect(Object.keys(seneschal.unavailable)).toContain("core.app.close");
		expect(health()).toEqual(["ok", undefined]);
		// Only what changed is sent again.
		core.settings.update({
			widgets: [{ id: "photos", type: "photos", name: "Frames" }],
		});
		await until(() =>
			expect(listed(seneschal, "app").photos).toEqual(["Frames", "Photos"]),
		);
		expect(seneschal.updates.slice(4)).toEqual(["lists.update"]);
	});

	it("only what this instance may do", async () => {
		const seneschal = await seneschalHere();
		const { core } = await start(seneschal, { allowed: ["media.pause"] });
		await connected(seneschal);
		expect([...seneschal.commands.keys()]).toEqual(["core.media.pause"]);
		expect(listed(seneschal, "app")).toEqual({});
		expect(listed(seneschal, "list")).toEqual({});
		expect(seneschal.lists.recipe).toEqual({ wildcard: false });
		// It says itself that it cannot, if it is asked all the same.
		await expect(
			seneschal.ask("core.app.open", { app: "lists" }),
		).resolves.toEqual({ status: "refused", outcome: "skyhold.not_allowed" });
		expect(core.widgets.openApps()).toEqual([]);
	});

	it("never which app is open, what plays or from whom, nor the pairing", async () => {
		const seneschal = await seneschalHere();
		const { core, logged, open, play } = await start(seneschal);
		await connected(seneschal);
		const since = (from: number) =>
			seneschal.received.slice(from).map((text) => {
				const { method, params } = JSON.parse(text) as {
					method: string;
					params: { seq?: number };
				};
				delete params.seq;
				return [method, params];
			});
		const from = seneschal.received.length;
		await open("lists");
		await until(() =>
			expect(seneschal.unavailable).not.toHaveProperty(["core.app.close"]),
		);
		const withLists = since(from);
		await core.invoke("layout.apply", { layoutId: "ambient" }, ui);
		await until(() =>
			expect(seneschal.unavailable).toHaveProperty(["core.app.close"]),
		);
		const then = seneschal.received.length;
		await open("agenda");
		await until(() =>
			expect(seneschal.unavailable).not.toHaveProperty(["core.app.close"]),
		);
		expect(since(then)).toEqual(withLists);
		play();
		await until(() =>
			expect(seneschal.unavailable).not.toHaveProperty(["core.media.pause"]),
		);
		expect(seneschal.received.join()).not.toMatch(/Private/);
		expect(seneschal.received.join() + JSON.stringify(logged)).not.toContain(
			TOKEN,
		);
	});
});

describe("asking the panel", () => {
	it("opens an app beside one in use, says when there is no place, and closes one", async () => {
		const seneschal = await seneschalHere();
		const { core, open, apps } = await start(seneschal);
		await connected(seneschal);
		await hold(core, await open("lists"));
		expect(await seneschal.ask("core.app.open", { app: "agenda" })).toEqual({
			status: "done",
			outcome: "core.app.opened",
			facts: { app: "Calendar" },
		});
		expect(apps().sort()).toEqual(["agenda", "lists"]);
		await hold(core, await open("agenda", "shared"));
		expect(await seneschal.ask("core.app.open", { app: "photos" })).toEqual({
			status: "refused",
			outcome: "core.screen.in_use",
		});
		expect(await seneschal.ask("core.app.open", { app: "gone" })).toEqual({
			status: "refused",
			outcome: "core.app.unknown",
			facts: { app: "gone" },
		});
		expect(await seneschal.ask("core.app.close", { app: "lists" })).toEqual({
			status: "done",
			outcome: "core.app.closed",
			facts: { app: "Lists" },
		});
		expect(await seneschal.ask("core.app.close", { app: "lists" })).toEqual({
			status: "passed",
			outcome: "core.app.not_open",
			facts: { app: "Lists" },
		});
		expect(await seneschal.ask("core.app.close")).toMatchObject({
			facts: { app: "Calendar" },
		});
		expect(await seneschal.ask("core.app.close")).toEqual({
			status: "passed",
			outcome: "core.app.none_open",
		});
	});

	it("goes home, whatever is open", async () => {
		const seneschal = await seneschalHere();
		const { open, apps } = await start(seneschal);
		await connected(seneschal);
		await open("lists");
		expect(await seneschal.ask("core.screen.home")).toEqual({
			status: "shown",
		});
		expect(apps()).toEqual([]);
	});

	it("controls what the hub plays, and passes it on when that is nothing", async () => {
		const seneschal = await seneschalHere();
		const { core, play } = await start(seneschal);
		await connected(seneschal);
		const nothing = { status: "passed", outcome: "core.media.nothing_playing" };
		expect(await seneschal.ask("core.media.pause")).toEqual(nothing);
		expect(await seneschal.ask("core.volume.up")).toEqual(nothing);
		play();
		await until(() =>
			expect(seneschal.unavailable).not.toHaveProperty(["core.volume.up"]),
		);
		const volume = core.audioOutput.mediaVolume();
		expect(await seneschal.ask("core.volume.down", { percent: 5 })).toEqual({
			status: "done",
		});
		expect(core.audioOutput.mediaVolume()).toBe(volume - 5);
		expect(await seneschal.ask("core.media.next")).toEqual({
			status: "refused",
			outcome: "core.media.cannot_skip",
		});
		expect(await seneschal.ask("core.media.pause")).toEqual({ status: "done" });
		await until(() =>
			expect(seneschal.unavailable).toHaveProperty(["core.media.pause"]),
		);
		// What was paused is there to be carried on with.
		expect(seneschal.unavailable).not.toHaveProperty(["core.media.resume"]);
		expect(await seneschal.ask("core.media.resume")).toEqual({
			status: "done",
		});
		await until(() =>
			expect(seneschal.unavailable).not.toHaveProperty(["core.media.pause"]),
		);
		expect(await seneschal.ask("core.media.resume")).toEqual({
			status: "passed",
			outcome: "core.media.nothing_paused",
		});
	});

	it("quiets the doorbell and a timer", async () => {
		const seneschal = await seneschalHere();
		const { core } = await start(seneschal);
		await connected(seneschal);
		expect(await seneschal.ask("core.sound.silence")).toEqual({
			status: "passed",
			outcome: "core.sound.nothing_sounding",
		});
		const sounds = () =>
			until(() =>
				expect(seneschal.unavailable).not.toHaveProperty([
					"core.sound.silence",
				]),
			);
		await core.invoke(
			"notify.raise",
			{ key: "doorbell", urgency: "interrupt", title: "Front door" },
			ui,
		);
		await sounds();
		expect(await seneschal.ask("core.sound.silence")).toEqual({
			status: "done",
			outcome: "core.sound.silenced",
		});
		await until(() =>
			expect(seneschal.unavailable).toHaveProperty(["core.sound.silence"]),
		);
		await core.invoke("timer.start", { durationMs: 1000 }, ui);
		await sounds();
		expect(await seneschal.ask("core.sound.silence")).toEqual({
			status: "done",
			outcome: "core.sound.stopped",
		});
		expect(core.state.get("timers.items")).toEqual({});
	});

	it("opens a list, and a meal at the scale it is planned for", async () => {
		const seneschal = await seneschalHere();
		const { core, apps } = await start(seneschal);
		await connected(seneschal);
		expect(
			await seneschal.ask("core.list.open", { list: "library/jobs" }),
		).toEqual({
			status: "done",
			outcome: "core.list.opened",
			facts: { list: "Jobs" },
		});
		expect(core.widgets.openApps()[0]!.snapshot).toEqual({
			list: "library/jobs",
		});
		expect(await seneschal.ask("core.meal.open", { meal: "dinner" })).toEqual({
			status: "done",
			outcome: "core.recipe.opened",
			facts: { recipe: "Chicken and leek pie" },
		});
		expect(apps()).toEqual(["recipes"]);
		// Lunch is two recipes: the one chosen is opened.
		const { status, argument, choices } = await seneschal.ask(
			"core.meal.open",
			{ meal: "lunch" },
		);
		expect([status, argument, choices!.map((c) => c.names[0])]).toEqual([
			"ask",
			"meal",
			["Lentil soup", "Toast"],
		]);
		expect(
			await seneschal.ask("core.meal.open", { meal: choices![1]!.value }),
		).toMatchObject({ facts: { recipe: "Toast" } });
		expect(
			await seneschal.ask("core.meal.open", { meal: "breakfast" }),
		).toEqual({
			status: "refused",
			outcome: "core.meal.no_recipe",
			facts: { meal: "breakfast", title: "Leftovers" },
		});
	});

	it("is cooked from: which one, its steps and amounts, and the timer of a step", async () => {
		const seneschal = await seneschalHere();
		const { core } = await start(seneschal);
		await connected(seneschal);
		const recipe = "Chicken and leek pie";
		const untilIt = (id: string, can: boolean) =>
			until(() =>
				can
					? expect(seneschal.unavailable).not.toHaveProperty([id])
					: expect(seneschal.unavailable).toHaveProperty([id]),
			);
		expect(seneschal.unavailable).toHaveProperty(["core.recipe.next"]);

		// Which one is asked, and the panel says what it shows meanwhile.
		const asked = await seneschal.ask("core.recipe.open", { recipe: "pie" });
		expect(asked.choices!.map((c) => c.names)).toEqual([
			[recipe],
			["Apple pie"],
		]);
		await core.invoke(
			"widget.results",
			{
				widgetId: core.widgets.openApps()[0]!.id,
				results: [{ id: "cookbook/pie", name: recipe }],
			},
			ui,
		);
		await until(() =>
			expect(listed(seneschal, "item")).toEqual({ "cookbook/pie": [recipe] }),
		);
		expect(
			await seneschal.ask("core.item.open", { item: "cookbook/pie" }),
		).toEqual({
			status: "done",
			outcome: "core.recipe.opened",
			facts: { recipe },
		});

		await untilIt("core.recipe.next", true);
		await untilIt("core.screen.back", false);
		const said = async (id: string, args?: Record<string, unknown>) => {
			const { outcome, facts } = await seneschal.ask(id, args);
			return [outcome, facts];
		};
		expect(await said("core.screen.next")).toEqual([
			"core.recipe.step",
			{
				recipe,
				step: 1,
				steps: 3,
				text: "For the pastry: Rub the butter into the flour. Keep it cold. Be quick.",
			},
		]);
		await untilIt("core.screen.back", true);
		expect(await said("core.recipe.back")).toEqual([
			"core.recipe.first_step",
			{ recipe },
		]);
		expect(await said("core.recipe.go", { step: 3 })).toMatchObject([
			"core.recipe.step",
			{ step: 3 },
		]);
		expect(await said("core.recipe.go", { step: 4 })).toEqual([
			"core.recipe.no_such_step",
			{ recipe, steps: 3 },
		]);
		expect(await said("core.recipe.back")).toMatchObject([
			"core.recipe.step",
			{ step: 2 },
		]);
		expect(await said("core.recipe.ingredients", { step: true })).toEqual([
			"core.recipe.ingredients",
			{ recipe, ingredients: ["2 leeks, sliced", "50 g butter"] },
		]);
		expect(await said("core.recipe.amount", { ingredient: "sugar" })).toEqual([
			"core.recipe.no_ingredient",
			{ recipe, ingredient: "sugar" },
		]);

		// The panel shows the step, whose source then offers a timer for it.
		await core.queries.query("recipes", "recipes.showing", {
			recipe: "cookbook/pie",
			step: "s2",
		});
		await until(() =>
			expect(seneschal.offers).toEqual([
				{
					id: expect.any(String),
					kind: "timer",
					names: [recipe],
					duration: 600,
				},
			]),
		);
		const { id } = seneschal.offers[0]!;
		expect(await seneschal.accept(id)).toEqual({
			status: "done",
			outcome: "core.timer.started",
			facts: { duration: 600, name: recipe },
		});
		expect(core.timers.list()).toMatchObject([{ durationMs: 600_000 }]);
		await until(() => expect(seneschal.offers).toEqual([]));
		expect(await seneschal.accept(id)).toEqual({
			status: "refused",
			outcome: "core.screen.gone",
		});
	});

	it("says that recipes do not answer, and that a search goes on", async () => {
		const seneschal = await seneschalHere();
		const { book, apps } = await start(seneschal);
		await connected(seneschal);
		book.broken = true;
		expect(await seneschal.ask("core.recipe.search", { query: "pie" })).toEqual(
			{
				status: "passed",
				outcome: "core.service.unreachable",
				facts: { service: "Recipes" },
			},
		);
		expect(apps()).toEqual([]);
		book.broken = false;
		book.slowMs = 3000;
		expect(await seneschal.ask("core.recipe.search", { query: "pie" })).toEqual(
			{
				status: "done",
				outcome: "core.search.running",
				facts: { app: "Recipes", query: "pie" },
			},
		);
		// Before there is an answer.
		expect(apps()).toEqual(["recipes"]);
	});

	it("searches the app that was named or that is in front, and opens what that shows", async () => {
		const seneschal = await seneschalHere();
		const { core, add, logged, apps } = await start(seneschal);
		await connected(seneschal);
		expect(listed(seneschal, "search_app")).toEqual({ recipes: ["Recipes"] });
		add("music");
		await until(() =>
			expect(listed(seneschal, "search_app")).toEqual({
				recipes: ["Recipes"],
				music: ["Music"],
			}),
		);
		// With none in front it has to ask, and shows nothing for that.
		expect(await seneschal.ask("core.search", { query: "abba" })).toEqual({
			status: "ask",
			argument: "app",
			choices: [
				{ value: "recipes", names: ["Recipes"] },
				{ value: "music", names: ["Music"] },
			],
			on_screen: false,
			outcome: "core.search.where",
			facts: { query: "abba" },
		});
		expect(apps()).toEqual([]);
		expect(
			await seneschal.ask("core.search", { query: "abba", app: "music" }),
		).toEqual({
			status: "done",
			outcome: "core.search.shown",
			facts: { app: "Music", query: "abba" },
		});
		expect(apps()).toEqual(["music"]);

		// The screen says what it shows of it.
		const [{ id: widgetId } = { id: "" }] = core.widgets.openApps();
		const results = [{ id: "music/arrival", name: "Arrival" }];
		await core.invoke("widget.results", { widgetId, results }, ui);
		await until(() =>
			expect(listed(seneschal, "item")).toEqual({
				"music/arrival": ["Arrival"],
			}),
		);
		expect(
			await seneschal.ask("core.item.open", { item: "music/arrival" }),
		).toEqual({
			status: "done",
			outcome: "core.item.opened",
			facts: { item: "Arrival" },
		});

		expect(await seneschal.ask("core.search", { query: "zebras" })).toEqual({
			status: "refused",
			outcome: "core.search.nothing",
			facts: { app: "Music", query: "zebras" },
		});
		expect(
			await seneschal.ask("core.search", { query: "cats", kind: "video" }),
		).toEqual({ status: "passed", outcome: "core.search.nowhere" });
		expect(JSON.stringify(logged)).not.toMatch(/abba|arrival|zebras|cats/i);
	});

	it("searches a web app, and plays the video that someone chose or the first one found", async () => {
		const seneschal = await seneschalHere();
		const { core, add, logged } = await start(seneschal);
		await connected(seneschal);
		add("tube");
		const app = "web-tube-videos";
		await until(() =>
			expect(listed(seneschal, "search_app")).toMatchObject({
				[app]: ["Tube"],
			}),
		);
		const page = () => Object.values(core.state.get("widgets.web"))[0]!;
		/** The shell has the page there, and reads what it lists. */
		const shows = async (path: string, links: object = {}) => {
			await until(() => expect(page().url).toBe(SITE + path));
			const { widgetId, url } = page();
			core.web.report(widgetId, { url, loading: false });
			const frame = { x: 0, y: 0, width: 9, height: 9, zoom: 1 };
			await core.invoke("web.frame", { widgetId, frame }, ui);
			core.web.read(
				widgetId,
				url,
				Object.entries(links).map(([id, name]) => ({
					url: `${SITE}/watch?v=${id}`,
					name: String(name),
				})),
			);
		};

		const search = { query: "punctures", kind: "video" };
		const searching = seneschal.ask("core.search", search);
		await shows("/results?q=punctures", { p1: "Fix a puncture", b2: "Brakes" });
		expect(await searching).toEqual({
			status: "done",
			outcome: "core.search.shown",
			facts: { app: "Tube", query: "punctures" },
		});
		await until(() =>
			expect(listed(seneschal, "item")).toEqual({
				p1: ["Fix a puncture"],
				b2: ["Brakes"],
			}),
		);
		expect(await seneschal.ask("core.item.open", { item: "b2" })).toEqual({
			status: "done",
			outcome: "core.video.playing",
			facts: { title: "Brakes" },
		});
		await shows("/watch?v=b2");
		expect(page().start).toBeDefined();
		await until(() => expect(listed(seneschal, "item")).toEqual({}));

		const first = seneschal.ask("core.search.play", { query: "tyres", app });
		await shows("/results?q=tyres", { t3: "New tyres", b2: "Brakes" });
		expect(await first).toEqual({
			status: "done",
			outcome: "core.video.playing",
			facts: { title: "New tyres" },
		});
		expect(page().url).toBe(`${SITE}/watch?v=t3`);
		expect(JSON.stringify(logged)).not.toMatch(/puncture|brakes|tyres/i);
	});

	it("opens the app of whoever asked, and writes nowhere who that was", async () => {
		const seneschal = await seneschalHere();
		seneschal.people = [
			{ id: "p-4711", name: "Sam" },
			{ id: "p-4712", name: "Alex" },
			{ id: "p-4713", name: "Robin" },
		];
		const [sams, alexs] = ["web-sams-videos", "web-alexs-videos"];
		const { core, add, logged, apps } = await start(seneschal, {
			settings: {
				...seneschal.settings,
				people: [
					{ app: sams, person: "p-4711" },
					{ app: alexs, person: "p-4712" },
				],
			},
		});
		await connected(seneschal);
		for (const instanceId of ["sams", "alexs"]) add("tube", { instanceId });
		await until(() =>
			expect(core.state.get("widgets.types")).toHaveProperty([alexs]),
		);
		core.settings.update({
			widgets: [
				{ id: sams, type: sams, name: "Sam's Tube" },
				{ id: alexs, type: alexs, name: "Alex's Tube" },
			],
		});
		await until(() =>
			expect(listed(seneschal, "app")).toMatchObject({
				[sams]: ["Sam's Tube"],
				[alexs]: ["Alex's Tube"],
				"any:Tube": ["Tube"],
			}),
		);
		const opens = async (name?: string, app = "any:Tube") => {
			const answer = await seneschal.ask("core.app.open", { app }, name);
			return [apps(), answer.facts?.app];
		};
		expect(await opens("Alex")).toEqual([[alexs], "Alex's Tube"]);
		expect(await opens("Sam")).toEqual([[sams], "Sam's Tube"]);
		// Whoever has none, or is not known, gets the one last used; and what is named always opens.
		expect(await opens("Robin")).toEqual([[sams], "Sam's Tube"]);
		expect(await opens("Sam", alexs)).toEqual([[alexs], "Alex's Tube"]);
		expect(await opens()).toEqual([[alexs], "Alex's Tube"]);
		seneschal.people = null;
		expect(await opens("Sam")).toEqual([[alexs], "Alex's Tube"]);
		expect(await opens("Sam", "gone")).toEqual([[alexs], "gone"]);
		expect(JSON.stringify(logged)).toContain("Not done by voice");
		expect(JSON.stringify(logged)).not.toMatch(/p-47|Sam|Alex|Robin/);
	});

	it("knows nothing else, and says so", async () => {
		const seneschal = await seneschalHere();
		const { apps } = await start(seneschal);
		await connected(seneschal);
		for (const id of ["core.camera.show", "constructor", "core.screen.off"])
			await expect(seneschal.ask(id)).rejects.toThrow(`No command ${id}`);
		expect(apps()).toEqual([]);
	});
});

describe("who answers", () => {
	const at = (what: string) => `/api/surface/characters/isabeau/${what}`;
	const ISABEAU = {
		id: "isabeau",
		name: "Isabeau",
		accent: "#8c2f4b",
		portrait: at("portrait?v=1"),
		portraits: {
			thinking: at("portraits/thinking?v=2"),
			smile: at("portraits/smile?v=3"),
		},
	};
	const PICTURE = Buffer.from("RIFF\0\0\0\0WEBP and more");
	const shown = (core: Core) => core.state.get("presence.assistant");
	const shows = (core: Core, what: object | null) =>
		until(() =>
			what
				? expect(shown(core)).toMatchObject(what)
				: expect(shown(core)).toBeNull(),
		);

	it("is on the panel, with the picture for what they do", async () => {
		const seneschal = await seneschalHere();
		seneschal.pictures = {
			[ISABEAU.portrait]: PICTURE,
			[ISABEAU.portraits.thinking]: PICTURE,
			[ISABEAU.portraits.smile]: Buffer.from("no picture"),
		};
		const { core } = await start(seneschal);
		await connected(seneschal);
		expect(shown(core)).toEqual({ state: "idle" });
		seneschal.tells("assistant.character", ISABEAU);
		await shows(core, { character: { name: "Isabeau", colour: "#8c2f4b" } });
		const portrait = shown(core)!.character!.picture!;
		seneschal.tells("assistant.state", { state: "thinking" });
		await shows(core, { state: "thinking" });
		const thinking = shown(core)!.character!.picture!;
		seneschal.tells("assistant.state", { state: "speaking", mood: "smile" });
		await shows(core, { state: "speaking" });
		const smile = shown(core)!.character!.picture!;
		expect(shown(core)!.character!.pictures).toEqual([
			portrait,
			thinking,
			smile,
		]);
		// Without a picture for a mood or for speaking, their portrait.
		seneschal.tells("assistant.state", { state: "speaking", mood: "sad" });
		await shows(core, { character: { picture: portrait } });

		const get = (path: string) => core.media.fetch({ path, method: "GET" });
		const got = await get(thinking);
		expect(got).toMatchObject({
			status: 200,
			headers: { "Content-Type": "image/webp" },
		});
		expect((await get(portrait)).status).toBe(200);
		expect((await get(smile)).status).toBe(404);
		expect((await get(portrait.replace(/.$/, "x"))).status).toBe(404);
		expect(seneschal.fetched).toEqual([
			ISABEAU.portraits.thinking,
			ISABEAU.portrait,
			ISABEAU.portraits.smile,
		]);

		seneschal.tells("assistant.no_character");
		await until(() => expect(shown(core)).toEqual({ state: "speaking" }));
	});

	it("says which satellite is the panel's own, for the hub to find its timers", async () => {
		const seneschal = await seneschalHere();
		const { core } = await start(seneschal);
		const satellite = () =>
			(
				core.state.get("plugins.capabilities.assistant.presence")?.data as
					AssistantPresence | undefined
			)?.satellite;
		await until(() => expect(satellite()).toBe("sat-1"));
		seneschal.tells("display.place", {
			satellite: { id: "sat-2", name: "Hall satellite" },
			area: null,
		});
		await until(() => expect(satellite()).toBe("sat-2"));
		// It stays what it was while Seneschal is away.
		seneschal.status = "503 Service Unavailable";
		seneschal.drop();
		await until(() =>
			expect(core.state.get("plugins.instances")).toMatchObject({
				seneschal: { status: "degraded" },
			}),
		);
		expect(satellite()).toBe("sat-2");
		seneschal.place = { satellite: null, area: null };
		seneschal.status = null;
		await until(() => expect(satellite()).toBeNull());
	});

	it("takes nothing of a character that is not as agreed", async () => {
		const seneschal = await seneschalHere();
		const { core } = await start(seneschal);
		await connected(seneschal);
		const says = (params: object) =>
			seneschal.send({ method: "assistant.character", params });
		says({ id: "x" });
		says({
			...ISABEAU,
			accent: "red",
			portrait: "//elsewhere.example/picture",
			portraits: { idle: "https://elsewhere.example/picture" },
		});
		await until(() =>
			expect(shown(core)).toEqual({
				state: "idle",
				character: { name: "Isabeau" },
			}),
		);
	});

	it("is shown with what was heard and what is said", async () => {
		const seneschal = await seneschalHere();
		const { core, logged } = await start(seneschal);
		await connected(seneschal);
		const heard = (turn: number, text: string) =>
			seneschal.tells("assistant.heard", { turn, text });
		const reply = (turn: number, text: string) =>
			seneschal.tells("assistant.reply", { turn, text });
		seneschal.tells("assistant.state", { state: "thinking" });
		heard(1, "Turn on the secret lamp");
		await shows(core, { words: { heard: "Turn on the secret lamp" } });
		reply(1, "The secret lamp is on.");
		await shows(core, {
			words: {
				heard: "Turn on the secret lamp",
				said: "The secret lamp is on.",
			},
		});
		// Something else that was heard, and was not meant for anyone here.
		heard(2, "He said it is a secret");
		await until(() =>
			expect(shown(core)!.words).toEqual({ heard: "He said it is a secret" }),
		);
		reply(2, "");
		await until(() => expect(shown(core)!.words).toBeUndefined());
		// An answer to something that this panel was not told of.
		reply(3, "A secret.");
		await until(() =>
			expect(shown(core)!.words).toEqual({ said: "A secret." }),
		);
		// Nothing said to an older one takes nothing away.
		reply(2, "");
		seneschal.tells("assistant.state", { state: "speaking" });
		await shows(core, { state: "speaking", words: { said: "A secret." } });
		expect(JSON.stringify(logged)).not.toMatch(/secret/i);
	});

	it("asks for the words only while the hub shows them", async () => {
		const seneschal = await seneschalHere();
		const { core, health } = await start(seneschal);
		await connected(seneschal);
		const statuses = new Set<string>();
		core.state.subscribe("plugins.instances.seneschal", () =>
			statuses.add(health()[0]!),
		);
		const can = () => seneschal.hellos.at(-1)!.capabilities;
		core.settings.update({ assistantWords: false });
		await until(() =>
			expect(can()).toEqual(["display", "avatar", "media", "reminders"]),
		);
		await connected(seneschal);
		seneschal.tells("assistant.state", { state: "thinking" });
		seneschal.tells("assistant.heard", { turn: 1, text: "A secret" });
		await shows(core, { state: "thinking" });
		expect(shown(core)!.words).toBeUndefined();
		core.settings.update({ assistantWords: true });
		await until(() => expect(can()).toContain("captions"));
		await connected(seneschal);
		expect(seneschal.asked).toHaveLength(3);
		expect([...statuses]).toEqual(["ok"]);
		seneschal.tells("assistant.state", { state: "thinking" });
		seneschal.tells("assistant.heard", { turn: 2, text: "Something" });
		await shows(core, { words: { heard: "Something" } });
	});

	it("has the hub's own satellite wait as long as Seneschal says", async () => {
		const seneschal = await seneschalHere();
		const { core } = await start(seneschal);
		await connected(seneschal);
		const can = () => seneschal.hellos.at(-1)!.capabilities;
		expect(can()).not.toContain("ends_listening");
		const waitFor = vi.spyOn(core.satellite, "waitFor");
		core.satellite.attach({
			listen() {},
			stop() {},
			hush() {},
			mute() {},
			apply() {},
		});
		await until(() => expect(can()).toContain("ends_listening"));
		await connected(seneschal);
		seneschal.tells("assistant.wait", { seconds: 4 });
		await until(() => expect(waitFor).toHaveBeenCalledWith(4000));
	});

	it("makes the hub quieter while they listen, until they are done or gone", async () => {
		const seneschal = await seneschalHere();
		const { core } = await start(seneschal);
		await connected(seneschal);
		const media = () => core.state.get("settings.loudness").media;
		const before = media();
		seneschal.tells("assistant.character", ISABEAU);
		seneschal.tells("assistant.state", { state: "listening" });
		await until(() => expect(media()).toBeLessThan(before));
		seneschal.drop();
		await shows(core, {
			state: "idle",
			lost: true,
			character: { name: "Isabeau" },
		});
		await until(() => expect(media()).toBe(before));
		await connected(seneschal);
		await until(() => expect(shown(core)).not.toHaveProperty("lost"));
	});

	it("is nobody before the panel is paired", async () => {
		const seneschal = await seneschalHere();
		const { core, health } = await start(seneschal, { token: "" });
		await until(() => expect(health()[0]).toBe("down"));
		await shows(core, null);
	});
});

describe("the connection", () => {
	it("is made again when it is lost, and Seneschal is told everything again", async () => {
		const seneschal = await seneschalHere();
		const { health, open } = await start(seneschal);
		await connected(seneschal);
		seneschal.drop();
		await until(() => expect(health()[0]).toBe("degraded"));
		expect(health()[1]).toMatch(/reconnecting$/);
		await open("lists");
		await connected(seneschal);
		expect(health()).toEqual(["ok", undefined]);
		expect(seneschal.asked).toHaveLength(2);
		expect(seneschal.updates).toEqual([
			"commands.update",
			"lists.update",
			"offers.update",
			"commands.availability",
		]);
		expect(Object.keys(listed(seneschal, "app"))).toHaveLength(5);
		expect(await seneschal.ask("core.app.close")).toMatchObject({
			status: "done",
		});
	});

	it("is tried again until Seneschal is there", async () => {
		const seneschal = await seneschalHere();
		const settings = { ...seneschal.settings };
		const port = Number(new URL(settings.url).port);
		await seneschal.close();
		const attempts: number[] = [];
		const { health } = await start(seneschal, {
			settings,
			times: {
				...QUICK,
				backoff: (attempt) => (attempts.push(attempt), 30),
			},
		});
		await until(() => expect(attempts).toEqual([0, 1, 2]));
		expect(health()[0]).toBe("degraded");
		expect(health()[1]).toMatch(/unavailable$/);
		await seneschal.listen(port);
		await connected(seneschal);
		expect(health()).toEqual(["ok", undefined]);
		// Each wait begins at the start again.
		attempts.length = 0;
		seneschal.drop();
		await until(() => expect(attempts).toEqual([0]));
		await connected(seneschal);
	});

	it("waits longer each time, up to a minute", () => {
		expect([0, 1, 2, 5, 6, 20].map(TIMES.backoff)).toEqual([
			1000, 2000, 4000, 32_000, 60_000, 60_000,
		]);
	});

	it("ends with the plugin, for good", async () => {
		const seneschal = await seneschalHere();
		const { core } = await start(seneschal);
		await connected(seneschal);
		await core.plugins.remove("seneschal");
		await until(() => expect(seneschal.connections()).toBe(0));
		await wait(100);
		expect(seneschal.asked).toHaveLength(1);
	});

	it("is not tried again once the pairing is revoked", async () => {
		const seneschal = await seneschalHere();
		const { health } = await start(seneschal, { token: "revoked-since" });
		await until(() => expect(health()).toEqual(["down", own("revoked")]));
		await wait(100);
		expect(seneschal.asked).toEqual(["Bearer revoked-since"]);
		expect(seneschal.hellos).toEqual([]);
	});

	it("sends a server with another certificate nothing at all", async () => {
		const seneschal = await seneschalHere();
		const other = await seneschalHere();
		const { health } = await start(seneschal, {
			settings: {
				url: seneschal.settings.url,
				fingerprint: other.settings.fingerprint,
			},
		});
		await until(() =>
			expect(health()).toEqual(["down", own("otherCertificate")]),
		);
		await wait(100);
		expect(seneschal.asked).toEqual([]);
		expect(seneschal.connections()).toBe(0);
	});

	it.each([
		[["0.3", "0.10", "0.9"], "updateSkyhold", "0.10"],
		[["0.1"], "updateSeneschal", "0.1"],
	])(
		"says which to update when Seneschal speaks %j",
		async (protocols, key, theirs) => {
			const seneschal = await seneschalHere();
			seneschal.refuse = {
				code: -32001,
				message: "No version in common",
				data: { protocols },
			};
			const { core, health } = await start(seneschal);
			await until(() => expect(health()).toEqual(["down", own(key)]));
			expect(core.state.get("plugins.instances.seneschal")).toMatchObject({
				messages: [{ params: { theirs, ours: "0.2" } }],
			});
			await wait(100);
			expect(seneschal.asked).toHaveLength(1);
		},
	);

	it("waits while another has this pairing, and says what else was refused", async () => {
		const seneschal = await seneschalHere();
		seneschal.refuse = { code: -32002, message: "Connected already" };
		const { core, health } = await start(seneschal);
		await until(() =>
			expect(health()).toEqual(["degraded", own("alreadyConnected")]),
		);
		seneschal.refuse = { code: -32600, message: "Say hello first" };
		await until(() =>
			expect(core.state.get("plugins.instances.seneschal")).toMatchObject({
				status: "degraded",
				reason: "Seneschal answered something unexpected: Say hello first",
			}),
		);
		seneschal.refuse = null;
		await connected(seneschal);
		expect(health()).toEqual(["ok", undefined]);
	});

	it("needs a pairing, and one that can be used", async () => {
		const seneschal = await seneschalHere();
		const { health } = await start(seneschal, { settings: {} });
		await until(() => expect(health()).toEqual(["down", own("notPaired")]));
		const again = await start(seneschal, { token: "" });
		await until(() =>
			expect(again.health()).toEqual(["down", own("notPaired")]),
		);
		const broken = await start(seneschal, {
			settings: { ...seneschal.settings, fingerprint: "AB:CD" },
		});
		await until(() => expect(broken.health()[0]).toBe("down"));
		expect(broken.health()[1]).toMatch(/settings$/);
		expect(seneschal.asked).toEqual([]);
	});

	it("goes on when Seneschal does not take an update, and tells it again with the next", async () => {
		const seneschal = await seneschalHere();
		seneschal.refuseUpdate = { code: -32602, message: "Not like that" };
		const { logged, health, open } = await start(seneschal);
		await until(() =>
			expect(JSON.stringify(logged)).toContain("did not take an update"),
		);
		expect(health()).toEqual(["ok", undefined]);
		expect(seneschal.commands.size).toBe(0);
		seneschal.refuseUpdate = null;
		await open("lists");
		await connected(seneschal);
	});
});

describe("with a hub that the test plays", () => {
	const IDLE: VoiceState = {
		commands: ["media.pause"],
		words: false,
		media: { playing: false, paused: false, muted: false },
	};

	async function alone(
		times: Partial<Times>,
		invoke: () => Promise<VoiceResult> = async () => ({ status: "ok" }),
	) {
		const seneschal = await seneschalHere();
		let hear: (state: VoiceState) => void = () => {};
		const plugin = createSeneschalPlugin({ ...QUICK, ...times });
		const logged: unknown[] = [];
		await plugin.start({
			instanceId: "seneschal",
			hubId: "",
			settings: seneschal.settings,
			credentials: { token: TOKEN },
			health: () => {},
			log: (...entry: unknown[]) => logged.push(entry),
			publish: () => {},
			voice: {
				invoke,
				onState: (listener) => (hear = listener),
				words: () => {},
				wait: () => {},
			},
		} as Partial<PluginContext> as PluginContext);
		cleanup.push(() => plugin.stop!());
		return { seneschal, hear: (state: VoiceState) => hear(state), logged };
	}

	it("connects once the hub has said what it can do, and not before", async () => {
		const { seneschal, hear } = await alone({});
		await wait(60);
		expect(seneschal.asked).toEqual([]);
		hear(IDLE);
		await connected(seneschal);
		// Without a name of its own, any hub is called the same.
		expect(seneschal.hellos[0]).toMatchObject({ instance: "skyhold" });
	});

	it("keeps to what Seneschal takes, however often something changes", async () => {
		// Four updates a round at the most, and Seneschal takes ten a second.
		expect((4 * 1000) / TIMES.betweenUpdatesMs).toBeLessThan(10);
		const { seneschal, hear } = await alone({ betweenUpdatesMs: 100 });
		hear(IDLE);
		await connected(seneschal);
		const before = seneschal.updates.length;
		const started = performance.now();
		// Another name each time, so that every round has something to tell.
		const name = (i: number) => `Recipes ${i}`;
		for (let i = 0; i < 40; i++) {
			hear({
				...IDLE,
				apps: [{ id: "recipes", type: "recipes", names: [name(i)] }],
			});
			await wait(10);
		}
		// It has how things ended.
		await until(() =>
			expect(listed(seneschal, "app")).toEqual({ recipes: [name(39)] }),
		);
		const rounds = seneschal.updates.length - before;
		expect(rounds).toBeGreaterThan(1);
		// One at once at the most, and one after each wait.
		expect(rounds).toBeLessThanOrEqual(2 + (performance.now() - started) / 100);
	});

	it("answers in time when the hub takes long, and when it fails", async () => {
		let settle: (result: VoiceResult) => void = () => {};
		const slow = await alone(
			{ answerWithinMs: 50 },
			() => new Promise((resolve) => (settle = resolve)),
		);
		slow.hear(IDLE);
		await connected(slow.seneschal);
		expect(await slow.seneschal.ask("core.media.pause")).toEqual({
			status: "shown",
		});
		// Some have words for that.
		expect(
			await slow.seneschal.ask("core.recipe.open", { recipe: "pie" }),
		).toMatchObject({ outcome: "core.search.running" });
		settle({ status: "ok" });
		const failing = await alone({}, () =>
			Promise.reject(new Error("The hub is stopping")),
		);
		failing.hear(IDLE);
		await connected(failing.seneschal);
		expect(await failing.seneschal.ask("core.media.pause")).toEqual({
			status: "refused",
			outcome: "skyhold.failed",
		});
		expect(JSON.stringify(failing.logged)).toContain("The hub is stopping");
	});
});

describe("alarms and reminders (ADR-051)", () => {
	const HOME = { id: "kitchen", name: "Kitchen", alarms: true };
	const bins = {
		id: "bins",
		kind: "reminder",
		text: "Take the bins out",
		at: "2099-01-05T19:00:00+00:00",
		person: "Private Sam",
		rooms: [{ id: "loft", name: "Loft" }],
		repeats: true,
		days: ["monday"],
	};
	const wake = {
		id: "wake",
		kind: "alarm",
		at: "2099-01-06T07:00:00+00:00",
		rooms: [{ id: "kitchen", name: "Kitchen" }],
	};
	const cat = {
		id: "cat",
		text: "Private cat",
		at: "2026-12-31T18:00:00+00:00",
		aloud: true,
	};
	const COMING = {
		state: "ok",
		changeable: true,
		zone: "Europe/London",
		reminders: [bins, wake],
		rooms: [HOME, { id: "hall", name: "Hall", alarms: false }],
	};
	const entry = (core: Core) =>
		core.state.get("plugins.capabilities.reminders") as
			{ data: RemindersState; stale: boolean } | undefined;
	const notices = (core: Core) =>
		core.state.get("notifications.presented").notices;

	async function reminded() {
		const seneschal = await seneschalHere();
		seneschal.people = [{ id: "p1", name: "Private Sam" }];
		const hub = await start(seneschal);
		await connected(seneschal);
		const says = (coming: object, due: object = {}) => {
			seneschal.tells("reminders.coming", coming);
			seneschal.tells("reminders.due", due);
		};
		return { seneschal, says, ...hub };
	}

	it("shows what is due and what is coming, with the rooms and people to choose from", async () => {
		const { core, says, logged } = await reminded();
		says(COMING, { reminders: [cat], answered: ["old"] });
		await until(() => expect(entry(core)?.data.people).toHaveLength(1));
		expect(entry(core)).toMatchObject({
			stale: false,
			data: {
				changeable: true,
				timeZone: "Europe/London",
				due: [{ id: "seneschal/cat", text: "Private cat", aloud: true }],
				answered: ["seneschal/old"],
				coming: [
					{
						id: "seneschal/bins",
						person: "Private Sam",
						rooms: ["seneschal/loft"],
						repeats: true,
						days: ["monday"],
					},
					{ id: "seneschal/wake", kind: "alarm" },
				],
				people: ["Private Sam"],
			},
		});
		expect(entry(core)!.data.rooms).toEqual([
			{ id: "seneschal/kitchen", name: "Kitchen", alarms: true, here: true },
			{ id: "seneschal/hall", name: "Hall" },
			{ id: "seneschal/loft", name: "Loft" },
		]);
		expect(notices(core)[0]!.title).toBe("Private cat");
		expect(JSON.stringify(logged)).not.toContain("Private");
	});

	it("shows a request for later with the character that will do it", async () => {
		const { core, seneschal, says } = await reminded();
		const lights = {
			...wake,
			id: "lights",
			kind: "request",
			text: "Turn off the lights",
			character: "Peregrine",
		};
		says({ ...COMING, reminders: [lights] });
		await until(() => expect(entry(core)).toBeDefined());
		expect(entry(core)!.data.coming).toEqual([
			{
				id: "seneschal/lights",
				kind: "request",
				text: "Turn off the lights",
				at: lights.at,
				character: "Peregrine",
				rooms: ["seneschal/kitchen"],
			},
		]);
		seneschal.result = { done: false, reason: "not_understood" };
		expect(
			await core.invoke(
				"reminders.change",
				{
					reminder: "seneschal/lights",
					text: "Flibber the lights",
					at: "2099-01-06T07:00",
					rooms: [],
				},
				ui,
			),
		).toMatchObject({ status: "failed", code: "not-understood" });
	});

	it("leaves out what is of a kind it does not know", async () => {
		const { core, seneschal, says } = await reminded();
		const lights = { ...bins, id: "lights", kind: "future" };
		says({ ...COMING, reminders: [lights, wake] });
		await until(() => expect(entry(core)).toBeDefined());
		expect(entry(core)!.data.coming.map(({ id }) => id)).toEqual([
			"seneschal/wake",
		]);
		// The schema that this knows has no such kind.
		expect(seneschal.problems.splice(0)).toHaveLength(1);
	});

	it("asks Seneschal for what somebody does on the panel", async () => {
		const { core, seneschal, says } = await reminded();
		says(COMING, { reminders: [cat] });
		await until(() => expect(notices(core)).toHaveLength(1));
		const ask = (command: string, args: object) =>
			core.invoke(`reminders.${command}`, args, ui);
		const at = "2099-01-05T20:00";
		const rooms = ["seneschal/hall"];
		await ask("add", { kind: "reminder", text: "Call home", at, rooms });
		await ask("change", {
			reminder: "seneschal/bins",
			every: true,
			text: "Bins",
			at,
			days: ["monday", "friday"],
			rooms: [],
			person: "Private Sam",
		});
		await ask("cancel", { reminder: "seneschal/bins", every: false });
		await ask("done", { reminder: "seneschal/cat" });
		await ask("again", { reminder: "seneschal/cat" });
		expect(seneschal.requested).toEqual([
			[
				"reminders.add",
				{ kind: "reminder", text: "Call home", at, rooms: ["hall"] },
			],
			[
				"reminders.change",
				{
					id: "bins",
					every: true,
					text: "Bins",
					at,
					days: ["monday", "friday"],
					rooms: [],
					person: "Private Sam",
				},
			],
			["reminders.cancel", { id: "bins", every: false }],
			["reminders.answer", { id: "cat" }],
			["reminders.answer", { id: "cat", later: true, minutes: 10 }],
		]);
	});

	it("says why Seneschal does not do it", async () => {
		const { core, seneschal, says } = await reminded();
		says(COMING);
		await until(() => expect(entry(core)).toBeDefined());
		const cancel = async () => {
			const r = await core.invoke(
				"reminders.cancel",
				{ reminder: "seneschal/bins" },
				ui,
			);
			return r.status === "failed" ? r.code : r.status;
		};
		seneschal.result = { done: false, reason: "gone" };
		expect(await cancel()).toBe("gone");
		seneschal.result = { done: false, reason: "no_room" };
		expect(await cancel()).toBe("no-room");
		seneschal.result = { done: false, reason: "away" };
		expect(await cancel()).toBe("unavailable");
		seneschal.refuseRequest = { code: -32004, message: "not allowed" };
		expect(await cancel()).toBe("not-allowed");
		seneschal.drop();
		await until(() => expect(entry(core)!.stale).toBe(true));
		expect(await cancel()).toBe("unavailable");
	});

	it("keeps the list as out of date while the calendar or Seneschal is away", async () => {
		const { core, seneschal, says, health } = await reminded();
		says(COMING);
		await until(() => expect(entry(core)?.stale).toBe(false));
		const before = entry(core)!.data.updatedAt;
		seneschal.tells("reminders.coming", { state: "away" });
		await until(() => expect(entry(core)?.stale).toBe(true));
		expect(health()).toEqual(["degraded", own("remindersAway")]);
		expect(entry(core)!.data).toMatchObject({ updatedAt: before });
		expect(entry(core)!.data.coming).toHaveLength(2);
		// The assistant itself is there.
		expect(
			core.state.get("plugins.capabilities.assistant.presence"),
		).toMatchObject({ stale: false });
		says(COMING);
		await until(() => expect(entry(core)?.stale).toBe(false));
		expect(health()).toEqual(["ok", undefined]);
		seneschal.drop();
		await until(() => expect(entry(core)?.stale).toBe(true));
		await connected(seneschal);
		expect(entry(core)!.data.coming).toHaveLength(2);
	});

	it("shows nothing of them where they are not set up or not allowed", async () => {
		const { core, seneschal, says, health } = await reminded();
		seneschal.tells("reminders.coming", { state: "not_set_up" });
		await wait(30);
		expect(entry(core)).toBeUndefined();
		says(COMING, { reminders: [cat] });
		await until(() => expect(notices(core)).toHaveLength(1));
		const offered = () => Object.keys(listed(seneschal, "app"));
		await until(() => expect(offered()).toContain("reminders"));
		seneschal.tells("reminders.coming", { state: "not_allowed" });
		await until(() => expect(entry(core)).toBeUndefined());
		await until(() => expect(offered()).not.toContain("reminders"));
		expect(notices(core)).toEqual([]);
		expect(health()).toEqual(["ok", undefined]);
	});
});
