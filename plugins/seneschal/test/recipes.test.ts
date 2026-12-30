import type { VoiceResult, VoiceState } from "@skyhold/sdk";
import { describe, expect, it } from "vitest";
import { idle, not, ok, run } from "./ask";

const OPEN = "widget.open";
const PIES = [
	{ id: "mealie/1", name: "Leek pie" },
	{ id: "mealie/2", name: "Apple pie" },
];
/** What the hub says when an app opened on something. */
const on = (opened: object) => ok({ widgetId: "w1", bandId: "b", opened });
const many = (count: number) =>
	Array.from({ length: count }, (_, n) => ({
		id: `mealie/${n}`,
		name: `Pie ${n}`,
	}));

const refused = (outcome: string, facts?: object) => ({
	status: "refused",
	outcome,
	...(facts && { facts }),
});
const passed = (outcome: string, facts?: object) => ({
	...refused(outcome, facts),
	status: "passed",
});
const done = (outcome: string, facts: object) => ({
	status: "done",
	outcome,
	facts,
});

describe("opening a recipe", () => {
	const open = (
		recipe: string,
		result: VoiceResult,
		state?: Partial<VoiceState>,
	) => run("core.recipe.open", { recipe }, { [OPEN]: result }, state);

	it("opens the one that is meant, in the first Recipes app", async () => {
		expect(await open("the leek pie", on(PIES[0]!))).toEqual({
			asked: [[OPEN, { configured: "cookery", recipe: "the leek pie" }]],
			answer: done("core.recipe.opened", { recipe: "Leek pie" }),
			// Were the hub to take long.
			late: done("core.search.running", {
				app: "Cookery",
				query: "the leek pie",
			}),
		});
	});

	it("asks which of a few is meant, and opens the one chosen", async () => {
		expect(
			(await open("pie", on({ name: "pie", choices: PIES }))).answer,
		).toEqual({
			status: "ask",
			argument: "recipe",
			choices: [
				{ value: "mealie/1", names: ["Leek pie"] },
				{ value: "mealie/2", names: ["Apple pie"] },
			],
		});
		const chosen = await open("mealie/2", on(PIES[1]!), { results: PIES });
		expect(chosen.asked[0]![1]).toMatchObject({ recipe: "mealie/2" });
		expect(chosen.answer.facts).toEqual({ recipe: "Apple pie" });
		expect(chosen.late!.facts).toMatchObject({ query: "Apple pie" });
	});

	it("only shows them when it would be of no use to ask", async () => {
		const shown = done("core.search.shown", { app: "Cookery", query: "pie" });
		for (const choices of [
			many(11),
			// Two that are called the same, near enough.
			[...PIES, { id: "mealie/3", name: "The Apple Pie" }],
			// One that Seneschal would not take.
			[...PIES, { id: "x".repeat(201), name: "Fish pie" }],
		])
			expect((await open("pie", on({ name: "pie", choices }))).answer).toEqual(
				shown,
			);
		const ten = await open("pie", on({ name: "pie", choices: many(10) }));
		expect(ten.answer.choices).toHaveLength(10);
	});

	it("says why it did not, and leaves one that it does not find to others", async () => {
		const why = async (code: string, recipe = "pie") =>
			(await open(recipe, not(code), { results: PIES })).answer;
		expect(await why("no-recipe")).toEqual(
			passed("core.recipe.unknown", { recipe: "pie" }),
		);
		// One that was chosen, and is gone since: by its name, not its id.
		expect(await why("no-recipe", "mealie/1")).toEqual(
			passed("core.recipe.unknown", { recipe: "Leek pie" }),
		);
		expect(await why("unavailable")).toEqual(
			passed("core.service.unreachable", { service: "Cookery" }),
		);
		expect(await why("zone-busy")).toEqual(refused("core.screen.in_use"));
		expect(await why("unknown-widget")).toEqual(
			refused("core.app.unknown", { app: "Cookery" }),
		);
	});
});

