import type { RecipeFilter } from "@skyhold/sdk";
import { describe, expect, it } from "vitest";
import { mealieApi } from "../src/api";
import { Connection } from "../src/connection";
import type { MRecipe } from "../src/mapping";
import { searchRecipes } from "../src/search";
import type { MealieSettings } from "../src/settings";
import { BASE, fakeMealie, TOKEN } from "./fake-mealie";

interface Dish {
	description?: string;
	tags?: string[];
	categories?: string[];
	/** As they were written, or `food:<name>` for one that Mealie knows as a food only. */
	of?: string[];
	minutes?: number;
}

function cookbook(dishes: Record<string, Dish>) {
	const fake = fakeMealie();
	const named = (names: string[] = []) =>
		names.map((name) => ({ id: name, name }));
	fake.data.recipes = Object.entries(dishes).map(
		([name, { description, tags, categories, of = [], minutes }]): MRecipe => ({
			id: name.toLowerCase().replaceAll(" ", "-"),
			name,
			description,
			tags: named(tags),
			recipeCategory: named(categories),
			totalTimeSeconds: minutes === undefined ? null : minutes * 60,
			recipeIngredient: of.map((text) =>
				text.startsWith("food:")
					? { food: { name: text.slice(5) } }
					: { note: text, originalText: text },
			),
		}),
	);
	const conn = new Connection({});
	conn.api = mealieApi(BASE, TOKEN, fake.fetch);
	conn.settings = { recipesFrom: "group" } as unknown as MealieSettings;
	const ask = (params: RecipeFilter & { cursor?: string; limit?: number }) =>
		searchRecipes(conn, params);
	return {
		fake,
		ask,
		names: async (params: string | RecipeFilter) =>
			(await ask(typeof params === "string" ? { text: params } : params)).items
				.map((r) => r.name)
				.join(", "),
	};
}

const DISHES: Record<string, Dish> = {
	"Chicken and leek pie": { of: ["2 leeks, sliced", "300 g chicken"] },
	"Leek soup": { of: ["3 leeks", "1 litre stock"], minutes: 25 },
	"Potato bake": { of: ["1 kg potatoes", "food:Leek"], minutes: 90 },
	"Veggie burger": {
		of: ["1 tin of chickpeas", "1 teaspoon cumin"],
		description: "Good with a Greek salad.",
	},
	"Beef lasagne": { of: ["12 sheets of pasta"], tags: ["Batch cooking"] },
	"Vegetable lasagne": { of: ["2 courgettes"], tags: ["Vegetarian"] },
	"Fried rice": { of: ["200 g rice", "2 eggs"] },
	Cheesecake: { of: ["300 g cream cheese"], categories: ["Desserts"] },
	"Crème brûlée": { of: ["5 egg yolks"], categories: ["Desserts"] },
};

describe("searching for words", () => {
	it("finds recipes with all of them, those with them in the name first", async () => {
		const { names } = cookbook(DISHES);
		expect(await names("leeks")).toBe(
			"Chicken and leek pie, Leek soup, Potato bake",
		);
		expect(await names("Leek")).toBe(
			"Chicken and leek pie, Leek soup, Potato bake",
		);
		// Of these, one word is in the name and the other is not.
		expect(await names("potatoes and leeks")).toBe("Potato bake");
		expect(await names("chicken with cumin")).toBe("");
	});

	it("looks at what a recipe is filed under, and at its description", async () => {
		const { names } = cookbook(DISHES);
		expect(await names("desserts")).toBe("Cheesecake, Crème brûlée");
		expect(await names("vegetarian lasagne")).toBe("Vegetable lasagne");
		expect(await names("greek salad")).toBe("Veggie burger");
	});

	it("takes a short word as a word by itself, and a longer one also as a part", async () => {
		const { names } = cookbook({
			...DISHES,
			"Pea-green soup": {},
			"Pear tart": { of: ["3 pears", "egg, to glaze"] },
			Satay: { of: ["100 g peanut butter"], tags: ["Egg-free"] },
			"Ham pie": { of: ["200 g peas", "food:egg noodles"] },
			"Dutch loaf": { categories: ["Pies"] },
		});
		expect(await names("egg")).toBe(
			"Crème brûlée, Fried rice, Ham pie, Pear tart",
		);
		expect(await names("peas")).toBe("Pea-green soup, Ham pie");
		expect(await names("tea")).toBe("");
		expect(await names("pies")).toBe(
			"Chicken and leek pie, Ham pie, Dutch loaf",
		);
		expect(await names("cake")).toBe("Cheesecake");
		expect(await names("loaves")).toBe("Dutch loaf");
	});

	it("asks for no more than a proxy lets through", async () => {
		const { names, fake } = cookbook(DISHES);
		await names("a ham and egg pie with peas, vegetables, potatoes and nuts");
		const longest = Math.max(...fake.requests.map((r) => r.length));
		expect(longest).toBeGreaterThan(3000);
		expect(longest).toBeLessThan(7500);
	});

	it("forgives accents, small words and spelling", async () => {
		const { names } = cookbook(DISHES);
		expect(await names("the creme brulee")).toBe("Crème brûlée");
		expect(await names("vegetarian lasagna")).toBe("Vegetable lasagne");
		expect(await names("cheese cakes")).toBe("Cheesecake");
		expect(await names("vegetible lasagne")).toBe("Vegetable lasagne");
	});

	it("puts names much like it before what has just the word elsewhere, each once", async () => {
		const { names } = cookbook({
			"Spaghetti bolognese": { of: ["1 jar of bolognaise sauce"] },
			"Pasta bake": { of: ["half a jar of bolognaise sauce"] },
			"A soup": { of: ["the rest of the bolognaise"] },
		});
		expect(await names("bolognaise")).toBe(
			"Spaghetti bolognese, A soup, Pasta bake",
		);
	});

	it("keeps to the filters given with them", async () => {
		const { names, fake } = cookbook(DISHES);
		expect(await names({ text: "leek", maxTotalMinutes: 30 })).toBe(
			"Leek soup",
		);
		expect(await names({ maxTotalMinutes: 30 })).toBe("Leek soup");
		await names({ text: "leek", cookbook: "cb1", tag: "t1", category: "c1" });
		for (const asked of ["cookbook=cb1", "tags=t1", "categories=c1"])
			expect(fake.requests.at(-1)).toContain(asked);
	});

	it("leaves other scripts to Mealie's own search", async () => {
		const { names, fake } = cookbook({ Борщ: {}, "Leek soup": {} });
		expect(await names("Борщ")).toBe("Борщ");
		expect(await names({ name: "Борщ" })).toBe("Борщ");
		expect(fake.requests.join()).not.toContain("queryFilter");
	});
});

