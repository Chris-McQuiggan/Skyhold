/**
 * Mealie responses to the provider-neutral `recipes` and `lists` shapes
 * (docs/plugins/mealie.md#mapping). Only the fields listed here are read; field names follow the
 * Mealie OpenAPI document (`test/fixtures/openapi-subset.json`).
 */
import type {
	Ingredient,
	ListGroup,
	ListItem,
	MealType,
	Organiser,
	PlanEntry,
	Recipe,
	RecipeImageRefs,
	RecipeStep,
	RecipeSummary,
	ShoppingList,
} from "@skyhold/sdk";
import { MEAL_TYPES } from "@skyhold/sdk";

// ---- Mealie shapes (subset) -----------------------------------------------------------------

export interface MRecipeSummary {
	id: string;
	slug?: string;
	name: string;
	image?: string | null;
	description?: string | null;
	totalTime?: string | null;
	prepTime?: string | null;
	performTime?: string | null;
	totalTimeSeconds?: number | null;
	prepTimeSeconds?: number | null;
	performTimeSeconds?: number | null;
	recipeServings?: number | null;
	recipeYieldQuantity?: number | null;
	recipeYield?: string | null;
	recipeCategory?: Array<{ id: string; name: string }> | null;
	tags?: Array<{ id: string; name: string }> | null;
	tools?: Array<{ id: string; name: string }> | null;
	orgURL?: string | null;
}

export interface MUnit {
	name: string;
	pluralName?: string | null;
	abbreviation?: string | null;
	pluralAbbreviation?: string | null;
	useAbbreviation?: boolean;
}

export interface MIngredient {
	quantity?: number | null;
	unit?: MUnit | null;
	food?: { name: string; pluralName?: string | null } | null;
	note?: string | null;
	display?: string | null;
	title?: string | null;
	originalText?: string | null;
	referenceId?: string | null;
}

export interface MStep {
	id?: string | null;
	title?: string | null;
	text: string;
	ingredientReferences?: Array<{ referenceId?: string | null }> | null;
	durationSeconds?: number | null;
}

export interface MRecipe extends MRecipeSummary {
	recipeIngredient?: MIngredient[] | null;
	recipeInstructions?: MStep[] | null;
	notes?: Array<{ title: string; text: string }> | null;
}

export interface MPlanEntry {
	id: number;
	date: string;
	endDate?: string | null;
	entryType: string;
	title?: string | null;
	text?: string | null;
	recipeId?: string | null;
	recipeScale?: number | null;
	recipe?: MRecipeSummary | null;
}

export interface MPage<T> {
	page: number;
	per_page: number;
	total: number;
	total_pages: number;
	items: T[];
}

export interface MLabel {
	id: string;
	name: string;
}

export interface MShoppingItem {
	id: string;
	shoppingListId: string;
	display?: string | null;
	note?: string | null;
	checked: boolean;
	position: number;
	labelId?: string | null;
	label?: MLabel | null;
	recipeReferences?: Array<{ recipeId: string }> | null;
	[field: string]: unknown;
}

export interface MShoppingList {
	id: string;
	name?: string | null;
	householdId?: string;
	listItems: MShoppingItem[];
	labelSettings?: Array<{
		labelId: string;
		position: number;
		label: MLabel;
	}> | null;
	recipeReferences?: Array<{
		recipeId: string;
		recipe?: { name: string } | null;
	}> | null;
}

// ---- Mapping --------------------------------------------------------------------------------

const clip = (s: string | null | undefined, max: number) => {
	const t = s?.trim();
	return t ? t.slice(0, max) : undefined;
};
const positive = (n: number | null | undefined) =>
	typeof n === "number" && Number.isFinite(n) && n > 0 ? n : undefined;

export const IMAGE_FILES = {
	small: "tiny-original.webp",
	screen: "min-original.webp",
	full: "original.webp",
} as const;
export type ImageSize = keyof typeof IMAGE_FILES;

const imageRefs = (recipeId: string): RecipeImageRefs => ({
	small: `${recipeId}:small`,
	screen: `${recipeId}:screen`,
	full: `${recipeId}:full`,
});

/** `<recipeId>:<size>` back to its parts; null for anything this plugin did not issue. */
export function parseImageRef(
	ref: string,
): { recipeId: string; size: ImageSize } | null {
	const m = /^([0-9a-fA-F-]{8,64}):(small|screen|full)$/.exec(ref);
	return m ? { recipeId: m[1]!, size: m[2] as ImageSize } : null;
}

export function recipeSummary(r: MRecipeSummary): RecipeSummary {
	const totalSeconds = positive(r.totalTimeSeconds);
	const description = clip(r.description, 5000);
	const totalText = totalSeconds ? undefined : clip(r.totalTime, 100);
	return {
		id: r.id,
		name: clip(r.name, 300) ?? "",
		...(description ? { description } : {}),
		...(r.image ? { image: imageRefs(r.id) } : {}),
		...(totalSeconds ? { totalSeconds } : {}),
		...(totalText ? { totalText } : {}),
	};
}

function unitName(u: MUnit, plural: boolean): string {
	if (u.useAbbreviation && u.abbreviation)
		return (plural && u.pluralAbbreviation) || u.abbreviation;
	return (plural && u.pluralName) || u.name;
}

