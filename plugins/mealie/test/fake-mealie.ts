/**
 * A fake Mealie server for tests: a `fetch` that answers the endpoints the plugin uses from
 * in-memory data shaped like Mealie 3.31 responses (checked against
 * `fixtures/openapi-subset.json`). No real tokens or personal recipes.
 */
import type {
	MPlanEntry,
	MRecipe,
	MShoppingItem,
	MShoppingList,
} from "../src/mapping";
import { meets } from "./fake-filter";

export const TOKEN = "test-token-not-real";

/** A real 1 x 1 PNG, so a browser can decode recipe images. */
const PNG = Uint8Array.from(
	atob(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
	),
	(c) => c.charCodeAt(0),
);
export const BASE = "http://mealie.test";

const R1 = "6f2b1d6e-0000-4000-8000-000000000001";
const R2 = "6f2b1d6e-0000-4000-8000-000000000002";
const HOUSEHOLD = "hh-1";

const summaryFields = {
	userId: "u1",
	householdId: HOUSEHOLD,
	groupId: "g1",
	recipeYieldQuantity: 0,
	rating: null,
	dateAdded: "2026-10-01",
	dateUpdated: "2026-11-01T10:00:00",
	createdAt: "2026-10-01T10:00:00",
	updatedAt: "2026-11-01T10:00:00",
};

export function fixtures() {
	const pie: MRecipe = {
		...summaryFields,
		id: R1,
		slug: "chicken-and-leek-pie",
		name: "Chicken and leek pie",
		image: "abc",
		description: "A winter favourite.",
		recipeServings: 4,
		recipeYield: "",
		totalTime: "1 hour 20 minutes",
		prepTime: null,
		performTime: null,
		totalTimeSeconds: 4800,
		prepTimeSeconds: 1200,
		performTimeSeconds: 3600,
		recipeCategory: [{ id: "c1", name: "Dinner" }],
		tags: [{ id: "t1", name: "Pies" }],
		tools: [],
		orgURL: "https://example.org/pie",
		recipeIngredient: [
			{
				title: "For the filling",
				quantity: 2,
				unit: {
					name: "tablespoon",
					abbreviation: "tbsp",
					useAbbreviation: true,
				},
				food: { name: "plain flour" },
				note: "",
				display: "2 tbsp plain flour",
				referenceId: "ing-flour",
			},
			{
				quantity: 300,
				unit: { name: "millilitre", abbreviation: "ml", useAbbreviation: true },
				food: { name: "chicken stock" },
				note: "hot",
				display: "300 ml chicken stock, hot",
				referenceId: "ing-stock",
			},
			{
				quantity: 0,
				unit: null,
				food: null,
				note: "Salt and pepper",
				display: "Salt and pepper",
				referenceId: "ing-salt",
			},
		],
		recipeInstructions: [
			{
				id: "step-1",
				title: "",
				text: "Soften the leeks in butter for 8 minutes.",
				ingredientReferences: [],
			},
			{
				id: "step-2",
				title: "",
				text: "Stir in the flour, then the stock.",
				ingredientReferences: [
					{ referenceId: "ing-flour" },
					{ referenceId: "ing-stock" },
				],
				durationSeconds: 720,
			},
			{
				id: "step-3",
				title: "To finish",
				text: "Bake for 10–12 minutes, then rest for 5 minutes.",
				ingredientReferences: [],
			},
		],
		notes: [{ title: "Freezing", text: "Freezes well before baking." }],
	};
	const soup: MRecipe = {
		...summaryFields,
		id: R2,
		slug: "lentil-soup",
		name: "Lentil soup",
		image: null,
		description: null,
		recipeServings: 0,
		recipeYield: null,
		totalTime: "about an hour",
		totalTimeSeconds: null,
		prepTimeSeconds: null,
		performTimeSeconds: null,
		recipeCategory: [],
		tags: [],
		tools: [],
		recipeIngredient: [],
		recipeInstructions: [],
		notes: [],
	};
	const plan: MPlanEntry[] = [
		{
			id: 11,
			date: "2026-11-23",
			endDate: null,
			entryType: "dinner",
			title: "",
			text: "",
			recipeId: R1,
			recipeScale: 1.5,
			recipe: pie,
		},
		{
			id: 12,
			date: "2026-11-23",
			endDate: null,
			entryType: "lunch",
			title: "Leftovers",
			text: "",
			recipeId: null,
			recipeScale: 1,
			recipe: null,
		},
		{
			id: 13,
			date: "2026-11-23",
			endDate: "2026-11-29",
			entryType: "snack",
			title: "Fruit bowl",
			text: "All week",
			recipeId: null,
			recipeScale: 1,
			recipe: null,
		},
	];
	const item = (
		id: string,
		display: string,
		position: number,
		extra: Partial<MShoppingItem> = {},
	): MShoppingItem => ({
		id,
		shoppingListId: "list-1",
		display,
		note: display,
		checked: false,
		position,
		quantity: 1,
		unit: null,
		food: null,
		foodId: null,
		unitId: null,
		labelId: null,
		label: null,
		extras: {},
		groupId: "g1",
		householdId: HOUSEHOLD,
		recipeReferences: [],
		createdAt: null,
		updatedAt: null,
		...extra,
	});
	const list: MShoppingList = {
		id: "list-1",
		name: "Weekly shop",
		householdId: HOUSEHOLD,
		labelSettings: [
			{
				labelId: "lab-dairy",
				position: 1,
				label: { id: "lab-dairy", name: "Dairy" },
			},
			{
				labelId: "lab-veg",
				position: 0,
				label: { id: "lab-veg", name: "Vegetables" },
			},
		],
		recipeReferences: [
			{ recipeId: R1, recipe: { name: "Chicken and leek pie" } },
		],
		listItems: [
			item("it-1", "2 leeks", 0, {
				labelId: "lab-veg",
				label: { id: "lab-veg", name: "Vegetables" },
				recipeReferences: [{ recipeId: R1 }],
			}),
			item("it-2", "Milk", 1, {
				labelId: "lab-dairy",
				label: { id: "lab-dairy", name: "Dairy" },
			}),
			item("it-3", "Bin bags", 2, { checked: true }),
		],
	};
	return { recipes: [pie, soup], plan, lists: [list], R1, R2 };
}

