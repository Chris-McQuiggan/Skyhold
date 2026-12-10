/**
 * The fake server's data and the plugin's writes use only fields of the Mealie OpenAPI document
 * (a subset recorded from the demo server, `fixtures/openapi-subset.json`), so a renamed field
 * shows up here when the subset is refreshed from the pinned version.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fixtures } from "./fake-mealie";

const subset = JSON.parse(
	readFileSync(
		new URL("./fixtures/openapi-subset.json", import.meta.url),
		"utf8",
	),
) as { schemas: Record<string, { properties: string[]; enum?: string[] }> };

const fields = (name: string) => new Set(subset.schemas[name]!.properties);
const unknown = (obj: object, name: string) =>
	Object.keys(obj).filter((k) => !fields(name).has(k));

describe("fixtures against the Mealie OpenAPI subset", () => {
	const data = fixtures();
	it("recipes", () => {
		for (const r of data.recipes) expect(unknown(r, "RecipeOut")).toEqual([]);
		for (const s of data.recipes[0]!.recipeInstructions!)
			expect(unknown(s, "RecipeStep")).toEqual([]);
		for (const i of data.recipes[0]!.recipeIngredient!)
			expect(unknown(i, "RecipeIngredient-Output")).toEqual([]);
	});
	it("meal plan", () => {
		for (const e of data.plan) expect(unknown(e, "PlanEntryOut")).toEqual([]);
		expect(subset.schemas.PlanEntryType!.enum).toEqual([
			"breakfast",
			"lunch",
			"dinner",
			"side",
			"snack",
			"drink",
			"dessert",
		]);
	});
	it("shopping lists and the plugin's writes", () => {
		const list = data.lists[0]!;
		expect(unknown(list, "ShoppingListOut")).toEqual([]);
		for (const i of list.listItems)
			expect(unknown(i, "ShoppingListItemOut-Output")).toEqual([]);
		expect(
			unknown(
				{ shoppingListId: "", note: "", checked: false, position: 0 },
				"ShoppingListItemCreate",
			),
		).toEqual([]);
		expect(
			unknown(
				{ recipeId: "", recipeIncrementQuantity: 1, recipeIngredients: [] },
				"ShoppingListAddRecipeParamsBulk",
			),
		).toEqual([]);
	});
	it("the fields the plugin reads exist", () => {
		for (const f of ["version"]) expect(fields("AppInfo").has(f)).toBe(true);
		for (const f of ["householdId"])
			expect(fields("UserOut-Output").has(f)).toBe(true);
		for (const f of [
			"durationSeconds",
			"ingredientReferences",
			"title",
			"text",
			"id",
		])
			expect(fields("RecipeStep").has(f)).toBe(true);
		for (const f of [
			"totalTimeSeconds",
			"prepTimeSeconds",
			"performTimeSeconds",
			"image",
		])
			expect(fields("RecipeSummary").has(f)).toBe(true);
		for (const f of ["labelSettings", "recipeReferences", "listItems"])
			expect(fields("ShoppingListOut").has(f)).toBe(true);
	});
});
