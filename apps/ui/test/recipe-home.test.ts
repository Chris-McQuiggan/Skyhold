import { inProcessLauncher } from "@skyhold/core";
import type { PlanEntry, PluginDefinition, RecipeSummary } from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buttonByText, mountApp, settle } from "./helpers";

afterEach(() => {
	document.body.innerHTML = "";
});
const ui = { channel: "ui", source: "ui" } as const;

const recipe = (id: string, name: string): RecipeSummary => ({ id, name });

interface Options {
	/** It answers nothing. */
	failing?: boolean;
	/** Its searches are answered once this is. */
	until?: Promise<unknown>;
}

/** A recipes source with more organisers than fit, paged search, and a varied plan. */
function source(options: Options = {}): {
	plugin: PluginDefinition;
	searches: unknown[];
} {
	const searches: unknown[] = [];
	const plan: PlanEntry[] = [
		{
			id: "w1",
			date: "2026-11-24",
			meal: "dinner",
			recipe: recipe("stew", "Beef stew"),
		},
		{ id: "w2", date: "2026-11-25", meal: "lunch", title: "Out" },
		{
			id: "w3",
			date: "2026-11-23",
			endDate: "2026-11-29",
			meal: "side",
			title: "Fruit bowl",
		},
		{
			id: "w4",
			date: "2026-11-23",
			endDate: "2026-11-29",
			meal: "dinner",
			recipe: recipe("chilli", "Batch chilli"),
		},
		{
			id: "w5",
			date: "2026-11-26",
			meal: "dinner",
			title: "Takeaway",
			text: "Friday treat",
		},
	];
	const tags = Array.from({ length: 15 }, (_, i) => ({
		id: `t${i}`,
		name: `Tag ${String(i).padStart(2, "0")}`,
		count: i,
	}));
	const fail = () => {
		if (options.failing) throw new Error("offline");
	};
	const plugin: PluginDefinition = {
		pluginId: "test-recipes",
		version: "0.0.0",
		provides: ["recipes"],
		queries: {
			"recipes.search": async (p) => {
				await options.until;
				fail();
				searches.push(p);
				const { cursor, name } = p as { cursor?: string; name?: string };
				if (name)
					return {
						items: ["Apple pie", "Piece of cake", "Beef pie"].map((r) =>
							recipe(r[0]!, r),
						),
						next: "page2",
					};
				return cursor
					? { items: [recipe("a", "First page"), recipe("b", "Second page")] }
					: { items: [recipe("a", "First page")], next: "page2" };
			},
			"recipes.plan": () => {
				fail();
				return { entries: plan };
			},
			"recipes.recent": () => {
				fail();
				return {
					made: [recipe("made", "Made last week")],
					added: [recipe("new", "Newly added")],
				};
			},
			"recipes.get": (p) => ({
				...recipe((p as { recipe: string }).recipe, "Beef pie"),
				id: (p as { recipe: string }).recipe,
				categories: [],
				tags: [],
				tools: [],
				ingredients: [],
				steps: [],
				notes: [],
			}),
		},
		start(ctx) {
			ctx.publish("recipes", {
				version: 1,
				features: {
					stepDurations: false,
					favourites: true,
					cookbooks: true,
					tools: false,
				},
				organisers: {
					categories: [{ id: "c", name: "Dinner", count: 3 }],
					tags,
					tools: [],
					cookbooks: [{ id: "k", name: "Family book" }],
				},
				today: [],
				updatedAt: new Date().toISOString(),
			});
		},
	};
	return { plugin, searches };
}

