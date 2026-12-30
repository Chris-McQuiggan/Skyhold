/**
 * Searching recipes (docs/plugins/mealie.md, "Searching"). Every word that was said or typed has to be
 * in a recipe, for one or several of a thing: in its name first, then in its description, its tags
 * and categories and what goes into it. Mealie's own search finds the recipes with any of the words
 * and only as they were written, so "leeks" would not find the leek pie; its query filter can look for
 * each word by itself.
 */
import {
	meantBy,
	RECIPES_LIMITS,
	stemOf,
	wordsOf,
	type RecipeFilter,
	type RecipeSummary,
} from "@skyhold/sdk";
import type { Connection } from "./connection";
import { recipeSummary, type MPage, type MRecipeSummary } from "./mapping";

export type SearchParams = RecipeFilter & { cursor?: string; limit?: number };
export interface Found {
	items: RecipeSummary[];
	next?: string;
	total?: number;
}

/**
 * How many words are looked up, and how many short ones among them. Each makes the request longer, a
 * short one most of all, and a proxy may refuse more than 8,000 characters.
 */
const MAX_WORDS = 4;
const MAX_SHORT = 2;
/** How many names are compared with what was said, when none has just the words. */
const MAX_COMPARED = 100;

// ---- What to look for, and where --------------------------------------------------------------

interface Word {
	/** Its letters that are the same for one and for several, and in "lasagne" and "lasagna". */
	stem: string;
	/** It has to be a word by itself, or with an "s". */
	short: boolean;
}

/**
 * A short word is often a part of others: "pea" is not looked for in peanuts, pears and peaches, nor
 * "tea" in teaspoons. A longer one may be a part, as in "cheesecake".
 */
function wordOf(word: string): Word {
	const stem = stemOf(word);
	return {
		stem: stem.replace(/(?<=.{5})[aeiou]$/, ""),
		short: stem.length <= 3 && word.replace(/s$/, "") === stem,
	};
}

function wordsFor(said: string): Word[] {
	const words = wordsOf(said).map(wordOf);
	const short = words.filter((word) => word.short).slice(0, MAX_SHORT);
	return words
		.filter((word) => !word.short || short.includes(word))
		.slice(0, MAX_WORDS);
}

/** Somewhere in a recipe. */
interface Place {
	attribute: string;
	/** What may stand before and after a short word; without, it is not looked for here. */
	short?: readonly [before: readonly string[], after: readonly string[]];
}
const NAME: Place = {
	attribute: "nameNormalized",
	short: [
		["", "% ", "%-"],
		["", " %", "-%"],
	],
};
const FILED: Place["short"] = [["", "%-"], [""]];
const OTHERS: readonly Place[] = [
	// It says too much for a short word, such as what goes well with the dish.
	{ attribute: "descriptionNormalized" },
	{ attribute: "tags.slug", short: FILED },
	{ attribute: "recipeCategory.slug", short: FILED },
	{
		attribute: "recipeIngredient.noteNormalized",
		short: [
			["", "% "],
			["", " %", ",%"],
		],
	},
	{
		attribute: "recipeIngredient.food.nameNormalized",
		short: [
			["", "% "],
			["", " %"],
		],
	},
	// What these have of a short word is in the two before them.
	{ attribute: "recipeIngredient.originalTextNormalized" },
	{ attribute: "recipeIngredient.food.pluralNameNormalized" },
];

const all = (conditions: string[]) => conditions.join(" AND ");
const any = (conditions: string[]) => `(${conditions.join(" OR ")})`;

function has(word: Word, { attribute, short: around = [[], []] }: Place) {
	const { stem, short } = word;
	const [before, after] = around;
	const looks = short
		? before.flatMap((b) =>
				after.flatMap((a) => [`${b}${stem}${a}`, `${b}${stem}s${a}`]),
			)
		: [`%${stem}%`];
	return looks.map((look) => `${attribute} LIKE "${look}"`);
}

/** Names with every word. */
const inName = (words: Word[]) => all(words.map((w) => any(has(w, NAME))));
/** Recipes that have every word somewhere, but not all of them in the name. */
const elsewhere = (words: Word[]) =>
	all([
		...words.map((w) => any([NAME, ...OTHERS].flatMap((at) => has(w, at)))),
		any(
			words.map(
				(w) => `(${all(has(w, NAME)).replaceAll(" LIKE ", " NOT LIKE ")})`,
			),
		),
	]);
/** Names that may be spelled a little differently: each word at least begins the same. */
const nearly = (words: Word[]) =>
	all(words.map((w) => `${NAME.attribute} LIKE "%${w.stem.slice(0, 3)}%"`));

// ---- Asking Mealie ------------------------------------------------------------------------------

interface Asked {
	page: number;
	perPage: number;
	/** What a recipe has to meet, beyond the filters that were asked for. */
	filter?: string;
	/** Mealie's own search. */
	search?: string;
}
type Ask = (
	asked: Asked,
) => Promise<{ items: RecipeSummary[]; more: boolean; total: number }>;

