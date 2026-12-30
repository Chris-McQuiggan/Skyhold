/**
 * `recipes` capability, schema version 1 (design 8.2, capability catalog,
 * docs/plugins/mealie.md#capabilities).
 *
 * Provider-neutral: nothing here is specific to Mealie. A provider publishes `RecipesState`
 * (organisers for browsing, today's meal plan, features) through `state.update`, and answers the
 * queries in `RecipesQueries` through `capability.query` (ADR-020). Images travel only as
 * `MediaRef`s through the media path (ADR-019).
 *
 * Ids (recipes, organisers, plan entries, cursors) are the provider's own; consumers see them
 * prefixed with the provider instance and pass them back that way (ADR-020). Step ids and
 * ingredient references are scoped to their recipe and are not prefixed.
 *
 * Dates are plain ISO dates in the household's calendar (`2026-11-23`), read with
 * `Temporal.PlainDate` (ADR-007). Times are whole seconds.
 */
import type { MediaRef } from "./media-ref";
import { meantBy } from "./names";
import {
	bool,
	check,
	checkNamed,
	count,
	cursor,
	date,
	EMPTY,
	exactly,
	id,
	instant,
	lines,
	list,
	markdown,
	num,
	oneOf,
	opt,
	ref,
	refine,
	text,
	type ResultSpecs,
	type Spec,
} from "./project";
import { isNum, isObj, isStr, type MapString } from "./check";

export const RECIPES_SCHEMA_VERSION = 1;

export const RECIPES_LIMITS = {
	organisers: 500,
	todayEntries: 20,
	pageSize: 50,
	planDays: 31,
	planEntries: 200,
	recent: 24,
	ingredients: 200,
	steps: 100,
	notes: 20,
	/** Categories, tags or tools on one recipe. */
	names: 100,
	text: 20_000,
	searchText: 100,
} as const;

export type MealType =
	"breakfast" | "lunch" | "dinner" | "side" | "snack" | "drink" | "dessert";
export const MEAL_TYPES: readonly MealType[] = [
	"breakfast",
	"lunch",
	"dinner",
	"side",
	"snack",
	"drink",
	"dessert",
];

export interface RecipeImageRefs {
	/** About 300 px: lists and cards. */
	small: MediaRef;
	/** About 1000 px: the overview. */
	screen: MediaRef;
	full: MediaRef;
}

/** Enough to list a recipe. */
export interface RecipeSummary {
	id: string;
	name: string;
	description?: string;
	image?: RecipeImageRefs;
	totalSeconds?: number;
	/** The provider's own wording when it has no number ("about an hour"). */
	totalText?: string;
}

export interface Ingredient {
	/** Stable within the recipe; steps cite it. */
	ref: string;
	/** As written, unscaled. */
	display: string;
	/** Parsed quantity; only parsed ingredients scale. */
	quantity?: number;
	unit?: string;
	food?: string;
	note?: string;
	/** Starts a section ("For the pastry"). */
	section?: string;
}

export interface RecipeStep {
	id: string;
	section?: string;
	/** Limited Markdown: paragraphs, emphasis and lists. */
	text: string;
	/** Ingredient refs the step uses. */
	ingredients: string[];
	durationSeconds?: number;
}

export interface Recipe extends RecipeSummary {
	servings?: number;
	yield?: string;
	prepSeconds?: number;
	cookSeconds?: number;
	prepText?: string;
	cookText?: string;
	categories: string[];
	tags: string[];
	tools: string[];
	ingredients: Ingredient[];
	steps: RecipeStep[];
	notes: Array<{ title: string; text: string }>;
	/** Where the recipe came from, shown as text, never a link. */
	source?: string;
	/** Set when the provider answered from its cache: when it last fetched the recipe. */
	cachedAt?: string;
	/** The provider no longer has it; this is the last cached copy, shown once. */
	gone?: boolean;
}

export interface PlanEntry {
	id: string;
	date: string;
	/** Last day of a whole-week (or longer) entry. */
	endDate?: string;
	meal: MealType;
	recipe?: RecipeSummary;
	/** An entry without a recipe has a title and optional text. */
	title?: string;
	text?: string;
	/** The planned scale, 1 when absent. */
	scale?: number;
}

