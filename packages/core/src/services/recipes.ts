/**
 * What the Recipes app is on, and opening it on something: the arguments of `widget.open` that are
 * its own (docs/plugins/mealie.md D6, ADR-047). `recipe` is a `recipes` id or a name, `meal` a meal
 * of today's plan (`today:dinner`), and `search` words to look for. So an automation can open tonight's
 * dinner, and someone can ask for the lasagne.
 */
import {
	bareName,
	MEAL_TYPES,
	recipesCalled,
	type MealType,
	type RecipeFilter,
	type RecipesQueries,
	type RecipesState,
	type RecipeSummary,
} from "@skyhold/sdk";
import type { Clock } from "../clock";
import { CommandError } from "../commands/registry";
import type { CapabilityStore } from "../plugins/capability-store";
import { splitId, type QueryService } from "../plugins/queries";
import type { Opening, OpenResolver } from "../widgets/model";
import { soon } from "./search";

/** Where someone is in a recipe. */
export interface RecipeProgress {
	recipe: string;
	view: "overview" | "cooking";
	scale?: number;
	stepId?: string;
	stepIndex?: number;
	ticked?: string[];
}

/** What was searched for or browsed: a list to choose a recipe from. */
export interface RecipeResults {
	filter: RecipeFilter;
	/** Said above it: the words searched for, or what was browsed. */
	name: string;
}

/** What the Recipes app restores from (its resume snapshot): at home when it is on no recipe. */
export interface RecipeSnapshot extends Partial<RecipeProgress> {
	/** The list it is on, or goes back to from the recipe. */
	results?: RecipeResults;
	/** Other recipes that someone was in the middle of, the last one first. */
	left?: Array<RecipeProgress & { leftAt: number }>;
}
/** The same, on a recipe. */
export type ShownRecipe = RecipeSnapshot & RecipeProgress;

/** A recipe that someone left in the middle comes back as it was for this long. */
export const LEFT_RECIPE_MS = 3 * 60 * 60_000;
const MAX_LEFT = 3;
/** They may take up half of what a snapshot may be. */
const MAX_LEFT_CHARS = 8_000;

export const isOnRecipe = (at: RecipeSnapshot | undefined): at is ShownRecipe =>
	typeof at?.recipe === "string";

/** Back from a recipe, to the list it was chosen from or home. */
export function leaveRecipe(at: RecipeSnapshot, now: number): RecipeSnapshot {
	const { results, left = [] } = at;
	const kept = left.filter((r) => now - r.leftAt < LEFT_RECIPE_MS);
	if (isOnRecipe(at)) {
		const { recipe, view = "overview", scale, stepId, stepIndex, ticked } = at;
		const begun = view === "cooking" || stepId !== undefined;
		if (begun || scale !== undefined || ticked?.length)
			kept.unshift(
				withoutGaps({
					recipe,
					view,
					scale,
					stepId,
					stepIndex,
					ticked,
					leftAt: now,
				}),
			);
	}
	kept.splice(MAX_LEFT);
	while (JSON.stringify(kept).length > MAX_LEFT_CHARS) kept.pop();
	return withoutGaps({ results, left: kept.length ? kept : undefined });
}

/** On to a recipe: as someone left it, or from its start at the scale given. */
export function showRecipe(
	at: RecipeSnapshot,
	recipe: string,
	now: number,
	scale?: number,
): ShownRecipe {
	if (isOnRecipe(at) && at.recipe === recipe) return at;
	const { results, left = [] } = leaveRecipe(at, now);
	const again = left.find((r) => r.recipe === recipe);
	const others = left.filter((r) => r !== again);
	const { leftAt: _leftAt, ...progress } = again ?? { leftAt: 0 };
	return withoutGaps({
		recipe,
		view: "overview",
		scale: scale === 1 ? undefined : scale,
		...progress,
		results,
		left: others.length ? others : undefined,
	});
}

const withoutGaps = <T extends object>(value: T): T =>
	Object.fromEntries(
		Object.entries(value).filter(([, v]) => v !== undefined),
	) as T;

/** How many recipes are looked at for a name, here and by the app that then lists them. */
export const CALLED_LIMIT = 50;

export class RecipeOpener implements OpenResolver {
	readonly takes = ["recipe", "meal", "search"] as const;

	constructor(
		private readonly capabilities: CapabilityStore,
		private readonly queries: QueryService,
		private readonly clock: Clock,
		/** The instances that an app takes a capability from, when it is not the default. */
		private readonly sourcesOf: (
			configured: string,
		) => Record<string, string[]> | undefined,
	) {}