export interface FakeMealie {
	fetch: typeof fetch;
	data: ReturnType<typeof fixtures>;
	version: string;
	/** Every request as `METHOD path?query`, and bodies of writes. */
	requests: string[];
	bodies: unknown[];
	/** Answer every request with a network error. */
	offline: boolean;
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
const page = <T>(items: T[], number = 1, perPage = items.length) => ({
	page: number,
	per_page: perPage,
	total: items.length,
	total_pages: Math.ceil(items.length / perPage) || 1,
	items: items.slice((number - 1) * perPage, number * perPage),
	next: null,
	previous: null,
});

export function fakeMealie(): FakeMealie {
	const fake: FakeMealie = {
		data: fixtures(),
		version: "v3.31.0",
		requests: [],
		bodies: [],
		offline: false,
		fetch: (async (input: string | URL, init?: RequestInit) => {
			const url = new URL(String(input));
			const method = init?.method ?? "GET";
			fake.requests.push(`${method} ${url.pathname}${url.search}`);
			if (fake.offline) throw new TypeError("fetch failed");
			const auth = (init?.headers as Record<string, string>)?.Authorization;
			if (auth !== `Bearer ${TOKEN}`)
				return json({ detail: "Unauthorized" }, 401);
			const body = init?.body ? JSON.parse(String(init.body)) : undefined;
			if (body !== undefined) fake.bodies.push(body);
			const path = url.pathname;
			const { recipes, plan, lists } = fake.data;
			const items = lists.flatMap((l) => l.listItems);
			let m: RegExpExecArray | null;
			if (path === "/api/app/about")
				return json({ version: fake.version, production: true });
			if (path === "/api/users/self")
				return json({ id: "u1", householdId: HOUSEHOLD, groupSlug: "home" });
			if (path === "/api/users/self/favorites")
				return json({
					ratings: [
						{ recipeId: recipes[1]!.id, rating: null, isFavorite: true },
					],
				});
			if (path === "/api/organizers/categories")
				return json(
					page([
						{
							id: "c1",
							name: "Dinner",
							slug: "dinner",
							recipeCount: 1,
							groupId: "g1",
						},
					]),
				);
			if (path === "/api/organizers/tags" || path === "/api/organizers/tools")
				return json(page([]));
			if (path === "/api/households/cookbooks")
				return json(
					page([{ id: "cb1", name: "Weeknights", slug: "weeknights" }]),
				);
			if (path === "/api/households/mealplans") return json(page(plan));
			if (path === "/api/recipes" && method === "GET") {
				const asked = (name: string) => url.searchParams.get(name) ?? "";
				const text = asked("search").toLowerCase();
				const filter = asked("queryFilter");
				const found = recipes
					.filter((r) => r.name.toLowerCase().includes(text))
					.filter((r) => !filter || meets(r, filter));
				if (asked("orderBy") === "name")
					found.sort((a, b) => a.name.localeCompare(b.name));
				return json(
					page(found, Number(asked("page")), Number(asked("perPage"))),
				);
			}
			if ((m = /^\/api\/recipes\/([^/]+)$/.exec(path))) {
				const r = recipes.find((x) => x.id === m![1] || x.slug === m![1]);
				return r ? json(r) : json({ detail: "Not found" }, 404);
			}
			if ((m = /^\/api\/media\/recipes\/([^/]+)\/images\/([^/]+)$/.exec(path)))
				return new Response(PNG, { headers: { "content-type": "image/png" } });
			if (path === "/api/households/shopping/lists")
				return json(page(lists.map(({ listItems: _, ...l }) => l)));
			if ((m = /^\/api\/households\/shopping\/lists\/([^/]+)$/.exec(path))) {
				const l = lists.find((x) => x.id === m![1]);
				return l ? json(l) : json({}, 404);
			}
			if (
				(m = /^\/api\/households\/shopping\/lists\/([^/]+)\/recipe$/.exec(path))
			)
				return json(lists[0]);
			if (path === "/api/households/shopping/items" && method === "POST") {
				const l = lists.find((x) => x.id === body.shoppingListId)!;
				l.listItems.push({
					id: `it-${l.listItems.length + 10}`,
					shoppingListId: l.id,
					display: body.note,
					note: body.note,
					checked: false,
					position: body.position,
				});
				return json(
					{ createdItems: [], updatedItems: [], deletedItems: [] },
					201,
				);
			}
			if ((m = /^\/api\/households\/shopping\/items\/([^/]+)$/.exec(path))) {
				const i = items.find((x) => x.id === m![1]);
				if (!i) return json({}, 404);
				if (method === "GET") return json(i);
				if (method === "PUT") {
					Object.assign(i, body);
					return json({
						createdItems: [],
						updatedItems: [i],
						deletedItems: [],
					});
				}
				if (method === "DELETE") {
					for (const l of lists)
						l.listItems = l.listItems.filter((x) => x.id !== i.id);
					return json({ message: "ok" });
				}
			}
			return json({ detail: `No fake for ${method} ${path}` }, 404);
		}) as typeof fetch,
	};
	return fake;
}