export interface Organiser {
	id: string;
	name: string;
	count?: number;
}

export interface RecipesFeatures {
	stepDurations: boolean;
	favourites: boolean;
	cookbooks: boolean;
	tools: boolean;
}

export interface RecipesState {
	version: typeof RECIPES_SCHEMA_VERSION;
	features: RecipesFeatures;
	organisers: {
		categories: Organiser[];
		tags: Organiser[];
		tools: Organiser[];
		cookbooks: Organiser[];
	};
	/** Today's meal plan entries, including whole-week entries covering today. */
	today: PlanEntry[];
	updatedAt: string;
}

// ---- Queries --------------------------------------------------------------------------------

export interface RecipeFilter {
	/**
	 * Words to look for: a recipe has all of them, in its name, its description, what it is filed under
	 * or what goes into it. Those with them in the name come first.
	 */
	text?: string;
	/**
	 * What a recipe is called, or a part of it, to find the one that is meant. A provider looks only at
	 * names here: those with all of these words, whether for one or several of a thing. When there is
	 * none, those with words much like them.
	 */
	name?: string;
	category?: string;
	tag?: string;
	tool?: string;
	cookbook?: string;
	favourites?: boolean;
	maxTotalMinutes?: number;
}

export interface RecipesQueries {
	"recipes.search": {
		params: RecipeFilter & { cursor?: string; limit?: number };
		result: { items: RecipeSummary[]; next?: string; total?: number };
	};
	"recipes.get": {
		params: { recipe: string };
		result: Recipe;
	};
	"recipes.plan": {
		params: { start: string; end: string };
		result: { entries: PlanEntry[] };
	};
	"recipes.recent": {
		params: Record<string, never>;
		result: { made: RecipeSummary[]; added: RecipeSummary[] };
	};
	/**
	 * The Recipe widget is showing this step. The provider may answer with a timer suggestion
	 * by sending `timers.suggest` (design 4.5); the result itself is empty.
	 */
	"recipes.showing": {
		params: { recipe: string; step: string };
		result: Record<string, never>;
	};
}
export type RecipesQueryName = keyof RecipesQueries;
export const RECIPES_QUERIES: readonly RecipesQueryName[] = [
	"recipes.search",
	"recipes.get",
	"recipes.plan",
	"recipes.recent",
	"recipes.showing",
];

// ---- Checks ---------------------------------------------------------------------------------

const isId = (v: unknown): v is string =>
	isStr(v) && v.length > 0 && v.length <= RECIPE_ID_MAX;
const optStr = (v: unknown, max = 1000) =>
	v === undefined || (isStr(v) && v.length <= max);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (v: unknown): v is string => isStr(v) && DATE.test(v);

/** Check one recipe summary against its spec (ADR-041): the problem that refuses it, or null. */
export function checkRecipeSummary(r: unknown): string | null {
	return check(RECIPE_SUMMARY_SPEC, r);
}

/**
 * Check recipes state against its spec (ADR-041): the problem that refuses it, or null. Invalid
 * optional values are not problems: the core drops them.
 */
export function checkRecipesState(data: unknown): string | null {
	return check(RECIPES_STATE_SPEC, data);
}

const FILTER_KEYS = [
	"text",
	"name",
	"category",
	"tag",
	"tool",
	"cookbook",
	"favourites",
	"maxTotalMinutes",
	"cursor",
	"limit",
];