export function ingredients(list: MIngredient[]): Ingredient[] {
	let section: string | undefined;
	return list.slice(0, 200).map((i, index) => {
		const title = clip(i.title, 200);
		if (title) section = title;
		const quantity = positive(i.quantity);
		// Only a parsed ingredient (with a food or unit) scales; a bare number is part of its text.
		const parsed = quantity !== undefined && (!!i.food || !!i.unit);
		const display =
			clip(i.display, 1000) ??
			clip(i.note, 1000) ??
			clip(i.originalText, 1000) ??
			"";
		const note = clip(i.note, 1000);
		const plural = (quantity ?? 1) > 1;
		return {
			ref: clip(i.referenceId, 200) ?? `i${index}`,
			display,
			...(parsed ? { quantity } : {}),
			...(parsed && i.unit ? { unit: unitName(i.unit, plural) } : {}),
			...(parsed && i.food
				? { food: (plural && i.food.pluralName) || i.food.name }
				: {}),
			...(parsed && note ? { note } : {}),
			...(section ? { section } : {}),
		};
	});
}

export function steps(list: MStep[]): RecipeStep[] {
	return list.slice(0, 100).map((s, index) => {
		const section = clip(s.title, 200);
		const duration = positive(s.durationSeconds);
		return {
			id: clip(s.id, 200) ?? `s${index}`,
			...(section ? { section } : {}),
			text: (s.text ?? "").slice(0, 20_000),
			ingredients: (s.ingredientReferences ?? [])
				.map((r) => r.referenceId)
				.filter((r): r is string => typeof r === "string" && r.length > 0),
			...(duration ? { durationSeconds: Math.round(duration) } : {}),
		};
	});
}

export function recipe(r: MRecipe): Recipe {
	const servings = positive(r.recipeServings);
	const prepSeconds = positive(r.prepTimeSeconds);
	const cookSeconds = positive(r.performTimeSeconds);
	const yieldText =
		clip(r.recipeYield, 200) ??
		(positive(r.recipeYieldQuantity) && !servings
			? String(r.recipeYieldQuantity)
			: undefined);
	const prepText = prepSeconds ? undefined : clip(r.prepTime, 100);
	const cookText = cookSeconds ? undefined : clip(r.performTime, 100);
	const source = clip(r.orgURL, 500);
	return {
		...recipeSummary(r),
		...(servings ? { servings } : {}),
		...(yieldText ? { yield: yieldText } : {}),
		...(prepSeconds ? { prepSeconds } : {}),
		...(cookSeconds ? { cookSeconds } : {}),
		...(prepText ? { prepText } : {}),
		...(cookText ? { cookText } : {}),
		categories: (r.recipeCategory ?? []).map((c) => c.name),
		tags: (r.tags ?? []).map((c) => c.name),
		tools: (r.tools ?? []).map((c) => c.name),
		ingredients: ingredients(r.recipeIngredient ?? []),
		steps: steps(r.recipeInstructions ?? []),
		notes: (r.notes ?? [])
			.slice(0, 20)
			.map((n) => ({ title: n.title ?? "", text: n.text ?? "" })),
		...(source ? { source } : {}),
	};
}

export function planEntry(e: MPlanEntry): PlanEntry | null {
	if (!MEAL_TYPES.includes(e.entryType as MealType)) return null;
	const endDate = e.endDate && e.endDate !== e.date ? e.endDate : undefined;
	const title = clip(e.title, 300);
	const text = clip(e.text, 5000);
	const scale = positive(e.recipeScale);
	return {
		id: String(e.id),
		date: e.date,
		...(endDate ? { endDate } : {}),
		meal: e.entryType as MealType,
		...(e.recipe ? { recipe: recipeSummary(e.recipe) } : {}),
		...(title || !e.recipe ? { title: title ?? "" } : {}),
		...(text ? { text } : {}),
		...(scale && scale !== 1 ? { scale } : {}),
	};
}

export function organisers(
	list: Array<{ id: string; name: string; recipeCount?: number | null }>,
): Organiser[] {
	return list.slice(0, 500).map((o) => ({
		id: o.id,
		name: clip(o.name, 200) ?? "",
		...(typeof o.recipeCount === "number" ? { count: o.recipeCount } : {}),
	}));
}

/** A shopping list, grouped by label in the list's label order (Mealie's own order). */
export function shoppingList(l: MShoppingList): ShoppingList {
	const groups = new Map<string, ListGroup>();
	for (const s of l.labelSettings ?? [])
		groups.set(s.labelId, {
			id: s.labelId,
			name: clip(s.label?.name, 100) ?? "",
			order: s.position,
		});
	const recipeNames = new Map(
		(l.recipeReferences ?? [])
			.filter((r) => r.recipe?.name)
			.map((r) => [r.recipeId, r.recipe!.name]),
	);
	const items: ListItem[] = [];
	for (const i of l.listItems.slice(0, 500)) {
		const labelId = i.labelId ?? i.label?.id;
		if (labelId && !groups.has(labelId) && i.label)
			groups.set(labelId, { id: labelId, name: clip(i.label.name, 100) ?? "" });
		const sources = [
			...new Set(
				(i.recipeReferences ?? [])
					.map((r) => recipeNames.get(r.recipeId))
					.filter((n): n is string => !!n),
			),
		].slice(0, 10);
		items.push({
			id: i.id,
			text: clip(i.display, 1000) ?? clip(i.note, 1000) ?? "",
			checked: i.checked === true,
			position: Number(i.position) || 0,
			...(labelId && groups.has(labelId) ? { group: labelId } : {}),
			...(sources.length ? { sources } : {}),
		});
	}
	return {
		id: l.id,
		name: clip(l.name, 100) ?? "",
		kind: "shopping",
		groups: [...groups.values()].slice(0, 100),
		items,
	};
}
