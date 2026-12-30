import {
	PluginError,
	type MediaItem,
	type PluginContext,
	type PluginDefinition,
	type SpokenItem,
} from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	searchFor,
	SLOW_SEARCH_MS,
	type OpenResult,
	type StoredConfiguredWidget,
} from "../src";
import { nullPlatform } from "../src/platform";
import { inProcessLauncher } from "../src/plugins/in-process";
import { cookbook } from "./cookbook";
import { addPlugin, assistant, makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const GRANTS = ["widget.open", "widget.close", "results.open"];
const UPDATED = "2026-11-21T07:42:00Z";

const album: MediaItem = {
	id: "arrival",
	kind: "album",
	name: "Arrival",
	playable: true,
};
const book: SpokenItem = {
	id: "emma",
	kind: "audiobook",
	title: "Emma",
	playable: true,
};

/** A library whose every search takes `slowMs`, and finds the one thing that has these words. */
function library(pluginId: string, spoken = true) {
	let ctx: PluginContext;
	const shelf = {
		searches: [] as unknown[],
		slowMs: 0,
		broken: false,
		definition: (): PluginDefinition => ({
			pluginId,
			version: "1",
			provides: [spoken ? "spoken.library" : "media.library"],
			queries: {
				[spoken ? "spoken.search" : "media.search"]: async (params) => {
					shelf.searches.push(params);
					if (shelf.slowMs)
						await new Promise((done) => setTimeout(done, shelf.slowMs));
					if (shelf.broken) throw new PluginError("offline", "Not there");
					const { text } = params as { text: string };
					const has = /abba|emma/i.test(text);
					return { items: has ? [spoken ? book : album] : [] };
				},
			},
			start(started) {
				ctx = started;
				if (spoken) return shelf.has(true);
				ctx.publish("media.library", {
					version: 1,
					categories: ["album"],
					features: { searchSources: false },
					updatedAt: UPDATED,
				});
			},
		}),
		/** Whether it has a search. */
		has: (search: boolean) =>
			ctx.publish("spoken.library", {
				version: 1,
				owner: "Sam",
				categories: ["audiobook"],
				features: { search },
				updatedAt: UPDATED,
			}),
	};
	return shelf;
}

const listensTo = (instance: string, name: string): StoredConfiguredWidget => ({
	id: instance,
	type: "listen",
	name,
	sources: { "spoken.library": { mode: "prefer", instances: [instance] } },
});

async function setup(restricted: string[] = []) {
	const speaker = assistant();
	const music = library("music", false);
	const books = library("books");
	const kids = library("kids");
	const core = makeCore({
		pluginLauncher: inProcessLauncher({
			music: music.definition,
			books: books.definition,
			kids: kids.definition,
			cookbook: cookbook().definition,
			assistant: speaker.definition,
		}),
		platform: {
			...nullPlatform,
			display: { ...nullPlatform.display, setPower: async () => {} },
		},
		widgetTypeNames: (type) =>
			type === "listen" ? ["Listen", "audiobooks"] : [],
	});
	for (const id of ["music", "books", "kids", "cookbook"])
		addPlugin(core, id, [], id, restricted.includes(id));
	core.settings.update({
		widgets: [
			{
				id: "listen",
				type: "listen",
				sources: { "spoken.library": { mode: "prefer", instances: ["books"] } },
			},
			listensTo("kids", "Kids' books"),
		],
	});
	addPlugin(core, "assistant", GRANTS);
	await settle();
	/** Ask to search by voice: why not, or what it opened on. */
	const search = async (args: object) => {
		const r = await speaker.ask("widget.open", args);
		if (r.status === "failed") return r.code;
		return r.status === "ok" ? (r.value as OpenResult).opened : r.status;
	};
	/** Open an app by touch, a moment after what was before. */
	const touch = async (configured: string, zone = "adult") => {
		await vi.advanceTimersByTimeAsync(5);
		const r = await core.invoke<OpenResult>(
			"widget.open",
			{ configured, target: { zone } },
			ui,
		);
		return r.status === "ok" ? r.value.widgetId : r.status;
	};
	const front = () => core.widgets.openApps()[0];
	return { core, speaker, music, books, kids, search, touch, front };
}

/** Until an assistant has been told of a change. */
const settle = () => vi.advanceTimersByTimeAsync(200);

describe("searching Music and Listen by voice", () => {
	it("shows the words in the app at once, and says what came of them", async () => {
		const { core, music, search, front, touch } = await setup();
		const widgetId = await touch("music");
		const snapshot = { tab: "album", item: "music/x", now: true, player: "p" };
		await core.invoke("widget.snapshot", { widgetId, snapshot }, ui);

		music.slowMs = 1000;
		const asked = search({ configured: "music", search: " the Abba " });
		await vi.advanceTimersByTimeAsync(0);
		// What the app keeps besides stays, such as the speaker someone chose.
		const words = { tab: "search", search: "the Abba", player: "p" };
		expect(front()).toMatchObject({ id: widgetId });
		expect(front()!.snapshot).toEqual({ ...words, searches: 1 });
		await vi.advanceTimersByTimeAsync(1000);
		expect(await asked).toEqual({ app: "music", name: "the Abba" });

		// The same words again are another search.
		music.slowMs = 0;
		await search({ configured: "music", search: "the Abba" });
		expect(front()!.snapshot).toEqual({ ...words, searches: 2 });
		core.stop();
	});

	it("says that there is nothing, that it failed or that it takes a while, with the app open", async () => {
		const { core, books, search, front } = await setup();
		const emma = { configured: "listen", search: "Emma" };
		expect(await search({ configured: "listen", search: "Ulysses" })).toEqual({
			app: "listen",
			name: "Ulysses",
			search: "nothing",
		});
		expect(front()!.type).toBe("listen");
		books.broken = true;
		expect(await search(emma)).toMatchObject({ search: "failed" });
		books.broken = false;
		for (const [slowMs, how] of [
			[SLOW_SEARCH_MS - 100, undefined],
			[SLOW_SEARCH_MS + 100, "running"],
		] as const) {
			books.slowMs = slowMs;
			const asked = search(emma);
			await vi.advanceTimersByTimeAsync(SLOW_SEARCH_MS + 100);
			expect((await asked) as object).toEqual({
				app: "listen",
				name: "Emma",
				...(how ? { search: how } : {}),
			});
		}
		core.stop();
	});

	it("asks the library once, for the app and for the answer", async () => {
		const { core, music, search, front } = await setup();
		/** As the panel asks, for its app. */
		const panel = (text: string) =>
			core.queries.query(
				"media.library",
				"media.search",
				searchFor(text),
				new AbortController().signal,
				front()?.id,
			);
		music.slowMs = 500;
		const asked = search({ configured: "music", search: "Abba" });
		await vi.advanceTimersByTimeAsync(50);
		const [same, other] = [panel("Abba"), panel("Queen")];
		await vi.advanceTimersByTimeAsync(500);
		expect(await asked).toEqual({ app: "music", name: "Abba" });
		expect(await same).toMatchObject({
			result: { items: [{ id: "music/arrival" }] },
		});
		expect(await other).toMatchObject({ result: { items: [] } });
		expect(music.searches).toEqual([searchFor("Abba"), searchFor("Queen")]);

		// Another time it is asked again. What the panel asks may stay without an answer, when the panel
		// goes, so nobody else waits for that.
		const alone = [panel("Abba"), panel("Abba")];
		await vi.advanceTimersByTimeAsync(500);
		await Promise.all(alone);
		expect(music.searches).toHaveLength(4);
		core.stop();
	});

	it("takes the app last used of a few, and the one in front when none is named", async () => {
		const { core, speaker, search, touch, front, kids, books } = await setup();
		const of = async (args: object) => {
			await vi.advanceTimersByTimeAsync(5);
			const opened = await search({ search: "emma", ...args });
			return typeof opened === "string" ? opened : opened?.app;
		};
		const audiobooks = { among: ["listen", "kids"] };
		// None was used, and none is in front.
		expect(await of({})).toBe("which-app");
		expect(core.widgets.openApps()).toEqual([]);
		expect(await of(audiobooks)).toBe("listen");
		await touch("kids");
		expect(await of(audiobooks)).toBe("kids");
		expect(kids.searches).toEqual([searchFor("emma")]);
		expect(books.searches).toHaveLength(1);
		// Also once it is closed for now.
		await core.invoke("widget.minimise", { widgetId: front()!.id }, ui);
		expect(await of(audiobooks)).toBe("kids");
		// Which one it was, whoever asked is told.
		expect(await speaker.ask("widget.open", audiobooks)).toMatchObject({
			status: "ok",
			value: { configured: "kids" },
		});
		expect(await of({ among: ["music", "listen"] })).toBe("listen");

		await touch("music", "shared");
		expect(await of({})).toBe("music");
		// One that cannot be searched may be in front of it.
		await touch("draw");
		expect(await of({})).toBe("music");
		await touch("recipes");
		expect(await search({ search: "leeks" })).toEqual({
			app: "recipes",
			name: "leeks",
		});
		expect(await of({ among: ["draw", "gone"] })).toBe("unknown-widget");
		// By touch or over MQTT, an app is always named.
		for (const ctx of [ui, mqtt])
			for (const args of [{ search: "x" }, audiobooks])
				expect(
					(await core.invoke("widget.open", args, ctx)).status,
					JSON.stringify(args),
				).toBe("failed");
		core.stop();
	});

	it("closes the one of a few that is open, the one last used first", async () => {
		const { core, speaker, touch, front } = await setup();
		const close = async (...among: string[]) => {
			const r = await speaker.ask("widget.close", { among });
			return r.status === "ok" ? r.value : r.status === "failed" && r.code;
		};
		expect(await close("listen", "kids")).toBe("none-open");
		await touch("listen");
		await touch("kids", "shared");
		expect(await close("draw", "listen")).toEqual({ configured: "listen" });
		await touch("listen");
		await touch("draw", "shared");
		expect(await close("listen", "kids")).toEqual({ configured: "listen" });
		expect(await close("listen", "kids")).toBe("not-open");
		expect(front()!.type).toBe("draw");
		expect(
			(await core.invoke("widget.close", { among: ["draw"] }, ui)).status,
		).toBe("failed");
		core.stop();
	});

	it("takes a children's app only when it is open or named, or there is no other", async () => {
		const { core, search, touch, front } = await setup(["kids"]);
		const which = async (args: object) => {
			await vi.advanceTimersByTimeAsync(5);
			return ((await search({ search: "emma", ...args })) as { app: string })
				.app;
		};
		const audiobooks = { among: ["kids", "listen"] };
		await touch("kids");
		expect(await which(audiobooks)).toBe("kids");
		// It was the one last used, and is not on the screen any more.
		await core.invoke("widget.close", { widgetId: front()!.id }, ui);
		expect(await which(audiobooks)).toBe("listen");
		expect(await which({ configured: "kids" })).toBe("kids");
		await core.invoke("widget.close", { widgetId: front()!.id }, ui);
		expect(await which({ among: ["kids"] })).toBe("kids");
		core.stop();
	});

	it("takes the household's own app for a library that the type's default app shows too", async () => {
		const { core, speaker, search, touch, front } = await setup();
		core.settings.update({
			widgets: [
				...core.settings.get().widgets,
				listensTo("books", "Sam's books"),
			],
		});
		await settle();
		const spoken = () =>
			speaker.now()!.apps!.filter(({ type }) => type === "listen");
		const own = { type: "listen", search: true, finds: ["book", "podcast"] };
		expect(spoken()).toEqual([
			{ ...own, id: "listen", names: ["Listen"], sameAs: "books" },
			// People may call each what they call that type of app.
			{ ...own, id: "kids", names: ["Kids' books", "audiobooks"] },
			{ ...own, id: "books", names: ["Sam's books", "audiobooks"] },
		]);
		const emma = { among: ["listen", "kids", "books"], search: "Emma" };
		expect(await search(emma)).toMatchObject({ app: "books" });
		// What someone uses stays: they look at that one.
		await touch("listen", "shared");
		expect(await search(emma)).toMatchObject({ app: "listen" });
		expect(front()!.type).toBe("listen");
		core.stop();
	});

	it("asks nothing when there is only one library to search", async () => {
		const { core, search } = await setup();
		core.settings.update({
			widgets: [
				{ id: "recipes", type: "recipes", hidden: true },
				{ id: "music", type: "music", hidden: true },
				listensTo("books", "Sam's books"),
			],
		});
		await settle();
		expect(await search({ search: "Emma" })).toMatchObject({ app: "books" });
		core.stop();
	});

	it("is for apps that have a search, which the assistant is told", async () => {
		const { core, speaker, search, kids } = await setup();
		const searchable = () =>
			speaker.now()!.apps!.flatMap((app) => (app.search ? [app.id] : []));
		expect(searchable()).toEqual(["recipes", "music", "listen", "kids"]);
		// What there is to find in each, what it is most for first. None plays what it finds.
		const apps = Object.fromEntries(speaker.now()!.apps!.map((a) => [a.id, a]));
		expect(apps.music!.finds).toEqual(["music", "book", "podcast"]);
		expect(apps.kids!.finds).toEqual(["book", "podcast"]);
		expect(apps.recipes).not.toHaveProperty("finds");
		expect(speaker.now()!.apps!.some(({ plays }) => plays)).toBe(false);
		expect(
			await search({ configured: "music", search: "Abba", play: true }),
		).toBe("unsupported-args");
		kids.has(false);
		await settle();
		expect(searchable()).toEqual(["recipes", "music", "listen"]);
		expect(await search({ configured: "kids", search: "Emma" })).toBe(
			"unsupported-args",
		);
		expect(await search({ configured: "draw", search: "Emma" })).toBe(
			"unsupported-args",
		);
		expect(await search({ configured: "listen", search: "  " })).toBe(
			"unsupported-args",
		);
		core.stop();
	});

	it("wakes the display as the app opens, not only once there is an answer", async () => {
		const { core, music, search } = await setup();
		const power = () => core.state.get("display").power;
		await core.invoke("display.sleep", {}, ui);
		music.slowMs = 1000;
		const asked = search({ configured: "music", search: "Abba" });
		await vi.advanceTimersByTimeAsync(10);
		expect(power()).toBe("on");
		await vi.advanceTimersByTimeAsync(1000);
		await asked;
		// One that is open already does the same.
		await core.invoke("display.sleep", {}, ui);
		const again = search({ configured: "music", search: "Abba" });
		await vi.advanceTimersByTimeAsync(10);
		expect(power()).toBe("on");
		await vi.advanceTimersByTimeAsync(1000);
		await again;
		core.stop();
	});
});

describe("choosing from what Music and Listen list", () => {
	it("opens what was chosen, and never plays it", async () => {
		const { core, speaker, search, front } = await setup();
		await search({ configured: "music", search: "Abba" });
		const results = [
			{ id: "music/arrival", name: "Arrival" },
			{ id: "music/song", name: "Dancing Queen" },
		];
		await core.invoke("widget.results", { widgetId: front()!.id, results }, ui);
		expect(
			await speaker.ask("results.open", { item: "music/song" }),
		).toMatchObject({
			status: "ok",
			value: { opened: { app: "music", name: "Dancing Queen" } },
		});
		expect(front()!.snapshot).toEqual({
			tab: "search",
			search: "Abba",
			searches: 1,
			item: "music/song",
		});
		expect(core.state.get("media.hubPlayer")).toMatchObject({ queue: [] });
		core.stop();
	});

	it("is not for a command to give", async () => {
		const { core, speaker } = await setup();
		const args = {
			configured: "music",
			item: { id: "music/song", name: "Dancing Queen" },
		};
		for (const ctx of [ui, mqtt])
			expect(await core.invoke("widget.open", args, ctx)).toMatchObject({
				status: "rejected",
				reason: "invalid-args",
			});
		expect(await speaker.say("widget.open", args)).toBe("invalid-args");
		core.stop();
	});
});