export function checkRecipesQuery(
	name: string,
	params: unknown,
): string | null {
	if (!isObj(params)) return "params must be an object";
	switch (name) {
		case "recipes.search": {
			for (const k of Object.keys(params))
				if (!FILTER_KEYS.includes(k)) return `unknown parameter ${k}`;
			for (const k of ["text", "name"])
				if (!optStr(params[k], RECIPES_LIMITS.searchText))
					return `${k} is too long`;
			for (const k of ["category", "tag", "tool", "cookbook", "cursor"])
				if (params[k] !== undefined && !isId(params[k]))
					return `${k} must be an id`;
			if (
				params.favourites !== undefined &&
				typeof params.favourites !== "boolean"
			)
				return "favourites must be a flag";
			if (
				params.maxTotalMinutes !== undefined &&
				!(isNum(params.maxTotalMinutes) && params.maxTotalMinutes > 0)
			)
				return "maxTotalMinutes must be positive";
			if (
				params.limit !== undefined &&
				!(
					Number.isInteger(params.limit) &&
					(params.limit as number) >= 1 &&
					(params.limit as number) <= RECIPES_LIMITS.pageSize
				)
			)
				return `limit must be 1 to ${RECIPES_LIMITS.pageSize}`;
			return null;
		}
		case "recipes.get":
			return isId(params.recipe) && Object.keys(params).length === 1
				? null
				: "needs recipe";
		case "recipes.showing":
			return isId(params.recipe) &&
				isId(params.step) &&
				Object.keys(params).length === 2
				? null
				: "needs recipe and step";
		case "recipes.plan": {
			if (!isDate(params.start) || !isDate(params.end))
				return "needs start and end dates";
			if (params.end < params.start) return "end must not be before start";
			const days =
				(Date.parse(params.end) - Date.parse(params.start)) / 86_400_000;
			return days <= RECIPES_LIMITS.planDays
				? null
				: `at most ${RECIPES_LIMITS.planDays} days`;
		}
		case "recipes.recent":
			return Object.keys(params).length === 0 ? null : "takes no parameters";
		default:
			return `unknown query ${name}`;
	}
}

/**
 * Check a provider's query result against its spec (ADR-041): the problem that refuses it, or
 * null. Invalid optional values are not problems: the core drops them.
 */
export function checkRecipesResult(
	name: string,
	result: unknown,
): string | null {
	return checkNamed(
		RECIPES_RESULT_SPECS,
		name,
		result,
		`unknown query ${name}`,
	);
}

// ---- Id and media ref mapping (ADR-019, ADR-020) --------------------------------------------

function mapSummaryImage<T extends { image?: RecipeImageRefs }>(
	r: T,
	fn: MapString,
): T {
	return r.image
		? {
				...r,
				image: {
					small: fn(r.image.small),
					screen: fn(r.image.screen),
					full: fn(r.image.full),
				},
			}
		: r;
}
const mapSummaryId = <T extends { id: string }>(r: T, fn: MapString): T => ({
	...r,
	id: fn(r.id),
});
function mapEntry(
	e: PlanEntry,
	ids: MapString | null,
	refs: MapString | null,
): PlanEntry {
	let next = ids ? { ...e, id: ids(e.id) } : { ...e };
	if (next.recipe)
		next = {
			...next,
			recipe: ids
				? mapSummaryId(next.recipe, ids)
				: mapSummaryImage(next.recipe, refs!),
		};
	return next;
}
const mapOrganisers = (list: Organiser[], fn: MapString) =>
	list.map((o) => ({ ...o, id: fn(o.id) }));

export function mapRecipesIds(
	where: "state" | "params" | "result",
	query: string,
	value: unknown,
	fn: MapString,
): unknown {
	if (!isObj(value)) return value;
	if (where === "state") {
		const s = value as unknown as RecipesState;
		return {
			...s,
			organisers: {
				categories: mapOrganisers(s.organisers.categories, fn),
				tags: mapOrganisers(s.organisers.tags, fn),
				tools: mapOrganisers(s.organisers.tools, fn),
				cookbooks: mapOrganisers(s.organisers.cookbooks, fn),
			},
			today: s.today.map((e) => mapEntry(e, fn, null)),
		};
	}
	if (where === "params") {
		const p = { ...value };
		for (const k of ["recipe", "category", "tag", "tool", "cookbook", "cursor"])
			if (isStr(p[k])) p[k] = fn(p[k]);
		return p;
	}
	switch (query) {
		case "recipes.search": {
			const r = value as RecipesQueries["recipes.search"]["result"];
			return {
				...r,
				items: r.items.map((i) => mapSummaryId(i, fn)),
				...(r.next !== undefined ? { next: fn(r.next) } : {}),
			};
		}
		case "recipes.get":
			return mapSummaryId(value as unknown as Recipe, fn);
		case "recipes.plan":
			return {
				entries: (value.entries as PlanEntry[]).map((e) =>
					mapEntry(e, fn, null),
				),
			};
		case "recipes.recent":
			return {
				made: (value.made as RecipeSummary[]).map((r) => mapSummaryId(r, fn)),
				added: (value.added as RecipeSummary[]).map((r) => mapSummaryId(r, fn)),
			};
		default:
			return value;
	}
}

