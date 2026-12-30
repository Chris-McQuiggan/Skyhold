import { describe, expect, it } from "vitest";
import {
	checkRecipesQuery,
	checkRecipesResult,
	checkRecipesState,
	formatQuantity,
	ingredientLine,
	mapRecipesIds,
	mapRecipesRefs,
	recipesCalled,
	resumeStep,
	stepIngredients,
	type Recipe,
	type RecipesState,
	project,
	RECIPES_RESULT_SPECS,
} from "../src";

const image = { small: "r1:small", screen: "r1:screen", full: "r1:full" };
const state: RecipesState = {
	version: 1,
	features: {
		stepDurations: true,
		favourites: true,
		cookbooks: true,
		tools: true,
	},
	organisers: {
		categories: [{ id: "c1", name: "Dinner", count: 4 }],
		tags: [],
		tools: [],
		cookbooks: [],
	},
	today: [
		{
			id: "p1",
			date: "2026-11-23",
			meal: "dinner",
			recipe: { id: "r1", name: "Pie", image },
		},
	],
	updatedAt: "2026-11-23T07:00:00Z",
};
const recipe: Recipe = {
	id: "r1",
	name: "Pie",
	image,
	servings: 4,
	categories: ["Dinner"],
	tags: [],
	tools: [],
	ingredients: [
		{
			ref: "i1",
			display: "1 tbsp flour",
			quantity: 1,
			unit: "tbsp",
			food: "flour",
		},
	],
	steps: [
		{
			id: "s1",
			text: "Stir in the flour",
			ingredients: ["i1"],
			durationSeconds: 120,
		},
	],
	notes: [],
};

describe("recipes schema", () => {
	it("accepts valid state and results", () => {
		expect(checkRecipesState(state)).toBeNull();
		expect(checkRecipesResult("recipes.get", recipe)).toBeNull();
		expect(
			checkRecipesResult("recipes.search", { items: [recipe], next: "2" }),
		).toBeNull();
	});

	it("refuses an entry without a recipe or title, and drops a bad step duration", () => {
		expect(
			checkRecipesState({
				...state,
				today: [{ id: "p", date: "2026-11-23", meal: "dinner" }],
			}),
		).toMatch(/title/);
		expect(
			project(RECIPES_RESULT_SPECS["recipes.get"], {
				...recipe,
				steps: [{ id: "s", text: "x", ingredients: [], durationSeconds: -1 }],
			}),
		).toMatchObject({ ok: true, dropped: ["/steps/0/durationSeconds"] });
		expect(
			checkRecipesState({
				...state,
				today: [{ ...state.today[0], meal: "brunch" }],
			}),
		).toMatch(/meal/);
	});

	it("checks query parameters", () => {
		expect(
			checkRecipesQuery("recipes.search", { text: "pie", limit: 20 }),
		).toBeNull();
		expect(
			checkRecipesQuery("recipes.search", { name: "chicken pie" }),
		).toBeNull();
		expect(
			checkRecipesQuery("recipes.search", { name: "x".repeat(101) }),
		).toMatch(/name/);
		expect(checkRecipesQuery("recipes.search", { limit: 51 })).toMatch(/limit/);
		expect(checkRecipesQuery("recipes.search", { colour: "red" })).toMatch(
			/unknown/,
		);
		expect(
			checkRecipesQuery("recipes.plan", {
				start: "2026-11-23",
				end: "2026-12-06",
			}),
		).toBeNull();
		expect(
			checkRecipesQuery("recipes.plan", {
				start: "2026-11-23",
				end: "2027-01-06",
			}),
		).toMatch(/31/);
		expect(
			checkRecipesQuery("recipes.showing", { recipe: "r", step: "s" }),
		).toBeNull();
	});

	it("maps ids and image refs", () => {
		const ids = mapRecipesIds(
			"state",
			"",
			state,
			(id) => `m/${id}`,
		) as RecipesState;
		expect(ids.organisers.categories[0]!.id).toBe("m/c1");
		expect(ids.today[0]).toMatchObject({ id: "m/p1", recipe: { id: "m/r1" } });
		const refs = mapRecipesRefs(
			"state",
			ids,
			(r) => `/_media/m/${r}`,
		) as RecipesState;
		expect(refs.today[0]!.recipe!.image!.small).toBe("/_media/m/r1:small");
		expect(
			mapRecipesIds(
				"params",
				"recipes.search",
				{ category: "c1", text: "pie" },
				(id) => `x${id}`,
			),
		).toEqual({ category: "xc1", text: "pie" });
		expect(
			(
				mapRecipesIds(
					"result",
					"recipes.search",
					{ items: [recipe], next: "2" },
					(id) => `m/${id}`,
				) as {
					next: string;
				}
			).next,
		).toBe("m/2");
	});
});

describe("what is shown of a recipe, and read aloud", () => {
	it("formats quantities as cooks write them", () => {
		expect(formatQuantity(1.5, "en-GB")).toBe("1½");
		expect(formatQuantity(0.25, "en-GB")).toBe("¼");
		expect(formatQuantity(3, "en-GB")).toBe("3");
		expect(formatQuantity(450, "en-GB")).toBe("450");
		expect(formatQuantity(1.37, "en-GB")).toBe("1.37");
	});

	it("scales parsed ingredients only", () => {
		expect(
			ingredientLine(
				{
					ref: "a",
					display: "2 eggs, beaten",
					quantity: 2,
					food: "eggs",
					note: "beaten",
				},
				1.5,
				"en-GB",
			),
		).toEqual({ text: "3 eggs, beaten", scaled: true });
		expect(ingredientLine({ ref: "b", display: "Salt" }, 2, "en-GB")).toEqual({
			text: "Salt",
			scaled: false,
		});
	});

	it("gives a step its own ingredients, or all when no step says which", () => {
		expect(stepIngredients(recipe, recipe.steps[0]!)).toHaveLength(1);
		const other = { id: "s2", text: "Rest", ingredients: [] };
		const steps = [recipe.steps[0]!, other];
		expect(stepIngredients({ ...recipe, steps }, other)).toEqual([]);
		expect(stepIngredients({ ...recipe, steps: [other] }, other)).toHaveLength(
			1,
		);
	});

	it("resumes by step id, then index", () => {
		const cooking = {
			...recipe,
			steps: [
				{ id: "a", text: "", ingredients: [] },
				{ id: "b", text: "", ingredients: [] },
			],
		};
		expect(resumeStep(cooking, "b", 1)).toEqual({ index: 1, changed: false });
		expect(resumeStep(cooking, "gone", 1)).toEqual({ index: 1, changed: true });
		expect(resumeStep(cooking, "gone", 9)).toEqual({ index: 1, changed: true });
		expect(resumeStep({ ...recipe, steps: [] }, "a", 1)).toEqual({
			index: 0,
			changed: true,
		});
	});

	it("takes the recipes closest in name, or all that were found", () => {
		const names = (said: string, ...found: string[]) =>
			recipesCalled(
				said,
				found.map((name) => ({ name })),
			).map((r) => r.name);
		expect(names("pie", "Chicken pie", "Pierogi")).toEqual(["Chicken pie"]);
		expect(names("burger", "Cheeseburger", "Hamburger")).toEqual([
			"Cheeseburger",
			"Hamburger",
		]);
	});
});
