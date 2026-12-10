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
import {
	isNum,
	isObj,
	isStr,
	type MapString,
	type Obj,
	optImageRefs,
} from "./check";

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
	text?: string;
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
	isStr(v) && v.length > 0 && v.length <= 200;
const optStr = (v: unknown, max = 1000) =>
	v === undefined || (isStr(v) && v.length <= max);
const optNum = (v: unknown) => v === undefined || (isNum(v) && v >= 0);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (v: unknown): v is string => isStr(v) && DATE.test(v);

export function checkRecipeSummary(r: unknown): string | null {
	if (!isObj(r)) return "recipe must be an object";
	if (!isId(r.id)) return "recipe needs an id";
	if (!isStr(r.name) || r.name.length > 300) return "recipe needs a name";
	if (!optStr(r.description, 5000)) return "description must be text";
	if (!optImageRefs(r.image)) return "image needs small, screen and full refs";
	if (!optNum(r.totalSeconds)) return "totalSeconds must be a number";
	if (!optStr(r.totalText, 100)) return "totalText must be short text";
	return null;
}

function checkRecipe(r: unknown): string | null {
	const base = checkRecipeSummary(r);
	if (base) return base;
	const x = r as Obj;
	if (!optNum(x.servings) || !optNum(x.prepSeconds) || !optNum(x.cookSeconds))
		return "servings and times must be numbers";
	for (const k of ["yield", "prepText", "cookText", "source", "cachedAt"])
		if (!optStr(x[k], 500)) return `${k} must be text`;
	if (x.gone !== undefined && typeof x.gone !== "boolean")
		return "gone must be a flag";
	for (const k of ["categories", "tags", "tools"])
		if (!Array.isArray(x[k]) || !(x[k] as unknown[]).every(isStr))
			return `${k} must be a list of names`;
	if (
		!Array.isArray(x.ingredients) ||
		x.ingredients.length > RECIPES_LIMITS.ingredients
	)
		return `at most ${RECIPES_LIMITS.ingredients} ingredients`;
	for (const i of x.ingredients) {
		if (!isObj(i) || !isId(i.ref) || !isStr(i.display))
			return "ingredient needs a ref and display text";
		if (!optNum(i.quantity) || !optStr(i.unit) || !optStr(i.food))
			return "ingredient quantity, unit and food must be valid";
		if (!optStr(i.note) || !optStr(i.section))
			return "ingredient note and section must be text";
	}
	if (!Array.isArray(x.steps) || x.steps.length > RECIPES_LIMITS.steps)
		return `at most ${RECIPES_LIMITS.steps} steps`;
	for (const s of x.steps) {
		if (!isObj(s) || !isId(s.id) || !isStr(s.text))
			return "step needs an id and text";
		if (s.text.length > RECIPES_LIMITS.text) return "step text is too long";
		if (!optStr(s.section)) return "step section must be text";
		if (!Array.isArray(s.ingredients) || !s.ingredients.every(isStr))
			return "step ingredients must be refs";
		if (
			s.durationSeconds !== undefined &&
			!(isNum(s.durationSeconds) && s.durationSeconds > 0)
		)
			return "step duration must be positive";
	}
	if (
		!Array.isArray(x.notes) ||
		x.notes.length > RECIPES_LIMITS.notes ||
		!x.notes.every((n) => isObj(n) && isStr(n.title) && isStr(n.text))
	)
		return "notes need a title and text";
	return null;
}

function checkPlanEntry(e: unknown): string | null {
	if (!isObj(e)) return "plan entry must be an object";
	if (!isId(e.id)) return "plan entry needs an id";
	if (!isDate(e.date)) return "plan entry needs a date";
	if (e.endDate !== undefined && !isDate(e.endDate))
		return "endDate must be a date";
	if (!MEAL_TYPES.includes(e.meal as MealType)) return "unknown meal type";
	if (e.recipe !== undefined) {
		const p = checkRecipeSummary(e.recipe);
		if (p) return p;
	} else if (!isStr(e.title)) return "an entry without a recipe needs a title";
	if (!optStr(e.title, 300) || !optStr(e.text, 5000))
		return "title and text must be text";
	if (e.scale !== undefined && !(isNum(e.scale) && e.scale > 0))
		return "scale must be positive";
	return null;
}

function checkOrganisers(list: unknown): string | null {
	if (!Array.isArray(list) || list.length > RECIPES_LIMITS.organisers)
		return `at most ${RECIPES_LIMITS.organisers} organisers of each kind`;
	for (const o of list)
		if (!isObj(o) || !isId(o.id) || !isStr(o.name) || !optNum(o.count))
			return "organiser needs an id and a name";
	return null;
}

export function checkRecipesState(data: unknown): string | null {
	if (!isObj(data)) return "data must be an object";
	if (data.version !== RECIPES_SCHEMA_VERSION)
		return `version must be ${RECIPES_SCHEMA_VERSION}`;
	const f = data.features;
	if (
		!isObj(f) ||
		!["stepDurations", "favourites", "cookbooks", "tools"].every(
			(k) => typeof f[k] === "boolean",
		)
	)
		return "features must be flags";
	const o = data.organisers;
	if (!isObj(o)) return "needs organisers";
	for (const k of ["categories", "tags", "tools", "cookbooks"]) {
		const p = checkOrganisers(o[k]);
		if (p) return p;
	}
	if (
		!Array.isArray(data.today) ||
		data.today.length > RECIPES_LIMITS.todayEntries
	)
		return `today needs at most ${RECIPES_LIMITS.todayEntries} entries`;
	for (const e of data.today) {
		const p = checkPlanEntry(e);
		if (p) return p;
	}
	if (!isStr(data.updatedAt)) return "needs updatedAt";
	return null;
}

const FILTER_KEYS = [
	"text",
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
			if (!optStr(params.text, RECIPES_LIMITS.searchText))
				return "text is too long";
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

function checkSummaries(list: unknown, max: number): string | null {
	if (!Array.isArray(list) || list.length > max)
		return `at most ${max} recipes`;
	for (const r of list) {
		const p = checkRecipeSummary(r);
		if (p) return p;
	}
	return null;
}

export function checkRecipesResult(
	name: string,
	result: unknown,
): string | null {
	if (!isObj(result)) return "result must be an object";
	switch (name) {
		case "recipes.search":
			if (result.next !== undefined && !isId(result.next))
				return "next must be a cursor";
			if (!optNum(result.total)) return "total must be a number";
			return checkSummaries(result.items, RECIPES_LIMITS.pageSize);
		case "recipes.get":
			return checkRecipe(result);
		case "recipes.plan": {
			if (
				!Array.isArray(result.entries) ||
				result.entries.length > RECIPES_LIMITS.planEntries
			)
				return `at most ${RECIPES_LIMITS.planEntries} entries`;
			for (const e of result.entries) {
				const p = checkPlanEntry(e);
				if (p) return p;
			}
			return null;
		}
		case "recipes.recent":
			return (
				checkSummaries(result.made, RECIPES_LIMITS.recent) ??
				checkSummaries(result.added, RECIPES_LIMITS.recent)
			);
		case "recipes.showing":
			return null;
		default:
			return `unknown query ${name}`;
	}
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

// ---- Scaling (shared by consumers) ----------------------------------------------------------

/** An ingredient's quantity at a scale, or null when it is not parsed and so not scaled. */
export function scaledQuantity(i: Ingredient, scale: number): number | null {
	return i.quantity === undefined || i.quantity === 0
		? null
		: i.quantity * scale;
}