export function mapRecipesRefs(
	where: string,
	value: unknown,
	fn: MapString,
): unknown {
	if (!isObj(value)) return value;
	switch (where) {
		case "state": {
			const s = value as unknown as RecipesState;
			return { ...s, today: s.today.map((e) => mapEntry(e, null, fn)) };
		}
		case "recipes.search": {
			const r = value as RecipesQueries["recipes.search"]["result"];
			return { ...r, items: r.items.map((i) => mapSummaryImage(i, fn)) };
		}
		case "recipes.get":
			return mapSummaryImage(value as unknown as Recipe, fn);
		case "recipes.plan":
			return {
				entries: (value.entries as PlanEntry[]).map((e) =>
					mapEntry(e, null, fn),
				),
			};
		case "recipes.recent":
			return {
				made: (value.made as RecipeSummary[]).map((r) =>
					mapSummaryImage(r, fn),
				),
				added: (value.added as RecipeSummary[]).map((r) =>
					mapSummaryImage(r, fn),
				),
			};
		default:
			return value;
	}
}

// ---- What a consumer shows, and has read aloud ----------------------------------------------

/**
 * Of the recipes that a provider found for a name, those that someone may mean by it, in the order
 * found: the closest in name, or all of them when no name is close.
 */
export function recipesCalled<T extends { name: string }>(
	name: string,
	found: readonly T[],
): readonly T[] {
	const close = meantBy(name, found, (recipe) => recipe.name);
	return close.length ? close : found;
}

/** An ingredient's quantity at a scale, or null when it is not parsed and so not scaled. */
export function scaledQuantity(i: Ingredient, scale: number): number | null {
	return i.quantity === undefined || i.quantity === 0
		? null
		: i.quantity * scale;
}

const FRACTIONS: Array<[number, string]> = [
	[0.25, "¼"],
	[1 / 3, "⅓"],
	[0.5, "½"],
	[2 / 3, "⅔"],
	[0.75, "¾"],
];

/** A quantity as a cook writes it: whole numbers and common fractions, else two decimals. */
export function formatQuantity(q: number, locale: string): string {
	const whole = Math.floor(q + 1e-9);
	const rest = q - whole;
	if (rest < 0.02) return new Intl.NumberFormat(locale).format(whole);
	if (q < 10) {
		const near = FRACTIONS.find(([v]) => Math.abs(rest - v) < 0.02);
		if (near)
			return whole
				? `${new Intl.NumberFormat(locale).format(whole)}${near[1]}`
				: near[1];
	}
	return new Intl.NumberFormat(locale, {
		maximumFractionDigits: q < 10 ? 2 : 0,
	}).format(q);
}

/** An ingredient's line at a scale. Unparsed ingredients are shown as written. */
export function ingredientLine(
	i: Ingredient,
	scale: number,
	locale: string,
): { text: string; scaled: boolean } {
	const quantity = scaledQuantity(i, scale);
	if (quantity === null || (!i.food && !i.unit))
		return { text: i.display, scaled: false };
	if (scale === 1) return { text: i.display, scaled: true };
	const parts = [formatQuantity(quantity, locale), i.unit, i.food].filter(
		Boolean,
	);
	return {
		text: i.note ? `${parts.join(" ")}, ${i.note}` : parts.join(" "),
		scaled: true,
	};
}

/** The ingredients a step uses, or every ingredient when no step of the recipe cites any. */
export function stepIngredients(
	recipe: Recipe,
	step: RecipeStep,
): Ingredient[] {
	const anyRefs = recipe.steps.some((s) => s.ingredients.length > 0);
	if (!anyRefs) return recipe.ingredients;
	const refs = new Set(step.ingredients);
	return recipe.ingredients.filter((i) => refs.has(i.ref));
}

/**
 * Where to resume: the step with the saved id, else the saved index (clamped). `changed` is true
 * when the recipe no longer matches what was saved.
 */