describe("opening a meal", () => {
	const open = (meal: string, result: VoiceResult) =>
		run("core.meal.open", { meal }, { [OPEN]: result });

	it("opens today's, and asks which when it has several recipes", async () => {
		expect(await open("dinner", on(PIES[0]!))).toMatchObject({
			asked: [[OPEN, { configured: "cookery", meal: "today:dinner" }]],
			answer: done("core.recipe.opened", { recipe: "Leek pie" }),
		});
		const several = await open("dinner", on({ name: "dinner", choices: PIES }));
		expect(several.answer).toEqual({
			status: "ask",
			argument: "meal",
			choices: [
				{ value: "dinner/mealie/1", names: ["Leek pie"] },
				{ value: "dinner/mealie/2", names: ["Apple pie"] },
			],
		});
		// The one chosen comes back as it was given.
		expect((await open("dinner/mealie/2", on(PIES[1]!))).asked).toEqual([
			[
				OPEN,
				{ configured: "cookery", meal: "today:dinner", recipe: "mealie/2" },
			],
		]);
	});

	it("says that none is planned, or that it has no recipe", async () => {
		expect((await open("lunch", not("no-meal"))).answer).toEqual(
			refused("core.meal.none", { meal: "lunch" }),
		);
		const title = { title: "Takeaway" };
		expect(
			(await open("dinner", not("meal-without-recipe", title))).answer,
		).toEqual(refused("core.meal.no_recipe", { meal: "dinner", ...title }));
	});
});

describe("searching for recipes", () => {
	const search = async (result: VoiceResult) =>
		run("core.recipe.search", { query: "leeks" }, { [OPEN]: result });
	const facts = { app: "Cookery", query: "leeks" };

	it("shows what is found, or says that it is still searching", async () => {
		expect(await search(on({ name: "leeks" }))).toEqual({
			asked: [[OPEN, { configured: "cookery", search: "leeks" }]],
			answer: done("core.search.shown", facts),
			late: done("core.search.running", facts),
		});
		expect(
			(await search(on({ name: "leeks", searching: true }))).answer,
		).toEqual(done("core.search.running", facts));
	});

	it("leaves it to others when nothing is found, or it cannot look", async () => {
		expect((await search(not("nothing-found"))).answer).toEqual(
			passed("core.search.nothing", facts),
		);
		expect((await search(not("unavailable"))).answer).toEqual(
			passed("core.service.unreachable", { service: "Cookery" }),
		);
	});
});

describe("choosing from the screen", () => {
	const choose = (result: VoiceResult) =>
		run(
			"core.item.open",
			{ item: "mealie/2" },
			{ "results.open": result },
			{ results: PIES },
		);

	it("opens it, unless it is not there any more", async () => {
		expect(await choose(on(PIES[1]!))).toMatchObject({
			asked: [["results.open", { item: "mealie/2" }]],
			answer: done("core.recipe.opened", { recipe: "Apple pie" }),
		});
		expect((await choose(not("not-listed"))).answer).toEqual(
			refused("core.screen.gone"),
		);
		expect((await choose(not("no-recipe"))).answer).toEqual(
			refused("core.recipe.unknown", { recipe: "Apple pie" }),
		);
		expect((await choose(not("unavailable"))).answer).toEqual(
			refused("core.service.unreachable", { service: "Cookery" }),
		);
	});
});

