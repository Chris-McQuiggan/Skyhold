import {
	createCore,
	inProcessLauncher,
	type Core,
	type TimerSuggestion,
} from "@skyhold/core";
import type { ListsState, Recipe, RecipesState } from "@skyhold/sdk";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createMealiePlugin } from "../src/plugin";
import { BASE, fakeMealie, TOKEN, type FakeMealie } from "./fake-mealie";

const ui = { channel: "ui", source: "ui" } as const;
const mqtt = { channel: "mqtt", source: "mqtt:test" } as const;

let cleanup: Array<() => void> = [];
afterEach(() => {
	cleanup.forEach((f) => f());
	cleanup = [];
});

async function settle(ms = 20) {
	await new Promise((r) => setTimeout(r, ms));
}

async function start(
	options: { token?: string; fake?: FakeMealie; dataDir?: string } = {},
): Promise<{ core: Core; fake: FakeMealie }> {
	const fake = options.fake ?? fakeMealie();
	const core = createCore({
		logSink: () => {},
		pluginLauncher: inProcessLauncher(
			{
				mealie: () =>
					createMealiePlugin({
						fetch: fake.fetch,
						today: () => "2026-11-23",
						setInterval: () => 0,
						clearInterval: () => {},
						cache: !!options.dataDir,
					}),
			},
			{ media: true },
		),
	});
	core.start();
	core.plugins.add({
		instanceId: "mealie",
		pluginId: "mealie",
		entry: "in-process",
		settings: { url: BASE },
		credentials: { token: options.token ?? TOKEN },
		grants: [],
		dataDir: options.dataDir ?? "",
	});
	cleanup.push(() => core.stop());
	await settle();
	return { core, fake };
}

const recipes = (core: Core) =>
	(core.state.get("plugins.capabilities.recipes") as { data: RecipesState })
		.data;
const lists = (core: Core) =>
	(core.state.get("plugins.capabilities.lists") as { data: ListsState }).data;

describe("Mealie plugin: connection", () => {
	it("publishes organisers, today's plan and shopping lists", async () => {
		const { core } = await start();
		expect(core.state.get("plugins.instances.mealie.status")).toBe("ok");
		const r = recipes(core);
		expect(r.organisers.categories).toEqual([
			{ id: "mealie/c1", name: "Dinner", count: 1 },
		]);
		expect(r.organisers.cookbooks[0]!.name).toBe("Weeknights");
		// Whole-week entries first, then the day's.
		expect(r.today.map((e) => e.meal)).toEqual(["snack", "dinner", "lunch"]);
		expect(r.today[1]).toMatchObject({
			id: "mealie/11",
			scale: 1.5,
			recipe: {
				id: "mealie/6f2b1d6e-0000-4000-8000-000000000001",
				name: "Chicken and leek pie",
				totalSeconds: 4800,
				image: { small: expect.stringMatching(/^\/_media\/mealie\/.+:small$/) },
			},
		});
		expect(r.today[2]).toMatchObject({ title: "Leftovers" });
		const list = lists(core).lists[0]!;
		expect(list).toMatchObject({
			id: "mealie/list-1",
			name: "Weekly shop",
			kind: "shopping",
		});
		expect(list.groups).toEqual([
			{ id: "mealie/lab-dairy", name: "Dairy", order: 1 },
			{ id: "mealie/lab-veg", name: "Vegetables", order: 0 },
		]);
		expect(list.items[0]).toMatchObject({
			text: "2 leeks",
			group: "mealie/lab-veg",
			sources: ["Chicken and leek pie"],
		});
	});

	it("reports down for a rejected token and does not poll", async () => {
		const { core, fake } = await start({ token: "wrong" });
		expect(core.state.get("plugins.instances.mealie")).toMatchObject({
			status: "down",
			reason: "Mealie rejected the API token",
		});
		expect(fake.requests).toEqual(["GET /api/app/about"]);
	});

	it("reports down below Mealie 3.31.0, and tells the administrator of a development build", async () => {
		const old = fakeMealie();
		old.version = "v3.30.2";
		const a = await start({ fake: old });
		expect(a.core.state.get("plugins.instances.mealie")).toMatchObject({
			status: "down",
			reason: expect.stringContaining("3.31.0"),
		});
		const nightly = fakeMealie();
		nightly.version = "nightly";
		const b = await start({ fake: nightly });
		expect(b.core.state.get("plugins.instances.mealie")).toMatchObject({
			status: "ok",
			reason: "Mealie is a development build; some things may not work",
			visibility: "admin",
		});
		expect(recipes(b.core).today).toHaveLength(3);
		// What is stale cannot be changed on the panel.
		for (const capability of ["recipes", "lists"])
			expect(
				b.core.state.get(`plugins.capabilities.${capability}`),
			).toMatchObject({ stale: false });
	});

	it("never sends the token anywhere but the Authorization header", async () => {
		const { fake } = await start();
		expect(fake.requests.join("\n")).not.toContain(TOKEN);
	});
});