export function resumeStep(
	recipe: Recipe,
	stepId: string | undefined,
	stepIndex: number | undefined,
): { index: number; changed: boolean } {
	if (recipe.steps.length === 0)
		return { index: 0, changed: stepId !== undefined };
	if (stepId !== undefined) {
		const byId = recipe.steps.findIndex((s) => s.id === stepId);
		if (byId >= 0)
			return {
				index: byId,
				changed: stepIndex !== undefined && byId !== stepIndex,
			};
	}
	const index = Math.min(Math.max(stepIndex ?? 0, 0), recipe.steps.length - 1);
	return { index, changed: stepId !== undefined };
}

// ---- Projection (ADR-041) -------------------------------------------------------------------

const RECIPE_ID_MAX = 200;
const recipeId = () => id(RECIPE_ID_MAX);
const seconds = () => num({ min: 0 });

const recipeImage: Spec<RecipeImageRefs> = {
	small: ref(),
	screen: ref(),
	full: ref(),
};
export const RECIPE_SUMMARY_SPEC: Spec<RecipeSummary> = {
	id: recipeId(),
	name: text(300),
	description: opt(markdown(5000)),
	image: opt(recipeImage),
	totalSeconds: opt(seconds()),
	totalText: opt(text(100)),
};
const organiser: Spec<Organiser> = {
	id: recipeId(),
	name: text(),
	count: opt(count()),
};
const organisers = list(organiser, RECIPES_LIMITS.organisers);
const planEntry = refine<PlanEntry>(
	{
		id: recipeId(),
		date: date(),
		endDate: opt(date()),
		meal: oneOf(MEAL_TYPES),
		recipe: opt(RECIPE_SUMMARY_SPEC),
		title: opt(text(300)),
		text: opt(lines(5000)),
		scale: opt(num({ greaterThan: 0 })),
	},
	(e) =>
		e.recipe === undefined && e.title === undefined
			? "an entry without a recipe needs a title"
			: null,
);
const summaries = (max: number) => list(RECIPE_SUMMARY_SPEC, max);
const names = () => list(text(), RECIPES_LIMITS.names);

export const RECIPES_STATE_SPEC: Spec<RecipesState> = {
	version: exactly(RECIPES_SCHEMA_VERSION),
	features: {
		stepDurations: bool,
		favourites: bool,
		cookbooks: bool,
		tools: bool,
	},
	organisers: {
		categories: organisers,
		tags: organisers,
		tools: organisers,
		cookbooks: organisers,
	},
	today: list(planEntry, RECIPES_LIMITS.todayEntries),
	updatedAt: instant(),
};

export const RECIPES_RESULT_SPECS: ResultSpecs<RecipesQueries> = {
	"recipes.search": {
		items: summaries(RECIPES_LIMITS.pageSize),
		next: opt(cursor()),
		total: opt(count()),
	},
	"recipes.get": {
		...RECIPE_SUMMARY_SPEC,
		servings: opt(num({ min: 0 })),
		yield: opt(text(500)),
		prepSeconds: opt(seconds()),
		cookSeconds: opt(seconds()),
		prepText: opt(text(500)),
		cookText: opt(text(500)),
		categories: names(),
		tags: names(),
		tools: names(),
		ingredients: list(
			{
				ref: recipeId(),
				display: text(),
				quantity: opt(num({ min: 0 })),
				unit: opt(text()),
				food: opt(text()),
				note: opt(text()),
				section: opt(text()),
			},
			RECIPES_LIMITS.ingredients,
		),
		steps: list(
			{
				id: recipeId(),
				section: opt(text()),
				text: markdown(RECIPES_LIMITS.text),
				// Ingredient references within the recipe, not media refs.
				ingredients: list(recipeId(), RECIPES_LIMITS.ingredients),
				durationSeconds: opt(num({ greaterThan: 0 })),
			},
			RECIPES_LIMITS.steps,
		),
		notes: list(
			{ title: text(), text: markdown(RECIPES_LIMITS.text) },
			RECIPES_LIMITS.notes,
		),
		source: opt(text(500)),
		cachedAt: opt(instant()),
		gone: opt(bool),
	},
	"recipes.plan": { entries: list(planEntry, RECIPES_LIMITS.planEntries) },
	"recipes.recent": {
		made: summaries(RECIPES_LIMITS.recent),
		added: summaries(RECIPES_LIMITS.recent),
	},
	"recipes.showing": EMPTY,
};
