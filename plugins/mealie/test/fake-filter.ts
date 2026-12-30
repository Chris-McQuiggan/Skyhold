/**
 * The part of Mealie's query filter language that the plugin uses, for the fake server: conditions
 * joined by AND and OR, in parentheses. As in Mealie, a condition on something that a recipe has
 * several of, such as its ingredients, is met when one of them meets it.
 */
import type { MRecipe } from "../src/mapping";

const plain = (text: string | null | undefined) =>
	(text ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const slug = (name: string) => plain(name).replace(/[^a-z0-9]+/g, "-");

type Value = string | number | null | undefined;
const VALUES: Record<string, (r: MRecipe) => Value[]> = {
	id: (r) => [r.id],
	totalTimeSeconds: (r) => [r.totalTimeSeconds],
	lastMade: () => ["2026-11-20T18:00:00"],
	nameNormalized: (r) => [plain(r.name)],
	descriptionNormalized: (r) => [plain(r.description)],
	"tags.slug": (r) => (r.tags ?? []).map((t) => slug(t.name)),
	"recipeCategory.slug": (r) =>
		(r.recipeCategory ?? []).map((c) => slug(c.name)),
	"recipeIngredient.noteNormalized": (r) =>
		(r.recipeIngredient ?? []).map((i) => plain(i.note)),
	"recipeIngredient.originalTextNormalized": (r) =>
		(r.recipeIngredient ?? []).map((i) => plain(i.originalText)),
	"recipeIngredient.food.nameNormalized": (r) =>
		(r.recipeIngredient ?? []).map((i) => plain(i.food?.name)),
	"recipeIngredient.food.pluralNameNormalized": (r) =>
		(r.recipeIngredient ?? []).map((i) => plain(i.food?.pluralName)),
};

type Test = (value: Value, operand: string) => boolean;
const like: Test = (value, operand) => {
	const parts = (JSON.parse(operand) as string)
		.split("%")
		.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
	return new RegExp(`^${parts.join(".*")}$`, "s").test(String(value ?? ""));
};
const TESTS: Record<string, Test> = {
	LIKE: like,
	"NOT LIKE": (value, operand) => !like(value, operand),
	IN: (value, operand) =>
		(JSON.parse(operand) as Value[]).includes(value as string),
	IS: (value) => value !== null && value !== undefined,
	">": (value, operand) => Number(value ?? NaN) > Number(operand),
	"<=": (value, operand) => Number(value ?? NaN) <= Number(operand),
};

export function meets(recipe: MRecipe, filter: string): boolean {
	const tokens =
		filter.match(/"[^"]*"|\[[^\]]*\]|[()]|NOT (?:LIKE|NULL)|[^\s()]+/g) ?? [];
	const take = () => tokens.shift()!;
	const joined = (word: string, part: () => boolean) => {
		const parts = [part()];
		while (tokens[0] === word) {
			take();
			parts.push(part());
		}
		return parts;
	};
	const either = (): boolean => joined("OR", both).some(Boolean);
	const both = (): boolean => joined("AND", one).every(Boolean);
	const one = (): boolean => {
		const first = take();
		if (first === "(") {
			const met = either();
			if (take() !== ")") throw new Error(`Unclosed: ${filter}`);
			return met;
		}
		const test = TESTS[take()];
		const values = VALUES[first];
		if (!test || !values) throw new Error(`Not understood: ${filter}`);
		const operand = take();
		return values(recipe).some((value) => test(value, operand));
	};
	const met = either();
	if (tokens.length) throw new Error(`Not understood: ${filter}`);
	return met;
}