describe("Mealie plugin: recipes", () => {
	it("searches and opens a recipe with scaled-ready ingredients and steps", async () => {
		const { core } = await start();
		const found = await core.queries.query("recipes", "recipes.search", {
			text: "lentil",
		});
		expect(found).toMatchObject({
			ok: true,
			result: {
				items: [{ name: "Lentil soup", totalText: "about an hour" }],
			},
		});
		const id = (found as { result: { items: Array<{ id: string }> } }).result
			.items[0]!.id;
		expect(id).toMatch(/^mealie\//);

		const pieId = recipes(core).today[1]!.recipe!.id;
		const got = await core.queries.query("recipes", "recipes.get", {
			recipe: pieId,
		});
		expect(got.ok).toBe(true);
		const pie = (got as { result: Recipe }).result;
		expect(pie).toMatchObject({
			servings: 4,
			prepSeconds: 1200,
			cookSeconds: 3600,
			categories: ["Dinner"],
			source: "https://example.org/pie",
		});
		expect(pie.ingredients).toEqual([
			{
				ref: "ing-flour",
				display: "2 tbsp plain flour",
				quantity: 2,
				unit: "tbsp",
				food: "plain flour",
				section: "For the filling",
			},
			{
				ref: "ing-stock",
				display: "300 ml chicken stock, hot",
				quantity: 300,
				unit: "ml",
				food: "chicken stock",
				note: "hot",
				section: "For the filling",
			},
			{
				ref: "ing-salt",
				display: "Salt and pepper",
				section: "For the filling",
			},
		]);
		expect(pie.steps[1]).toEqual({
			id: "step-2",
			text: "Stir in the flour, then the stock.",
			ingredients: ["ing-flour", "ing-stock"],
			durationSeconds: 720,
		});
		expect(pie.steps[2]!.section).toBe("To finish");
		expect(pie.notes).toEqual([
			{ title: "Freezing", text: "Freezes well before baking." },
		]);
	});

	it("filters favourites with Mealie's query filter", async () => {
		const { core, fake } = await start();
		const found = await core.queries.query("recipes", "recipes.search", {
			favourites: true,
		});
		expect(
			(found as { result: { items: Array<{ name: string }> } }).result.items,
		).toEqual([expect.objectContaining({ name: "Lentil soup" })]);
		expect(fake.requests.some((r) => r.includes("queryFilter=id+IN"))).toBe(
			true,
		);
	});

	it("serves recipe images through the media path", async () => {
		const { core } = await start();
		const url = recipes(core).today[1]!.recipe!.image!.screen;
		const res = await core.media.fetch({ path: url, method: "GET" });
		expect(res.status).toBe(200);
		expect(res.headers?.["Content-Type"]).toBe("image/png");
	});

	it("reads the plan for a week", async () => {
		const { core } = await start();
		const plan = await core.queries.query("recipes", "recipes.plan", {
			start: "2026-11-23",
			end: "2026-11-29",
		});
		expect(
			(plan as { result: { entries: unknown[] } }).result.entries,
		).toHaveLength(3);
	});
});

describe("Mealie plugin: timer suggestions (D2)", () => {
	const offers = (core: Core) =>
		Object.values(
			core.state.get("timers.suggestions") as Record<string, TimerSuggestion>,
		);

	it("offers a step's duration, then every duration in the text", async () => {
		const { core } = await start();
		const pieId = recipes(core).today[1]!.recipe!.id;
		await core.queries.query("recipes", "recipes.get", { recipe: pieId });
		const show = (step: string) =>
			core.queries.query("recipes", "recipes.showing", { recipe: pieId, step });
		await show("step-2");
		await settle();
		expect(offers(core)).toEqual([
			expect.objectContaining({
				durationMs: 720_000,
				label: "Chicken and leek pie · 2",
				origin: { recipe: pieId, step: "step-2" },
			}),
		]);
		await show("step-1");
		await settle();
		expect(offers(core)[1]).toMatchObject({ durationMs: 480_000 });
		// "10–12 minutes, then rest for 5 minutes": both are offered.
		await show("step-3");
		await settle();
		expect(
			offers(core)
				.filter((o) => o.origin.step === "step-3")
				.map((o) => [o.durationMs, o.label]),
		).toEqual([
			[600_000, "Chicken and leek pie · 3 (1) · 10–12 min"],
			[300_000, "Chicken and leek pie · 3 (2)"],
		]);
		expect(core.timers.list()).toEqual([]);
	});
});

describe("Mealie plugin: shopping lists", () => {
	it("ticks an item by writing back its current fields", async () => {
		const { core, fake } = await start();
		const result = await core.invoke(
			"lists.check",
			{ list: "mealie/list-1", item: "mealie/it-2" },
			ui,
		);
		expect(result).toMatchObject({ status: "ok" });
		const put = fake.bodies.at(-1) as Record<string, unknown>;
		expect(put).toMatchObject({
			id: "it-2",
			checked: true,
			shoppingListId: "list-1",
			position: 1,
		});
		await settle();
		expect(
			lists(core).lists[0]!.items.find((i) => i.id === "mealie/it-2")!.checked,
		).toBe(true);
	});

	it("adds a note item at the end and removes items", async () => {
		const { core, fake } = await start();
		await core.invoke("lists.add", { list: "mealie/list-1", text: "Eggs" }, ui);
		expect(fake.bodies.at(-1)).toEqual({
			shoppingListId: "list-1",
			note: "Eggs",
			checked: false,
			position: 3,
		});
		await core.invoke(
			"lists.remove",
			{ list: "mealie/list-1", item: "mealie/it-1" },
			ui,
		);
		await settle();
		const texts = lists(core).lists[0]!.items.map((i) => i.text);
		expect(texts).toContain("Eggs");
		expect(texts).not.toContain("2 leeks");
	});

	it("adds a recipe's chosen ingredients with Mealie's recipe reference (D4)", async () => {
		const { core, fake } = await start();
		const pieId = recipes(core).today[1]!.recipe!.id;
		const result = await core.invoke(
			"plugin.mealie.add-recipe-to-list",
			{
				instanceId: "mealie",
				recipe: pieId,
				list: "mealie/list-1",
				scale: 2,
				ingredients: ["ing-stock"],
			},
			ui,
		);
		expect(result).toEqual({ status: "ok", value: { added: 1 } });
		const body = fake.bodies.at(-1) as Array<{
			recipeId: string;
			recipeIncrementQuantity: number;
			recipeIngredients: Array<{ referenceId: string }>;
		}>;
		expect(body[0]!.recipeId).toBe(fake.data.R1);
		expect(body[0]!.recipeIncrementQuantity).toBe(2);
		expect(body[0]!.recipeIngredients.map((i) => i.referenceId)).toEqual([
			"ing-stock",
		]);
		expect(
			await core.invoke(
				"plugin.mealie.add-recipe-to-list",
				{ instanceId: "mealie", recipe: "other/x", list: "mealie/list-1" },
				ui,
			),
		).toMatchObject({ status: "failed", code: "foreign-id" });
	});
});

describe("Mealie plugin: outages", () => {
	it("keeps an opened recipe readable from the cache while Mealie is down", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "sky-mealie-"));
		cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
		const { core, fake } = await start({ dataDir });
		const pieId = recipes(core).today[1]!.recipe!.id;
		await core.queries.query("recipes", "recipes.get", { recipe: pieId });
		fake.offline = true;
		const again = await core.queries.query("recipes", "recipes.get", {
			recipe: pieId,
		});
		expect(again).toMatchObject({
			ok: true,
			result: { name: "Chicken and leek pie", cachedAt: expect.any(String) },
		});
		await settle();
		expect(core.state.get("plugins.instances.mealie.status")).toBe("degraded");
		const search = await core.queries.query("recipes", "recipes.search", {
			text: "pie",
		});
		expect(search.ok).toBe(false);
	});
});