describe("cooking from the recipe on the screen", () => {
	const recipe = "Leek pie";
	const step = { recipe, step: 2, steps: 3, text: "Soften the leeks." };
	const hub = (result: VoiceResult) => ({
		"recipe.step": result,
		"recipe.read": result,
	});

	it.each([
		["core.recipe.next", {}, "recipe.step", { to: "next" }],
		["core.screen.next", {}, "recipe.step", { to: "next" }],
		["core.recipe.back", {}, "recipe.step", { to: "previous" }],
		["core.screen.back", {}, "recipe.step", { to: "previous" }],
		["core.recipe.go", { step: 2 }, "recipe.step", { to: 2 }],
		["core.recipe.read", {}, "recipe.read", { what: "step" }],
	])(
		"%s reads out the step it comes to",
		async (id, given, commandId, args) => {
			const state = { recipe: "cooking" } as const;
			expect(await run(id, given, hub(ok(step)), state)).toMatchObject({
				asked: [[commandId, args]],
				answer: done("core.recipe.step", step),
			});
			const answer = async (result: VoiceResult) =>
				(await run(id, given, hub(result), state)).answer;
			// A picture and nothing else.
			expect(await answer(ok({ ...step, text: "" }))).toEqual({
				status: "shown",
			});
			expect(await answer(not("no-recipe-open"))).toEqual(
				passed("core.recipe.none_open"),
			);
			expect(await answer(not("no-steps", { recipe }))).toEqual(
				refused("core.recipe.no_steps", { recipe }),
			);
			expect(await answer(not("no-such-step", { recipe, steps: 3 }))).toEqual(
				refused("core.recipe.no_such_step", { recipe, steps: 3 }),
			);
			expect(await answer(not("first-step", { recipe }))).toEqual(
				refused("core.recipe.first_step", { recipe }),
			);
			expect(await answer(not("last-step", { recipe }))).toEqual(
				refused("core.recipe.last_step", { recipe }),
			);
			expect(await answer(not("unavailable"))).toEqual(
				refused("core.service.unreachable", { service: "Cookery" }),
			);
		},
	);

	it("starts with “what do I do now?”, where it may", async () => {
		const asked = async (commands?: string[]) =>
			(
				await run("core.recipe.read", {}, hub(ok(step)), {
					recipe: "open",
					...(commands && { commands }),
				})
			).asked;
		expect(await asked()).toEqual([["recipe.step", { to: "next" }]]);
		expect(await asked(["recipe.read"])).toEqual([
			["recipe.read", { what: "step" }],
		]);
	});

	it("reads out the ingredients, a step's, or one of them", async () => {
		const ingredients = ["2 leeks, sliced", "50 g butter"];
		const read = (
			id: string,
			args: object,
			result = ok({ recipe, ingredients }),
		) => run(id, args as Record<string, unknown>, hub(result));
		const what = async (id: string, args: object) => {
			const { asked, answer } = await read(id, args);
			expect(answer).toEqual(
				done("core.recipe.ingredients", { recipe, ingredients }),
			);
			return asked[0]![1];
		};
		expect(await what("core.recipe.ingredients", {})).toEqual({
			what: "ingredients",
		});
		expect(
			await what("core.recipe.ingredients", { step: true, recipe: "the pie" }),
		).toEqual({ what: "step-ingredients", recipe: "the pie" });
		expect(await what("core.recipe.amount", { ingredient: "butter" })).toEqual({
			what: "ingredients",
			ingredient: "butter",
		});

		const lots = ok({ recipe, ingredients: Array(120).fill("1 egg") });
		const { answer } = await read("core.recipe.ingredients", {}, lots);
		expect(answer.facts!.ingredients).toHaveLength(100);
	});

	it("says that there are none, and leaves another recipe to others", async () => {
		const answer = async (id: string, args: object, result: VoiceResult) =>
			(await run(id, args as Record<string, unknown>, hub(result))).answer;
		const each: Array<Record<string, string | number>> = [
			{ recipe },
			{ recipe, step: 2 },
		];
		for (const facts of each)
			expect(
				await answer(
					"core.recipe.ingredients",
					{ step: true },
					not("no-ingredients", facts),
				),
			).toEqual(refused("core.recipe.no_ingredients", facts));
		expect(
			await answer(
				"core.recipe.amount",
				{ ingredient: "sugar" },
				not("no-ingredient", { recipe }),
			),
		).toEqual(
			refused("core.recipe.no_ingredient", { recipe, ingredient: "sugar" }),
		);
		for (const [id, args] of [
			["core.recipe.ingredients", {}],
			["core.recipe.amount", { ingredient: "sugar" }],
		] as const)
			expect(
				await answer(
					id,
					{ ...args, recipe: "the soup" },
					not("other-recipe", { recipe }),
				),
			).toEqual(passed("core.recipe.another_open", { recipe }));
	});
});

describe("what there is nothing to do for now, with recipes", () => {
	const RECIPE = [
		"core.recipe.next",
		"core.recipe.back",
		"core.recipe.go",
		"core.recipe.read",
		"core.recipe.ingredients",
		"core.recipe.amount",
	];
	const SCREEN = ["core.screen.next", "core.screen.back"];
	const without = (state: Partial<VoiceState>) =>
		Object.fromEntries(
			Object.entries(idle(state))
				.filter(([id]) => /^core\.(recipe|screen|meal|item)/.test(id))
				.map(([id, said]) => [id, said.outcome]),
		);

	it("is all about the open one, while none is", () => {
		const nothing = {
			...Object.fromEntries(RECIPE.map((id) => [id, "core.recipe.none_open"])),
			...Object.fromEntries(
				SCREEN.map((id) => [id, "core.media.nothing_playing"]),
			),
		};
		expect(without({})).toEqual(nothing);
		expect(without({ recipe: "none" })).toEqual(nothing);
	});

	it("is going back alone, until someone cooks", () => {
		expect(without({ recipe: "open" })).toEqual({
			"core.screen.back": "core.screen.no_more",
		});
		expect(without({ recipe: "cooking" })).toEqual({});
	});
});