describe("looking for a recipe by its name", () => {
	it("finds names with all the words, and nothing for what is only in a recipe", async () => {
		const { names } = cookbook(DISHES);
		expect(await names({ name: "leek" })).toBe(
			"Chicken and leek pie, Leek soup",
		);
		expect(await names({ name: "the leek pies" })).toBe("Chicken and leek pie");
		expect(await names({ name: "vegetarian lasagne" })).toBe("");
	});

	it("finds names much like it when there is none", async () => {
		const { names } = cookbook(DISHES);
		expect(await names({ name: "lassagne" })).toBe(
			"Beef lasagne, Vegetable lasagne",
		);
		expect(await names({ name: "submarine" })).toBe("");
	});
});

describe("results in pages", () => {
	const many = (named: number, others: number) =>
		cookbook(
			Object.fromEntries([
				...Array.from({ length: named }, (_, n) => [
					`Leek ${String(n).padStart(2, "0")}`,
					{},
				]),
				...Array.from({ length: others }, (_, n) => [
					`Other ${String(n).padStart(2, "0")}`,
					{ of: ["1 leek"] },
				]),
			]),
		);
	/** The number of results on each page, and that each result came once and in order. */
	const pages = async ({ ask }: ReturnType<typeof cookbook>, limit: number) => {
		const lengths: number[] = [];
		const all: string[] = [];
		let cursor: string | undefined;
		do {
			const { items, next } = await ask({
				text: "leek",
				limit,
				...(cursor ? { cursor } : {}),
			});
			lengths.push(items.length);
			all.push(...items.map((r) => r.name));
			cursor = next;
		} while (cursor && lengths.length < 20);
		expect(all).toEqual([...new Set(all)].sort());
		return lengths;
	};

	it("go on from the names to the others, on one page when there is room", async () => {
		expect(await pages(many(2, 3), 10)).toEqual([5]);
		expect(await pages(many(2, 20), 10)).toEqual([10, 8, 4]);
		expect(await pages(many(12, 3), 10)).toEqual([10, 5]);
		expect(await pages(many(0, 12), 10)).toEqual([10, 2]);
	});

	it("start another page for the others when little is left of one, and end when there are none", async () => {
		expect(await pages(many(8, 12), 10)).toEqual([8, 10, 2]);
		expect(await pages(many(8, 0), 10)).toEqual([8]);
		expect(await pages(many(10, 3), 10)).toEqual([10, 3]);
		expect(await pages(many(1, 1), 1)).toEqual([1, 1]);
	});

	it("say how many there are when nothing was searched for", async () => {
		const { ask } = many(3, 0);
		expect(await ask({ limit: 2 })).toMatchObject({ next: "2", total: 3 });
		expect((await ask({ limit: 2, cursor: "2" })).items).toHaveLength(1);
	});
});
