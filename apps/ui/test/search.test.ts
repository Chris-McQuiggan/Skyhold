import { inProcessLauncher, type OpenResult } from "@skyhold/core";
import {
	PluginError,
	type MediaItem,
	type PluginDefinition,
	type SpokenItem,
} from "@skyhold/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { buttonByText, mountApp, settle } from "./helpers";

afterEach(() => {
	document.body.innerHTML = "";
});

const ui = { channel: "ui", source: "ui" } as const;
const UPDATED = "2026-11-27T10:00:00Z";

/** How the library answers a search, and what it was asked. */
interface Library {
	searched: string[];
	found: "some" | "none" | "failed";
	/** The search waits for this. */
	until?: Promise<void>;
	gone?: boolean;
}

function answers<T>(library: Library, items: T[]) {
	return async (params: unknown) => {
		library.searched.push((params as { text: string }).text);
		await library.until;
		if (library.found === "failed") throw new PluginError("offline", "Gone");
		return { items: library.found === "some" ? items : [] };
	};
}

const song: MediaItem = {
	id: "song",
	kind: "track",
	name: "Dancing Queen",
	playable: true,
};
const album: MediaItem = {
	id: "album",
	kind: "album",
	name: "Arrival",
	playable: true,
};
const music = (library: Library): PluginDefinition => ({
	pluginId: "library",
	version: "0",
	provides: ["media.library"],
	queries: {
		"media.recent": () => ({ items: [{ ...album, name: "Blue" }] }),
		"media.search": answers(library, [album, song]),
		"media.item": (params) => {
			if (library.gone) throw new PluginError("not-found", "No such item");
			const { id } = params as { id: string };
			const item = id === "album" ? album : song;
			return { item, children: item === album ? [song] : [] };
		},
	},
	start(ctx) {
		ctx.publish("media.library", {
			version: 1,
			categories: ["album"],
			features: { searchSources: false },
			updatedAt: UPDATED,
		});
	},
});

const author: SpokenItem = {
	id: "author",
	kind: "author",
	title: "Jane Austen",
	playable: false,
};
const book: SpokenItem = {
	id: "book",
	kind: "audiobook",
	title: "Emma",
	playable: true,
};
const listen = (library: Library): PluginDefinition => ({
	pluginId: "library",
	version: "0",
	provides: ["spoken.library"],
	queries: {
		"spoken.home": () => ({
			shelves: [
				{ kind: "continue", items: [book] },
				{ kind: "recently-added", items: [book] },
			],
		}),
		"spoken.search": answers(library, [author, book]),
		"spoken.item": (params) => {
			if (library.gone) throw new PluginError("not-found", "No such item");
			const { id } = params as { id: string };
			const item = id === "book" ? book : author;
			return { item, children: item === author ? [book] : [], owner: "Sam" };
		},
	},
	start(ctx) {
		ctx.publish("spoken.library", {
			version: 1,
			owner: "Sam",
			categories: ["audiobook"],
			features: { search: true },
			updatedAt: UPDATED,
		});
	},
});

const APPS = [
	{
		type: "music",
		plugin: music,
		home: ["Blue"],
		// As it lists them.
		found: ["Arrival", "Dancing Queen"],
		/** One with others in it, and those. */
		holder: ["library/album", "Arrival"],
		held: ["Dancing Queen"],
	},
	{
		type: "listen",
		plugin: listen,
		home: ["Emma", "Emma"],
		// Books before authors, whatever the library puts first.
		found: ["Emma", "Jane Austen"],
		holder: ["library/author", "Jane Austen"],
		held: ["Emma"],
	},
] as const;

