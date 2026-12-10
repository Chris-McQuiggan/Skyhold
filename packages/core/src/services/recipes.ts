/**
 * The Recipe widget's own `widget.open` arguments (docs/plugins/mealie.md D6): `recipe`, a
 * `recipes` id or a name, and `meal`, a meal of today's plan (`today:dinner`). They resolve to
 * the snapshot the widget opens on, so a Home Assistant automation can open tonight's dinner.
 * Exposure is unchanged: these are arguments of `widget.open`, not a new command.
 */
import {
	MEAL_TYPES,
	type MealType,
	type RecipeSummary,
	type RecipesState,
} from "@skyhold/sdk";
import { CommandError } from "../commands/registry";
import type { CapabilityStore } from "../plugins/capability-store";
import type { QueryService } from "../plugins/queries";
import { splitId } from "../plugins/queries";
import type { OpenArgs } from "../widgets/model";

/** What the Recipe widget restores from (its resume snapshot). */
export interface RecipeSnapshot {
	recipe: string;
	view: "overview" | "cooking";
	scale?: number;
	stepId?: string;
	stepIndex?: number;
	ticked?: string[];
}

export class RecipeOpener {
	constructor(
		private readonly capabilities: CapabilityStore,
		private readonly queries: QueryService,
	) {}

	resolve = async (args: OpenArgs): Promise<RecipeSnapshot> => {
		if (args.recipe !== undefined && args.meal !== undefined)
			throw new CommandError(
				"invalid-args",
				"Give a recipe or a meal, not both",
			);
		if (args.meal !== undefined) return this.meal(args.meal);
		return { recipe: await this.recipe(args.recipe!), view: "overview" };
	};

	private meal(meal: string): RecipeSnapshot {
		const match = /^today:([a-z]+)$/.exec(meal);
		if (!match || !MEAL_TYPES.includes(match[1] as MealType))
			throw new CommandError(
				"invalid-args",
				`meal must be today:<${MEAL_TYPES.join("|")}>`,
			);
		const id = this.capabilities.selectedProvider("recipes");
		const data = id
			? (this.capabilities.entry("recipes", id)?.data as
					RecipesState | undefined)
			: undefined;
		const entry = data?.today.find((e) => e.meal === match[1] && e.recipe);
		if (!entry?.recipe)
			throw new CommandError(
				"no-meal",
				`No ${match[1]} recipe is planned for today`,
			);
		return {
			recipe: entry.recipe.id,
			view: "overview",
			...(entry.scale && entry.scale !== 1 ? { scale: entry.scale } : {}),
		};
	}

	private async recipe(nameOrId: string): Promise<string> {
		const parts = splitId(nameOrId);
		if (parts) {
			const got = await this.queries.query("recipes", "recipes.get", {
				recipe: nameOrId,
			});
			if (got.ok) return (got.result as RecipeSummary).id;
		}
		const found = await this.queries.query("recipes", "recipes.search", {
			text: nameOrId.slice(0, 100),
			limit: 10,
		});
		if (!found.ok)
			throw new CommandError(
				"unavailable",
				"Recipes cannot be searched right now",
			);
		const items = (found.result as { items: RecipeSummary[] }).items;
		const wanted = nameOrId.trim().toLocaleLowerCase();
		const exact = items.filter(
			(r) => r.name.trim().toLocaleLowerCase() === wanted,
		);
		const pick = exact.length === 1 ? exact : items.length === 1 ? items : [];
		if (pick.length === 1) return pick[0]!.id;
		if (items.length === 0)
			throw new CommandError("no-recipe", `No recipe matches "${nameOrId}"`);
		throw new CommandError(
			"ambiguous",
			`Several recipes match: ${items
				.slice(0, 5)
				.map((r) => r.name)
				.join(", ")}`,
		);
	}
}
