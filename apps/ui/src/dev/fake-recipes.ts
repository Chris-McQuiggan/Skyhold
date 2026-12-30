/**
 * A fake `recipes` provider for the browser development harness and UI tests: two recipes,
 * today's dinner, and timer offers for steps with a duration. No images.
 */
import {
	stemOf,
	wordsOf,
	type PlanEntry,
	type PluginDefinition,
	type Recipe,
	type RecipeFilter,
	type RecipeSummary,
	type RecipesState,
} from "@skyhold/sdk";

const PIE: Recipe = {
	id: "pie",
	name: "Chicken and leek pie",
	description: "A *winter* favourite.",
	totalSeconds: 4800,
	servings: 4,
	prepSeconds: 1200,
	cookSeconds: 3600,
	categories: ["Dinner"],
	tags: ["Pies"],
	tools: [],
	ingredients: [
		{
			ref: "leeks",
			display: "2 leeks, sliced",
			quantity: 2,
			food: "leeks",
			note: "sliced",
			section: "For the filling",
		},
		{
			ref: "flour",
			display: "2 tbsp plain flour",
			quantity: 2,
			unit: "tbsp",
			food: "plain flour",
			section: "For the filling",
		},
		{
			ref: "stock",
			display: "300 ml chicken stock",
			quantity: 300,
			unit: "ml",
			food: "chicken stock",
			section: "For the filling",
		},
		{ ref: "pastry", display: "1 sheet of puff pastry", section: "To finish" },
	],
	steps: [
		{
			id: "s1",
			text: "Soften the leeks in butter.",
			ingredients: ["leeks"],
			durationSeconds: 480,
		},
		{
			id: "s2",
			text: "Stir in the flour, then the stock.\n\n- Keep stirring\n- Let it thicken",
			ingredients: ["flour", "stock"],
		},
		{
			id: "s3",
			section: "To finish",
			text: "Top with pastry and bake for 25 minutes, then rest for 5 minutes.",
			ingredients: ["pastry"],
		},
	],
	notes: [{ title: "Freezing", text: "Freezes well before baking." }],
};
const SOUP: Recipe = {
	id: "soup",
	name: "Lentil soup",
	totalText: "about an hour",
	categories: [],
	tags: [],
	tools: [],
	ingredients: [
		{
			ref: "l",
			display: "200 g red lentils",
			quantity: 200,
			unit: "g",
			food: "red lentils",
		},
	],
	steps: [{ id: "a", text: "Simmer everything together.", ingredients: [] }],
	notes: [],
};
const ALL = [PIE, SOUP];
const summary = ({
	id,
	name,
	description,
	totalSeconds,
	totalText,
}: Recipe): RecipeSummary => ({
	id,
	name,
	...(description ? { description } : {}),
	...(totalSeconds ? { totalSeconds } : {}),
	...(totalText ? { totalText } : {}),
});

export function fakeRecipesPlugin(
	options: { today?: string } = {},
): PluginDefinition {
	const today = options.today ?? Temporal.Now.plainDateISO().toString();
	const plan: PlanEntry[] = [
		{ id: "p1", date: today, meal: "dinner", recipe: summary(PIE) },
		{ id: "p2", date: today, meal: "lunch", title: "Leftovers" },
	];
	return {
		pluginId: "dev-recipes",
		version: "0.0.0",
		provides: ["recipes"],
		queries: {
			"recipes.search": (p) => {
				const { name, text } = p as RecipeFilter;
				const words = wordsOf(name ?? text ?? "").map(stemOf);
				return {
					items: ALL.filter((r) =>
						words.every((w) => r.name.toLowerCase().includes(w)),
					).map(summary),
				};
			},
			"recipes.get": (p) => {
				const r = ALL.find((x) => x.id === (p as { recipe: string }).recipe);
				if (!r) throw new Error("not found");
				return r;
			},
			"recipes.plan": () => ({ entries: plan }),
			"recipes.recent": () => ({
				made: [summary(SOUP)],
				added: ALL.map(summary),
			}),
			"recipes.showing": (p, ctx) => {
				const { recipe, step } = p as { recipe: string; step: string };
				const r = ALL.find((x) => x.id === recipe);
				const i = r?.steps.findIndex((s) => s.id === step) ?? -1;
				const s = r?.steps[i];
				if (!r || !s) return {};
				// A structured duration, else every "N minutes" in the text (like Mealie D2).
				const found = s.durationSeconds
					? [s.durationSeconds]
					: [...s.text.matchAll(/(\d+) minutes/g)].map(
							(m) => Number(m[1]) * 60,
						);
				for (const seconds of found)
					ctx.suggestTimer({
						durationMs: seconds * 1000,
						label: `${r.name.split(" ").at(-1)} · ${i + 1}`,
						origin: { recipe, step },
					});
				return {};
			},
		},
		start(ctx) {
			const state: RecipesState = {
				version: 1,
				features: {
					stepDurations: true,
					favourites: false,
					cookbooks: false,
					tools: false,
				},
				organisers: {
					categories: [{ id: "dinner", name: "Dinner", count: 1 }],
					tags: [{ id: "pies", name: "Pies", count: 1 }],
					tools: [],
					cookbooks: [],
				},
				today: plan,
				updatedAt: new Date().toISOString(),
			};
			ctx.publish("recipes", state);
		},
	};
}