describe.each(APPS)("the search page of $type", (app) => {
	async function mount() {
		// They are loaded when first shown.
		await import("../src/widgets/music/MusicWidget.vue");
		await import("../src/widgets/listen/ListenWidget.vue");
		const library: Library = { searched: [], found: "some" };
		const { wrapper, core } = await mountApp({
			pluginLauncher: inProcessLauncher({ library: () => app.plugin(library) }),
		});
		core.plugins.add({
			instanceId: "library",
			pluginId: "library",
			entry: "x",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: "",
		});
		await settle();
		const open = async (args: object = {}) => {
			const r = await core.invoke<OpenResult>(
				"widget.open",
				{ type: app.type, ...args },
				ui,
			);
			await settle();
			if (r.status !== "ok") throw new Error("not opened");
			return r.value;
		};
		const frame = () => wrapper.get(`[data-widget-type="${app.type}"]`);
		/** What it says there is to choose from. */
		const listed = () => {
			const all = Object.values(core.state.get("widgets.results"));
			return all[0]?.map(({ name }) => name) ?? [];
		};
		const field = () => frame().get<HTMLInputElement>('input[type="search"]');
		return { core, wrapper, library, open, frame, listed, field };
	}

	it("shows what is found for the words that it is opened on, and says so in that order", async () => {
		const { core, open, frame, listed, field, library } = await mount();
		await open();
		expect(listed()).toEqual(app.home);
		const { opened } = await open({ search: "abba" });
		expect(opened).toEqual({ app: app.type, name: "abba" });
		expect(field().element.value).toBe("abba");
		for (const name of app.found) expect(frame().text()).toContain(name);
		// The library does not say how many books someone wrote.
		expect(frame().text()).not.toContain("0 books");
		expect(listed()).toEqual(app.found);
		// The panel's own search and the one that the answer waited for were one.
		expect(library.searched).toEqual(["abba"]);
		core.stop();
	});

	it("says how it goes, and searches the same words again when asked again", async () => {
		const { core, open, frame, listed, field, library } = await mount();
		let answer = () => {};
		library.until = new Promise((done) => (answer = done));
		const opening = open({ search: "abba" });
		await expect.poll(() => frame().text()).toContain("Searching…");
		answer();
		await opening;
		expect(frame().text()).not.toContain("Searching…");

		library.found = "none";
		await open({ search: "abba" });
		expect(frame().text()).toContain("Nothing found for “abba”");
		expect(listed()).toEqual([]);

		library.found = "failed";
		await field().setValue(" queen ");
		await frame().get("form").trigger("submit");
		await settle();
		expect(frame().text()).toContain("The search did not work. Try again.");
		library.found = "some";
		await buttonByText(frame().get("form") as never, "Search").trigger("click");
		await settle();
		expect(listed()).toEqual(app.found);
		expect(library.searched.slice(-2)).toEqual(["queen", "queen"]);
		// Without words there is nothing to search for.
		await field().setValue("  ");
		await frame().get("form").trigger("submit");
		await settle();
		expect(listed()).toEqual(app.found);
		core.stop();
	});

	it("shows what is found again when it comes back", async () => {
		const { core, open, frame, listed, field } = await mount();
		const { widgetId } = await open({ search: "abba" });
		await core.invoke("widget.minimise", { widgetId }, ui);
		await settle();
		expect(listed()).toEqual([]);
		await open();
		expect(field().element.value).toBe("abba");
		expect(frame().text()).toContain(app.found[0]);
		expect(listed()).toEqual(app.found);
		core.stop();
	});

	it("opens one of them, and lists what is in it", async () => {
		const { core, wrapper, open, frame, listed, library } = await mount();
		await open({ search: "abba" });
		const [id, name] = app.holder;
		const choose = async () => {
			const args = { configured: app.type, item: { id, name } };
			await core.widgets.openWithArgs(args, ui);
			await settle();
		};
		await choose();
		expect(
			frame()
				.get(app.type === "music" ? "h3" : "h4")
				.text(),
		).toBe(name);
		expect(listed()).toEqual(app.held);
		// In words or as an icon.
		await frame()
			.findAll("button")
			.find((b) => [b.text(), b.attributes("aria-label")].includes("Back"))!
			.trigger("click");
		await settle();
		expect(listed()).toEqual(app.found);
		// One that is gone since: the page stays, to choose another.
		library.gone = true;
		await choose();
		expect(listed()).toEqual(app.found);
		expect(wrapper.text()).toContain("did not work");
		library.gone = false;
		await choose();
		expect(listed()).toEqual(app.held);
		core.stop();
	});
});