describe("Mealie plugin: widget.open meal (D6)", () => {
	it("opens tonight's dinner from MQTT", async () => {
		const { core } = await start();
		const result = await core.invoke(
			"widget.open",
			{ type: "recipes", meal: "today:dinner" },
			mqtt,
		);
		const { widgetId } = (result as { value: { widgetId: string } }).value;
		expect(
			core.state.get(`widgets.instances.${widgetId}.snapshot`),
		).toMatchObject({
			recipe: recipes(core).today[1]!.recipe!.id,
			scale: 1.5,
		});
	});
});

describe("the Mealie web widget (D1)", () => {
	it("is declared within the server's host, and opens on a recipe without its URL in the widget", async () => {
		const { core } = await start();
		await settle(50);
		const info = core.state.get("plugins.instances.mealie") as {
			webPages: boolean;
			webWidgets: Array<{ startUrl: string; scope: unknown }>;
		};
		expect(info.webPages).toBe(true);
		expect(info.webWidgets[0]).toMatchObject({
			startUrl: `${BASE}/`,
			scope: { kind: "domain", host: new URL(BASE).hostname },
		});
		const found = await core.queries.query("recipes", "recipes.search", {
			text: "leek",
			limit: 1,
		});
		if (!found.ok) throw new Error("no recipe");
		const recipe = (found.result as { items: Array<{ id: string }> }).items[0]!;
		const widget = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ type: "recipes", target: { zone: "adult" } },
			ui,
		);
		if (widget.status !== "ok") throw new Error("not opened");
		const loads: string[] = [];
		core.state.subscribe("widgets.web", (v) => {
			for (const w of Object.values(
				(v ?? {}) as Record<string, { url: string }>,
			))
				loads.push(w.url);
		});
		const open = () =>
			core.invoke<{ widgetId: string }>(
				"web.open-item",
				{ id: recipe.id, from: widget.value.widgetId },
				ui,
			);
		const r = await open();
		expect(r.status).toBe("ok");
		// Never the start page first.
		expect(new Set(loads)).toEqual(
			new Set([`${BASE}/g/home/r/chicken-and-leek-pie`]),
		);
		// Beside the recipe, which stays open.
		expect(
			core.state.get(`widgets.instances.${widget.value.widgetId}.status`),
		).toBe("open");
		// Asked again, the open page is loaded afresh.
		const gen = () =>
			Object.values(core.state.get("widgets.web"))[0]!.generation;
		const before = gen();
		expect((await open()).status).toBe("ok");
		expect(gen()).toBeGreaterThan(before);
		expect(
			(
				await core.invoke(
					"web.open-item",
					{ id: recipe.id, from: widget.value.widgetId },
					mqtt,
				)
			).status,
		).toBe("rejected");
		expect(
			await core.invoke(
				"web.open-item",
				{ id: "mealie/nope", from: widget.value.widgetId },
				ui,
			),
		).toMatchObject({ status: "failed", code: "no-page" });
		expect(
			JSON.stringify(
				core.state.get(`widgets.instances.${widget.value.widgetId}`),
			),
		).not.toContain("/g/home");
	});
});