/** The conditions of the filters that were asked for; null when no recipe can meet them. */
async function conditions(
	conn: Connection,
	{ maxTotalMinutes, favourites }: RecipeFilter,
): Promise<string[] | null> {
	const out: string[] = [];
	if (maxTotalMinutes)
		out.push(
			`totalTimeSeconds > 0 AND totalTimeSeconds <= ${Math.round(maxTotalMinutes * 60)}`,
		);
	if (favourites) {
		const { ratings } = await conn.call("Reading favourites", (a) =>
			a.get<{ ratings: Array<{ recipeId: string; isFavorite: boolean }> }>(
				"/api/users/self/favorites",
			),
		);
		const ids = ratings.filter((r) => r.isFavorite).map((r) => r.recipeId);
		if (!ids.length) return null;
		out.push(`id IN [${ids.map((id) => JSON.stringify(id)).join(", ")}]`);
	}
	return out;
}

function asker(conn: Connection, params: SearchParams, common: string[]): Ask {
	const { category, tag, tool, cookbook } = params;
	return async ({ page, perPage, filter, search }) => {
		const queryFilter = all(filter ? [...common, filter] : common);
		const found = await conn.call("Searching recipes", (a) =>
			a.get<MPage<MRecipeSummary>>("/api/recipes", {
				page,
				perPage,
				orderBy: "name",
				orderDirection: "asc",
				search,
				categories: category ? [category] : undefined,
				tags: tag ? [tag] : undefined,
				tools: tool ? [tool] : undefined,
				cookbook,
				households: conn.households(),
				queryFilter: queryFilter || undefined,
			}),
		);
		return {
			items: found.items.map(recipeSummary),
			more: found.page < found.total_pages,
			total: found.total,
		};
	};
}

// ---- The search -----------------------------------------------------------------------------------

export async function searchRecipes(
	conn: Connection,
	params: SearchParams,
): Promise<Found> {
	const { text, name, cursor, limit = 24 } = params;
	const common = await conditions(conn, params);
	if (!common) return { items: [], total: 0 };
	const ask = asker(conn, params, common);
	const said = (name ?? text ?? "").trim();
	const words = wordsFor(said);
	const page = Math.max(1, Number(cursor ?? 1) || 1);
	// Mealie keeps names and texts in Latin letters without accents to look words up in. Anything else
	// is left to its own search.
	if (words.length && words.every(({ stem }) => /^[a-z0-9]+$/.test(stem))) {
		const lookup = new Lookup(ask, said, words, limit);
		return name === undefined
			? lookup.anywhere(cursor, page)
			: lookup.byName(page);
	}
	const found = await ask({ page, perPage: limit, search: said || undefined });
	return {
		items: name === undefined ? found.items : called(said, found.items),
		total: found.total,
		...(found.more ? { next: String(page + 1) } : {}),
	};
}

const called = (said: string, recipes: RecipeSummary[]) =>
	meantBy(said, recipes, (recipe) => recipe.name);

/** A search for words that can be looked up one by one. */
class Lookup {
	constructor(
		private readonly ask: Ask,
		private readonly said: string,
		private readonly words: Word[],
		private readonly limit: number,
	) {}

	/** Those with every word in the name, else those with words much like them. */
	async byName(page: number): Promise<Found> {
		const { items, more } = await this.names(page);
		if (!items.length && page === 1)
			return { items: (await this.near()).slice(0, this.limit) };
		return { items, ...(more ? { next: String(page + 1) } : {}) };
	}

	/**
	 * The same, and after them the others that have every word somewhere. These go on in what is left
	 * of the last page of names or, when that is little, on the next page. Their cursor has the length
	 * of their pages.
	 */
	async anywhere(cursor: string | undefined, page: number): Promise<Found> {
		const { limit } = this;
		const others = /^others:(\d+):(\d+)$/.exec(cursor ?? "");
		if (others)
			return this.others(
				Number(others[1]),
				Math.min(Number(others[2]), RECIPES_LIMITS.pageSize),
			);
		const named = await this.names(page);
		if (named.more) return { items: named.items, next: String(page + 1) };
		const items =
			named.items.length || page > 1
				? named.items
				: (await this.near()).slice(0, Math.ceil(limit / 2));
		const room = limit - items.length;
		if (room * 2 < limit) {
			const next = room ? await this.others(1, limit) : undefined;
			return next?.items.length === 0
				? { items }
				: { items, next: `others:1:${limit}` };
		}
		const { items: more, next } = await this.others(1, room);
		const listed = new Set(items.map((recipe) => recipe.id));
		return {
			items: [...items, ...more.filter((recipe) => !listed.has(recipe.id))],
			...(next ? { next } : {}),
		};
	}

	private names(page: number) {
		return this.ask({
			page,
			perPage: this.limit,
			filter: inName(this.words),
		});
	}

	private async near(): Promise<RecipeSummary[]> {
		const { items } = await this.ask({
			page: 1,
			perPage: MAX_COMPARED,
			filter: nearly(this.words),
		});
		return called(this.said, items);
	}

	private async others(page: number, perPage: number): Promise<Found> {
		const { items, more } = await this.ask({
			page,
			perPage,
			filter: elsewhere(this.words),
		});
		return {
			items,
			...(more ? { next: `others:${page + 1}:${perPage}` } : {}),
		};
	}
}
