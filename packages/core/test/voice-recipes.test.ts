import type { VoiceNamed } from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	LEFT_RECIPE_MS,
	leaveRecipe,
	showRecipe,
	SLOW_SEARCH_MS,
	type OpenResult,
	type RecipeSnapshot,
	type StoredConfiguredWidget,
} from "../src";
import { inProcessLauncher } from "../src/plugins/in-process";
import { cookbook, type Planned } from "./cookbook";
import { addPlugin, assistant, makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const GRANTS = ["widget.open", "results.open"];
const pies = [
	{ id: "cookbook/pie", name: "Chicken and leek pie" },
	{ id: "cookbook/apple", name: "Apple pie" },
];

const LITTLE: StoredConfiguredWidget = {
	id: "little",
	type: "recipes",
	name: "Kids' recipes",
	sources: { recipes: { mode: "prefer", instances: ["kids"] } },
};

async function setup(
	today?: Planned,
	/** With another source of recipes, `kids`, for the app `little`. */
	kids?: ReturnType<typeof cookbook>,
) {
	const speaker = assistant();
	const book = cookbook(today);
	const core = makeCore({
		pluginLauncher: inProcessLauncher({
			cookbook: book.definition,
			kids: () => ({ ...kids!.definition(), pluginId: "kids" }),
			assistant: speaker.definition,
		}),
	});
	addPlugin(core, "cookbook");
	addPlugin(core, "assistant", GRANTS);
	if (kids) {
		addPlugin(core, "kids");
		core.settings.update({ widgets: [LITTLE] });
	}
	await vi.advanceTimersByTimeAsync(200);
	/** Ask for the Recipes app by voice: why not, or what it opened on. */
	const open = async (args: object) => {
		const r = await speaker.ask("widget.open", {
			configured: "recipes",
			...args,
		});
		if (r.status === "failed") return r.facts ? [r.code, r.facts] : r.code;
		if (r.status !== "ok") return r.status;
		const { app, ...on } = (r.value as OpenResult).opened!;
		expect(app).toBe("recipes");
		return on;
	};
	const app = () => core.widgets.openApps()[0]!;
	const at = () => app()?.snapshot as RecipeSnapshot | undefined;
	/** What the panel does when it shows a step. */
	const show = (snapshot: RecipeSnapshot) =>
		core.invoke("widget.snapshot", { widgetId: app().id, snapshot }, ui);
	const list = (results: VoiceNamed[]) =>
		core.invoke("widget.results", { widgetId: app().id, results }, ui);
	return { core, speaker, book, open, app, at, show, list };
}

describe("opening a recipe by voice", () => {
	it("opens the one that is meant, however it is said", async () => {
		const { core, book, open, at } = await setup();
		expect(await open({ recipe: "the lentil soups" })).toEqual({
			name: "Lentil soup",
		});
		expect(at()).toEqual({ recipe: "cookbook/soup", view: "overview" });
		expect(book.searches()).toEqual([{ name: "lentil soups", limit: 50 }]);
		// Its own words before others that have them too.
		expect(await open({ recipe: "Apple Pie" })).toEqual({ name: "Apple pie" });
		core.stop();
	});

	it("shows several to choose from, and goes on to the one chosen", async () => {
		const { core, speaker, open, at, list } = await setup();
		expect(await open({ recipe: "a pie" })).toEqual({
			name: "pie",
			choices: pies,
		});
		const results = { filter: { name: "pie" }, name: "pie" };
		expect(at()).toEqual({ results });
		await list(pies);
		await vi.advanceTimersByTimeAsync(200);
		expect(speaker.now()!.results).toEqual(pies);
		expect(await open({ recipe: pies[1]!.id })).toEqual({ name: "Apple pie" });
		// Back leads to them.
		expect(at()).toEqual({
			recipe: "cookbook/apple",
			view: "overview",
			results,
		});
		core.stop();
	});

	it("opens nothing for a name that nothing has, or while there is no answer", async () => {
		const { core, book, open } = await setup();
		expect(await open({ recipe: "sushi" })).toBe("no-recipe");
		expect(await open({ recipe: "cookbook/gone" })).toBe("no-recipe");
		book.broken = true;
		const unavailable = ["unavailable", { app: "recipes" }];
		expect(await open({ recipe: "pie" })).toEqual(unavailable);
		expect(await open({ recipe: "cookbook/pie" })).toEqual(unavailable);
		expect(await open({ search: "pie" })).toEqual(unavailable);
		expect(core.widgets.openApps()).toEqual([]);
		core.stop();
	});

	it("comes back to a recipe that someone was in the middle of", async () => {
		const { core, open, app, at, show } = await setup();
		await open({ recipe: "chicken pie" });
		const { id } = app();
		const cooking = {
			recipe: "cookbook/pie",
			view: "cooking" as const,
			scale: 2,
			stepId: "s2",
			stepIndex: 1,
			ticked: ["leeks"],
		};
		await show(cooking);
		// The same again: nothing moves.
		await open({ recipe: "chicken pie" });
		expect(at()).toEqual(cooking);
		await open({ recipe: "lentil soup" });
		expect(app().id).toBe(id);
		expect(at()).toMatchObject({
			recipe: "cookbook/soup",
			left: [{ ...cooking, leftAt: Date.now() }],
		});
		await vi.advanceTimersByTimeAsync(1000);
		await open({ recipe: "chicken pie" });
		expect(at()).toEqual(cooking);
		core.stop();
	});

	it("is on its app's own recipes", async () => {
		const kids = cookbook();
		const { core, speaker, book, at } = await setup({}, kids);
		const ask = (args: object) =>
			speaker.ask("widget.open", { configured: "little", ...args });
		expect(await ask({ recipe: "soup" })).toMatchObject({ status: "ok" });
		expect(at()).toMatchObject({ recipe: "kids/soup" });
		expect(await ask({ search: "pie" })).toMatchObject({ status: "ok" });
		expect(kids.searches()).toHaveLength(2);
		expect(book.searches()).toEqual([]);
		// Not one of its own.
		expect(await ask({ recipe: "cookbook/pie" })).toMatchObject({
			code: "unavailable",
		});
		core.stop();
	});
});

describe("opening a meal by voice", () => {
	it("opens its recipe at the planned scale, and says why it cannot", async () => {
		const { core, open, at } = await setup({
			dinner: [["pie", 2]],
			lunch: "Leftovers",
		});
		expect(await open({ meal: "today:dinner" })).toEqual({
			name: "Chicken and leek pie",
		});
		expect(at()).toEqual({
			recipe: "cookbook/pie",
			view: "overview",
			scale: 2,
		});
		expect(await open({ meal: "today:lunch" })).toEqual([
			"meal-without-recipe",
			{ title: "Leftovers" },
		]);
		expect(await open({ meal: "today:breakfast" })).toBe("no-meal");
		expect(await open({ meal: "today:brunch" })).toBe("invalid-args");
		core.stop();
	});

	it("shows today's meals when it has several, and goes on to the one chosen", async () => {
		const { core, open, at } = await setup({
			dinner: [
				["pie", 1],
				["soup", 3],
				["soup", 3],
			],
		});
		await open({ search: "pie" });
		expect(await open({ meal: "today:dinner" })).toEqual({
			name: "dinner",
			choices: [pies[0], { id: "cookbook/soup", name: "Lentil soup" }],
		});
		expect(at()).toEqual({});
		const chosen = { meal: "today:dinner", recipe: "cookbook/soup" };
		expect(await open(chosen)).toEqual({ name: "Lentil soup" });
		expect(at()).toEqual({
			recipe: "cookbook/soup",
			view: "overview",
			scale: 3,
		});
		// Taken off the plan in the meantime.
		expect(await open({ ...chosen, recipe: "cookbook/toast" })).toBe("no-meal");
		// An automation is not there to choose: it gets the first.
		await core.invoke(
			"widget.open",
			{ type: "recipes", meal: "today:dinner" },
			mqtt,
		);
		expect(at()).toMatchObject({ recipe: "cookbook/pie" });
		core.stop();
	});
});

describe("searching for recipes by voice", () => {
	it("shows what is found, and opens nothing when nothing is", async () => {
		const { core, book, open, at } = await setup();
		expect(await open({ search: "sushi" })).toEqual([
			"nothing-found",
			{ app: "recipes" },
		]);
		expect(core.widgets.openApps()).toEqual([]);
		expect(await open({ search: "some leeks " })).toEqual({ name: "leeks" });
		expect(at()).toEqual({
			results: { filter: { text: "leeks" }, name: "leeks" },
		});
		expect(book.searches().at(-1)).toEqual({ text: "leeks", limit: 1 });
		expect(await open({ search: "leeks", recipe: "pie" })).toBe("invalid-args");
		expect(await open({ search: "leeks", meal: "today:dinner" })).toBe(
			"invalid-args",
		);
		expect(await open({ list: "cookbook/shop" })).toBe("unsupported-args");
		core.stop();
	});

	it("opens before the answer is there, when that takes long", async () => {
		const { core, book, open, at } = await setup();
		const slowly = async (words: string, ms: number) => {
			book.slowMs = ms;
			const opened = open({ search: words });
			await vi.advanceTimersByTimeAsync(SLOW_SEARCH_MS);
			const result = await opened;
			// What comes of it later is for the app to show.
			await vi.advanceTimersByTimeAsync(ms);
			return result;
		};
		expect(await slowly("leeks", SLOW_SEARCH_MS - 100)).toEqual({
			name: "leeks",
		});
		expect(await slowly("sushi", SLOW_SEARCH_MS + 100)).toEqual({
			name: "sushi",
			search: "running",
		});
		expect(at()).toEqual({
			results: { filter: { text: "sushi" }, name: "sushi" },
		});
		book.broken = true;
		expect(await slowly("pie", SLOW_SEARCH_MS + 100)).toEqual({
			name: "pie",
			search: "running",
		});
		core.stop();
	});
});

describe("what is on the screen to choose from", () => {
	it("is what the app last used lists, until it lists nothing or goes", async () => {
		const { core, speaker, open, app, list } = await setup();
		const shown = async () => {
			await vi.advanceTimersByTimeAsync(200);
			return speaker.now()!.results;
		};
		expect(await shown()).toEqual([]);
		await open({ search: "pie" });
		await list(pies);
		expect(await shown()).toEqual(pies);
		await list([]);
		expect(await shown()).toEqual([]);
		await list(pies);
		await core.invoke("widget.close", { widgetId: app().id }, ui);
		expect(await shown()).toEqual([]);
		expect(core.state.get("widgets.results")).toEqual({});
		core.stop();
	});

	it("opens in its own app, and only while it is listed", async () => {
		const { core, speaker, open, app, at, list } = await setup();
		await open({ search: "pie" });
		await list(pies);
		const { id } = app();
		const item = pies[1]!.id;
		expect(await speaker.ask("results.open", { item })).toMatchObject({
			status: "ok",
			value: { widgetId: id, opened: { name: "Apple pie" } },
		});
		expect(at()).toMatchObject({
			recipe: item,
			results: { filter: { text: "pie" } },
		});
		expect(await speaker.say("results.open", { item: "cookbook/soup" })).toBe(
			"not-listed",
		);
		await list([]);
		expect(await speaker.say("results.open", { item })).toBe("not-listed");
		core.stop();
	});

	it("comes from open apps, by the panel only", async () => {
		const { core, open, app } = await setup();
		await open({ search: "pie" });
		const args = { widgetId: app().id, results: pies };
		expect(await core.invoke("widget.results", args, mqtt)).toMatchObject({
			reason: "not-exposed",
		});
		expect(
			await core.invoke("widget.results", { ...args, widgetId: "x" }, ui),
		).toMatchObject({ code: "unknown-widget" });
		core.stop();
	});
});

describe("recipes left in the middle", () => {
	const now = 1_000_000_000_000;
	const cooking = (recipe: string) => ({
		recipe,
		view: "cooking" as const,
		stepId: "s1",
		stepIndex: 0,
	});

	it("are kept for a while, a few of them, and only when something was begun", () => {
		expect(leaveRecipe({}, now)).toEqual({});
		expect(leaveRecipe({ recipe: "a", view: "overview" }, now)).toEqual({});
		expect(
			leaveRecipe({ recipe: "a", view: "overview", scale: 2 }, now).left,
		).toEqual([{ recipe: "a", view: "overview", scale: 2, leftAt: now }]);
		let at: RecipeSnapshot = {};
		for (const [n, id] of ["a", "b", "c", "d"].entries()) {
			at = showRecipe(at, id, now + n);
			at = { ...at, ...cooking(id) };
		}
		at = leaveRecipe(at, now + 4);
		expect(at.left!.map((r) => r.recipe)).toEqual(["d", "c", "b"]);
		expect(leaveRecipe(at, now + 3 + LEFT_RECIPE_MS)).toEqual({
			left: [expect.objectContaining({ recipe: "d" })],
		});
		expect(leaveRecipe(at, now + 4 + LEFT_RECIPE_MS)).toEqual({});
	});

	it("start again once they were left for too long, at the scale asked for", () => {
		const left = leaveRecipe({ ...cooking("a"), scale: 2 }, now);
		expect(showRecipe(left, "a", now + 1, 3)).toEqual({
			...cooking("a"),
			scale: 2,
		});
		expect(showRecipe(left, "a", now + LEFT_RECIPE_MS, 3)).toEqual({
			recipe: "a",
			view: "overview",
			scale: 3,
		});
		expect(showRecipe({}, "a", now, 1)).toEqual({
			recipe: "a",
			view: "overview",
		});
	});

	it("never outgrow what an app may keep", () => {
		const ticked = Array.from({ length: 300 }, (_, n) => `ingredient-${n}`);
		let at: RecipeSnapshot = {};
		for (const id of ["a", "b", "c"])
			at = { ...showRecipe(at, id, now), ...cooking(id), ticked };
		at = leaveRecipe(at, now);
		expect(at.left).toHaveLength(1);
		expect(at.left![0]!.recipe).toBe("c");
	});
});