	resolve: OpenResolver["resolve"] = async (args, ctx) => {
		const { configured: app, recipe, meal, search } = args;
		if (search !== undefined && (recipe ?? meal) !== undefined)
			throw new CommandError(
				"invalid-args",
				"Give a search, or a recipe or meal, not both",
			);
		// Someone who asks by voice is there to choose; an automation is not.
		const chooses = ctx.channel === "voice";
		if (search !== undefined) return this.search(search, app);
		return meal === undefined
			? this.recipe(recipe!, chooses, app)
			: this.meal(meal, recipe, chooses, app);
	};

	private meal(
		meal: string,
		recipe: string | undefined,
		chooses: boolean,
		app: string,
	): Opening {
		const match = /^today:([a-z]+)$/.exec(meal);
		if (!match || !MEAL_TYPES.includes(match[1] as MealType))
			throw new CommandError(
				"invalid-args",
				`meal must be today:<${MEAL_TYPES.join("|")}>`,
			);
		const sources = this.sourcesOf(app)?.recipes;
		const from = sources
			? sources[0]
			: this.capabilities.selectedProvider("recipes");
		const data = from && this.capabilities.publicEntry("recipes", from)?.data;
		if (!data) throw unavailable(app);
		const planned = (data as RecipesState).today.filter(
			(e) => e.meal === match[1],
		);
		const cooked = new Map<string, RecipeSummary & { scale?: number }>();
		for (const { recipe: r, scale } of planned)
			if (r && (recipe ?? r.id) === r.id) cooked.set(r.id, { ...r, scale });
		const [first, another] = cooked.values();
		if (!first) {
			const title = planned.find((e) => e.title)?.title;
			throw title === undefined
				? new CommandError("no-meal", `No ${match[1]} is planned for today`)
				: new CommandError(
						"meal-without-recipe",
						`"${title}" is planned, without a recipe`,
						{ title },
					);
		}
		if (another && chooses)
			return {
				name: match[1]!,
				choices: named([...cooked.values()]),
				// Its home has today's meals.
				snapshot: (before) => {
					const { left } = this.back(before);
					return withoutGaps({ left });
				},
			};
		return this.on(first, first.scale);
	}

	private async recipe(
		nameOrId: string,
		chooses: boolean,
		app: string,
	): Promise<Opening> {
		const provider = splitId(nameOrId)?.instanceId;
		if (provider && this.capabilities.publicEntry("recipes", provider))
			return this.on(await this.ask("recipes.get", { recipe: nameOrId }, app));
		const name = bareName(nameOrId).slice(0, 100);
		const { items } = await this.ask(
			"recipes.search",
			{ name, limit: CALLED_LIMIT },
			app,
		);
		const [recipe, ...others] = recipesCalled(name, items);
		if (!recipe)
			throw new CommandError("no-recipe", `No recipe matches "${name}"`);
		if (!others.length) return this.on(recipe);
		const choices = named([recipe, ...others]);
		if (!chooses)
			throw new CommandError(
				"ambiguous",
				`Several recipes match: ${choices
					.slice(0, 5)
					.map((r) => r.name)
					.join(", ")}`,
			);
		return { name, choices, snapshot: this.list({ filter: { name }, name }) };
	}

	private async search(words: string, app: string): Promise<Opening> {
		const text = bareName(words).slice(0, 100);
		const found = await soon(
			this.clock,
			this.ask("recipes.search", { text, limit: 1 }, app),
		);
		if (found && !found.items.length)
			throw new CommandError("nothing-found", `No recipe has "${text}"`, {
				app,
			});
		return {
			name: text,
			...(found ? {} : { search: "running" as const }),
			snapshot: this.list({ filter: { text }, name: text }),
		};
	}

	private on(
		{ id, name }: { id: string; name: string },
		scale?: number,
	): Opening {
		return {
			name,
			snapshot: (before) => showRecipe(before ?? {}, id, this.now(), scale),
		};
	}

	private readonly list = (results: RecipeResults) => (before: unknown) => ({
		...this.back(before),
		results,
	});

	private back(before: unknown): RecipeSnapshot {
		return leaveRecipe(before ?? {}, this.now());
	}

	private now(): number {
		return this.clock.now();
	}

	private async ask<Q extends "recipes.get" | "recipes.search">(
		query: Q,
		params: RecipesQueries[Q]["params"],
		app: string,
	): Promise<RecipesQueries[Q]["result"]> {
		const got = await this.queries.query(
			"recipes",
			query,
			params,
			undefined,
			this.sourcesOf(app)?.recipes,
		);
		if (got.ok) return got.result as RecipesQueries[Q]["result"];
		throw got.error.reason === "not-found"
			? new CommandError("no-recipe", "That recipe is not there any more")
			: unavailable(app);
	}
}

const named = (recipes: readonly RecipeSummary[]) =>
	recipes.map(({ id, name }) => ({ id, name }));

const unavailable = (app: string) =>
	new CommandError("unavailable", "Recipes cannot be read right now", { app });
