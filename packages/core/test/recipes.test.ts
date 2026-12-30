import type {
	PluginDefinition,
	RecipeFilter,
	RecipeSummary,
	RecipesState,
} from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inProcessLauncher } from "../src/plugins/in-process";
import type { PluginInstanceConfig } from "../src/plugins/host";
import type { TimerSuggestion } from "../src/services/timer-suggestions";
import { makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const summary = (id: string, name: string): RecipeSummary => ({ id, name });

const state: RecipesState = {
	version: 1,
	features: {
		stepDurations: true,
		favourites: true,
		cookbooks: true,
		tools: true,
	},
	organisers: { categories: [], tags: [], tools: [], cookbooks: [] },
	today: [
		{
			id: "p1",
			date: "2026-11-21",
			meal: "dinner",
			recipe: summary("pie", "Chicken and leek pie"),
			scale: 2,
		},
		{ id: "p2", date: "2026-11-21", meal: "lunch", title: "Leftovers" },
	],
	updatedAt: "2026-11-21T07:00:00Z",
};

const RECIPES = [
	summary("pie", "Chicken and leek pie"),
	summary("pie2", "Apple pie"),
	summary("soup", "Lentil soup"),
];

function plugin(added: unknown[]): PluginDefinition {
	return {
		pluginId: "mealie",
		version: "1.0.0",
		provides: ["recipes"],
		queries: {
			"recipes.search": (params) => {
				const { name = "" } = params as RecipeFilter;
				return {
					items: RECIPES.filter((r) =>
						r.name.toLowerCase().includes(name.toLowerCase()),
					),
				};
			},
			"recipes.get": (params) => {
				const r = RECIPES.find(
					(x) => x.id === (params as { recipe: string }).recipe,
				);
				if (!r) throw new Error("not found");
				return {
					...r,
					categories: [],
					tags: [],
					tools: [],
					ingredients: [],
					steps: [
						{ id: "s1", text: "Bake", ingredients: [], durationSeconds: 600 },
					],
					notes: [],
				};
			},
			"recipes.showing": (params, ctx) => {
				const { recipe, step } = params as { recipe: string; step: string };
				ctx.suggestTimer({
					durationMs: 600_000,
					label: "Pie · step 1",
					origin: { recipe, step },
				});
				return {};
			},
		},
		commands: {
			"plugin.mealie.add-recipe-to-list": (args) => {
				added.push(args);
				return { added: 3 };
			},
		},
		commandDecls: [
			{
				commandId: "plugin.mealie.add-recipe-to-list",
				args: {
					type: "object",
					required: ["recipe", "list"],
					properties: {
						recipe: { type: "string" },
						list: { type: "string" },
					},
				},
			},
			{ commandId: "timer.start", args: { type: "object" } },
		],
		start(ctx) {
			ctx.publish("recipes", state);
		},
	};
}

const config = (instanceId = "mealie"): PluginInstanceConfig => ({
	instanceId,
	pluginId: "mealie",
	entry: "in-process",
	settings: {},
	credentials: {},
	grants: [],
	dataDir: "/tmp/m",
});

async function setup() {
	const added: unknown[] = [];
	const core = makeCore({
		pluginLauncher: inProcessLauncher({ mealie: () => plugin(added) }),
	});
	core.plugins.add(config());
	await vi.advanceTimersByTimeAsync(0);
	return { core, added };
}

const suggestions = (core: ReturnType<typeof makeCore>) =>
	Object.values(
		core.state.get("timers.suggestions") as Record<string, TimerSuggestion>,
	);

describe("recipes capability", () => {
	it("prefixes ids in state", async () => {
		const { core } = await setup();
		const data = (
			core.state.get("plugins.capabilities.recipes") as { data: RecipesState }
		).data;
		expect(data.today[0]).toMatchObject({
			id: "mealie/p1",
			recipe: { id: "mealie/pie" },
		});
		core.stop();
	});
});

describe("timer suggestions (design 4.5)", () => {
	it("offers a timer that starts only when accepted, once per step", async () => {
		const { core } = await setup();
		const showing = () =>
			core.queries.query("recipes", "recipes.showing", {
				recipe: "mealie/pie",
				step: "s1",
			});
		expect(await showing()).toMatchObject({ ok: true });
		await vi.advanceTimersByTimeAsync(0);
		const [offer] = suggestions(core);
		expect(offer).toMatchObject({
			provider: "mealie",
			durationMs: 600_000,
			label: "Pie · step 1",
			origin: { recipe: "mealie/pie", step: "s1" },
			status: "offered",
		});
		expect(core.timers.list()).toEqual([]);

		const result = await core.invoke(
			"timer.suggestion.accept",
			{ suggestionId: offer!.id, widgetId: "w1" },
			ui,
		);
		expect(result).toMatchObject({ status: "ok" });
		const [timer] = core.timers.list();
		expect(timer).toMatchObject({
			label: "Pie · step 1",
			durationMs: 600_000,
			origin: { widgetId: "w1", step: "s1" },
		});
		// Offered again for the same step: still accepted, not a new offer.
		await showing();
		await vi.advanceTimersByTimeAsync(0);
		expect(suggestions(core)).toHaveLength(1);
		expect(suggestions(core)[0]!.status).toBe("accepted");
		expect(
			await core.invoke(
				"timer.suggestion.accept",
				{ suggestionId: offer!.id },
				ui,
			),
		).toMatchObject({ status: "failed", code: "not-offered" });
		core.stop();
	});

	it("keeps one offer for each duration of a step", async () => {
		const { core } = await setup();
		const offer = (durationMs: number, label: string) =>
			core.suggestions.suggest("mealie", {
				durationMs,
				label,
				origin: { recipe: "pie", step: "s3" },
			});
		offer(600_000, "Pie · 3 (1)");
		offer(300_000, "Pie · 3 (2)");
		offer(600_000, "Pie · 3 (1) again");
		expect(suggestions(core).map((s) => [s.durationMs, s.label])).toEqual([
			[600_000, "Pie · 3 (1) again"],
			[300_000, "Pie · 3 (2)"],
		]);
		core.stop();
	});

	it("is dismissed, and never accepted over MQTT", async () => {
		const { core } = await setup();
		core.suggestions.suggest("mealie", {
			durationMs: 60_000,
			label: "x",
			origin: { recipe: "pie", step: "s2" },
		});
		const [offer] = suggestions(core);
		expect(
			await core.invoke(
				"timer.suggestion.accept",
				{ suggestionId: offer!.id },
				mqtt,
			),
		).toMatchObject({ status: "rejected", reason: "not-exposed" });
		await core.invoke(
			"timer.suggestion.dismiss",
			{ suggestionId: offer!.id },
			ui,
		);
		expect(suggestions(core)[0]!.status).toBe("dismissed");
		core.stop();
	});

	it("drops invalid offers", async () => {
		const { core } = await setup();
		core.suggestions.suggest("mealie", {
			durationMs: 10,
			label: "x",
			origin: {},
		});
		core.suggestions.suggest("mealie", { durationMs: 60_000, origin: {} });
		expect(suggestions(core)).toEqual([]);
		core.stop();
	});
});

describe("widget.open recipe arguments (Mealie D6)", () => {
	it("opens today's dinner from MQTT at the planned scale", async () => {
		const { core } = await setup();
		const result = await core.invoke(
			"widget.open",
			{ type: "recipes", meal: "today:dinner" },
			mqtt,
		);
		expect(result).toMatchObject({ status: "ok" });
		const { widgetId } = (result as { value: { widgetId: string } }).value;
		expect(core.state.get(`widgets.instances.${widgetId}`)).toMatchObject({
			snapshot: { recipe: "mealie/pie", view: "overview", scale: 2 },
		});
		expect(
			await core.invoke(
				"widget.open",
				{ type: "recipes", meal: "today:lunch" },
				mqtt,
			),
		).toMatchObject({
			status: "failed",
			code: "meal-without-recipe",
			facts: { title: "Leftovers" },
		});
		expect(
			await core.invoke(
				"widget.open",
				{ type: "recipes", meal: "today:breakfast" },
				mqtt,
			),
		).toMatchObject({ status: "failed", code: "no-meal" });
		expect(
			await core.invoke(
				"widget.open",
				{ type: "recipes", meal: "tomorrow" },
				mqtt,
			),
		).toMatchObject({ status: "failed", code: "invalid-args" });
		core.stop();
	});

	it("opens a recipe by name, and lists candidates when the name matches several", async () => {
		const { core } = await setup();
		const result = await core.invoke(
			"widget.open",
			{ type: "recipes", recipe: "lentil soup" },
			mqtt,
		);
		const { widgetId } = (result as { value: { widgetId: string } }).value;
		expect(core.state.get(`widgets.instances.${widgetId}.snapshot`)).toEqual({
			recipe: "mealie/soup",
			view: "overview",
		});
		const several = await core.invoke(
			"widget.open",
			{ type: "recipes", recipe: "pie" },
			mqtt,
		);
		expect(several).toMatchObject({ status: "failed", code: "ambiguous" });
		expect((several as { message: string }).message).toContain("Apple pie");
		expect(
			await core.invoke(
				"widget.open",
				{ type: "recipes", recipe: "cake" },
				mqtt,
			),
		).toMatchObject({ status: "failed", code: "no-recipe" });
		expect(
			await core.invoke("widget.open", { type: "agenda", recipe: "pie" }, ui),
		).toMatchObject({ status: "failed", code: "unsupported-args" });
		core.stop();
	});

	it("takes neither a search nor a list from MQTT", async () => {
		const { core } = await setup();
		for (const args of [{ search: "pie" }, { list: "mealie/shop" }])
			expect(
				await core.invoke("widget.open", { type: "recipes", ...args }, mqtt),
			).toMatchObject({ status: "failed", code: "invalid-args" });
		expect(core.widgets.openApps()).toEqual([]);
		core.stop();
	});
});

describe("plugin commands (ADR-011)", () => {
	it("registers declared commands UI-only with an instanceId, and refuses foreign ids", async () => {
		const { core, added } = await setup();
		const table = core.commands.exposureTable();
		expect(table["plugin.mealie.add-recipe-to-list"]).toEqual(["ui"]);
		expect(table["timer.start"]).toEqual(["ui", "mqtt"]);
		expect(
			await core.invoke(
				"plugin.mealie.add-recipe-to-list",
				{ instanceId: "mealie", recipe: "pie", list: "l1" },
				ui,
			),
		).toEqual({ status: "ok", value: { added: 3 } });
		expect(added).toEqual([{ recipe: "pie", list: "l1" }]);
		expect(
			await core.invoke(
				"plugin.mealie.add-recipe-to-list",
				{ instanceId: "other", recipe: "pie", list: "l1" },
				ui,
			),
		).toMatchObject({ status: "failed", code: "unknown-instance" });
		expect(
			await core.invoke(
				"plugin.mealie.add-recipe-to-list",
				{ instanceId: "mealie", recipe: "pie" },
				ui,
			),
		).toMatchObject({ status: "rejected", reason: "invalid-args" });
		core.stop();
	});
});

describe("Recipe widget resume (design 4.2)", () => {
	it("keeps a closed recipe while a timer it started exists", async () => {
		const { core } = await setup();
		const opened = await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "adult" } },
			ui,
		);
		const { widgetId } = (opened as { value: { widgetId: string } }).value;
		const started = await core.invoke(
			"timer.start",
			{ durationMs: 4 * 60 * 60_000, origin: { widgetId } },
			ui,
		);
		const { timerId } = (started as { value: { timerId: string } }).value;
		await core.invoke("widget.minimise", { widgetId }, ui);
		await vi.advanceTimersByTimeAsync(3.5 * 60 * 60_000);
		expect(core.state.get(`widgets.instances.${widgetId}.status`)).toBe("kept");
		await vi.advanceTimersByTimeAsync(31 * 60_000);
		await core.invoke("timer.dismiss", { timerId }, ui);
		await vi.advanceTimersByTimeAsync(5 * 60_000);
		expect(core.state.get(`widgets.instances.${widgetId}`)).toBeUndefined();
		core.stop();
	});
});