async function openHome(options: Options = {}) {
	await import("../src/widgets/recipe/RecipeWidget.vue");
	const s = source(options);
	const app = await mountApp({
		pluginLauncher: inProcessLauncher({ "test-recipes": () => s.plugin }),
	});
	app.core.plugins.add({
		instanceId: "dev",
		pluginId: "test-recipes",
		entry: "in-process",
		settings: {},
		credentials: {},
		grants: [],
		dataDir: "",
	});
	await settle();
	await app.core.invoke(
		"widget.open",
		{ type: "recipes", target: { zone: "adult" } },
		ui,
	);
	await new Promise((r) => setTimeout(r, 200));
	await settle();
	const frame = () => app.wrapper.get('[data-widget-type="recipes"]');
	const tab = async (name: string) => {
		const t = frame()
			.findAll('[role="tab"]')
			.find((b) => b.text() === name);
		await t!.trigger("click");
		await settle();
	};
	return { ...app, ...s, frame, tab };
}

describe("Recipe widget home, browse, plan and search", () => {
	it("shows nothing planned today, the week ahead, and recent recipes", async () => {
		const { frame, core } = await openHome();
		const text = frame().text();
		expect(text).toContain("Nothing planned");
		expect(text).toContain("Beef stew");
		expect(text).toContain("Made last week");
		expect(text).toContain("Newly added");
		// A week-long entry is not in the week ahead.
		expect(text).not.toContain("Batch chilli");
		core.stop();
	});

	it("browses organisers, the most used first until Show all, and favourites", async () => {
		const { frame, tab, searches, core } = await openHome();
		await tab("Browse");
		expect(frame().text()).toContain("Family book");
		expect(frame().text()).toContain("Dinner (3)");
		// Of 14 used tags (one has no recipes), the 12 most used show first.
		expect(frame().text()).not.toContain("Tag 00");
		expect(frame().text()).not.toContain("Tag 01");
		expect(frame().text()).not.toContain("Tag 02");
		await buttonByText(frame() as never, "Show all 14").trigger("click");
		await settle();
		expect(frame().text()).toContain("Tag 01 (1)");
		expect(frame().text()).not.toContain("Tag 00");
		await buttonByText(frame() as never, "Show fewer").trigger("click");
		await settle();
		expect(frame().text()).not.toContain("Tag 01");

		await buttonByText(frame() as never, "Tag 14 (14)").trigger("click");
		await settle();
		expect(searches.at(-1)).toEqual({ tag: "t14", limit: 24 });
		expect(frame().get("h3").text()).toBe("Tag 14");
		expect(frame().text()).toContain("First page");
		await buttonByText(frame() as never, "Show more").trigger("click");
		await settle();
		expect(searches.at(-1)).toEqual({ tag: "t14", limit: 24, cursor: "page2" });
		expect(frame().text()).toContain("First page");
		expect(frame().text()).toContain("Second page");

		await buttonByText(frame() as never, "Back").trigger("click");
		await settle();
		await buttonByText(frame() as never, "Favourites").trigger("click");
		await settle();
		expect(searches.at(-1)).toEqual({ favourites: true, limit: 24 });
		core.stop();
	});

	it("shows the plan by day, with week-long entries first and text entries", async () => {
		const { frame, tab, core } = await openHome();
		await tab("Plan");
		const text = frame().text();
		expect(text).toContain("All week");
		expect(text).toContain("Fruit bowl");
		expect(text).toContain("Batch chilli");
		expect(text).toContain("Takeaway");
		expect(text).toContain("Friday treat");
		await tab("Home");
		expect(frame().text()).toContain("Beef stew");
		core.stop();
	});

	it("searches by text, or for quick recipes", async () => {
		const { frame, tab, searches, core } = await openHome();
		await tab("Search");
		await frame().get('input[type="search"]').setValue("  stew ");
		await frame().get("form").trigger("submit");
		await settle();
		expect(searches.at(-1)).toEqual({ text: "stew", limit: 24 });
		await buttonByText(frame() as never, "Back").trigger("click");
		await settle();
		await frame().get('input[type="search"]').setValue("");
		await frame().get('[role="switch"]').trigger("click");
		await buttonByText(frame() as never, "Search").trigger("click");
		await settle();
		expect(searches.at(-1)).toEqual({ maxTotalMinutes: 30, limit: 24 });
		core.stop();
	});

	it("goes back from a recipe to the list it was chosen from, and from there to its tabs", async () => {
		const { frame, tab, searches, core } = await openHome();
		await tab("Search");
		await frame().get('input[type="search"]').setValue("stew");
		await frame().get("form").trigger("submit");
		await settle();
		await frame().get(".card").trigger("click");
		await settle();
		expect(frame().find(".recipe").exists()).toBe(true);
		await buttonByText(frame() as never, "Back").trigger("click");
		await settle();
		expect(searches).toHaveLength(2);
		expect(frame().get("h3").text()).toBe("stew");
		expect(frame().text()).toContain("First page");
		await buttonByText(frame() as never, "Back").trigger("click");
		await settle();
		expect(frame().text()).toContain("Made last week");
		core.stop();
	});

	it("shows what someone asked for by voice, and tells the core what there is to choose from", async () => {
		const { frame, searches, core } = await openHome();
		const say = async (args: object) => {
			const opened = await core.widgets.openWithArgs(
				{ type: "recipes", ...args },
				{ channel: "voice", source: "voice:test" },
			);
			await settle();
			return opened;
		};
		const listed = () => Object.values(core.state.get("widgets.results"))[0];
		const { opened, widgetId } = await say({ recipe: "pie" });
		expect(
			frame()
				.findAll(".card")
				.map((c) => c.text()),
		).toEqual(["Apple pie", "Beef pie"]);
		// What the assistant asks about is what shows, in the same order.
		expect(listed()).toEqual([
			{ id: "dev/A", name: "Apple pie" },
			{ id: "dev/B", name: "Beef pie" },
		]);
		expect(opened!.choices).toEqual(listed());
		expect(searches.at(-1)).toEqual({ name: "pie", limit: 50 });
		expect(frame().text()).not.toContain("Show more");

		await say({ search: "leeks" });
		expect(frame().get("h3").text()).toBe("leeks");
		expect(listed()).toEqual([{ id: "dev/a", name: "First page" }]);
		await buttonByText(frame() as never, "Show more").trigger("click");
		await settle();
		// The second page has the first one's again.
		expect(listed()!.map((r) => r.id)).toEqual(["dev/a", "dev/b"]);

		await say({ recipe: "dev/b" });
		expect(listed()).toBeUndefined();
		await buttonByText(frame() as never, "Back").trigger("click");
		await settle();
		expect(listed()).toHaveLength(1);
		await core.invoke("widget.close", { widgetId }, ui);
		await settle();
		expect(core.state.get("widgets.results")).toEqual({});
		core.stop();
	});

	it("says that it is searching while it is, and not that there is nothing when it failed", async () => {
		let answer = () => {};
		const until = new Promise<void>((done) => (answer = done));
		const options: Options = { until };
		const { frame, core } = await openHome(options);
		await core.widgets.openWithArgs(
			{ type: "recipes", search: "stew" },
			{ channel: "ui", source: "ui" },
		);
		// It opened before there was an answer.
		await vi.waitFor(() => expect(frame().text()).toContain("Searching…"), {
			timeout: 4000,
		});
		answer();
		await settle();
		expect(frame().text()).toContain("First page");
		expect(frame().text()).not.toContain("Searching…");

		options.failing = true;
		await core.invoke(
			"widget.snapshot",
			{
				widgetId: core.widgets.openApps()[0]!.id,
				snapshot: { results: { filter: { text: "pie" }, name: "pie" } },
			},
			ui,
		);
		await settle();
		expect(frame().text()).toContain("unavailable");
		expect(frame().text()).not.toContain("No recipes found");
		core.stop();
	});

	it("says recipes are unavailable when the source fails", async () => {
		const { frame, tab, core } = await openHome({ failing: true });
		expect(frame().text()).toContain("unavailable");
		await tab("Plan");
		expect(frame().text()).toContain("Nothing planned");
		core.stop();
	});
});
