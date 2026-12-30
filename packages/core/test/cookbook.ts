import {
	PluginError,
	wordsOf,
	type MealType,
	type PlanEntry,
	type PluginDefinition,
	type Recipe,
	type RecipeFilter,
	type RecipesState,
	type RecipeSummary,
} from "@skyhold/sdk";

const recipe = (
	id: string,
	name: string,
	parts: Partial<Recipe> = {},
): Recipe => ({
	id,
	name,
	categories: [],
	tags: [],
	tools: [],
	ingredients: [],
	steps: [],
	notes: [],
	...parts,
});

const FILLING = "For the filling";
const PASTRY = "For the pastry";

/** A recipe in two parts, both with butter; its steps say what they use. */
export const PIE = recipe("pie", "Chicken and leek pie", {
	ingredients: [
		{
			ref: "leeks",
			display: "2 leeks, sliced",
			quantity: 2,
			food: "leeks",
			note: "sliced",
			section: FILLING,
		},
		{
			ref: "butter",
			display: "50 g butter",
			quantity: 50,
			unit: "g",
			food: "butter",
			section: FILLING,
		},
		{
			ref: "flour",
			display: "200 g plain flour",
			quantity: 200,
			unit: "g",
			food: "plain flour",
			section: PASTRY,
		},
		{
			ref: "fat",
			display: "100 g butter, cold",
			quantity: 100,
			unit: "g",
			food: "butter",
			note: "cold",
			section: PASTRY,
		},
	],
	steps: [
		{
			id: "s1",
			section: PASTRY,
			text: "Rub the **butter** into the flour.\n\n- Keep it cold\n- Be quick",
			ingredients: ["flour", "fat"],
		},
		{
			id: "s2",
			section: FILLING,
			text: "Soften the leeks for 10 minutes",
			ingredients: ["leeks", "butter"],
			durationSeconds: 600,
		},
		{ id: "s3", section: FILLING, text: "Fill and bake.", ingredients: [] },
	],
});

const COOKBOOK = [
	PIE,
	recipe("apple", "Apple pie"),
	recipe("soup", "Lentil soup", {
		ingredients: [
			{
				ref: "l",
				display: "200 g red lentils",
				quantity: 200,
				unit: "g",
				food: "red lentils",
			},
			{ ref: "s", display: "A pinch of salt" },
		],
		steps: [{ id: "a", text: "Simmer everything.", ingredients: [] }],
	}),
	recipe("toast", "Toast"),
];

const summary = ({ id, name }: Recipe): RecipeSummary => ({ id, name });

/** Today's plan: a meal's recipes, by id with the scale, or its title. */
export type Planned = Partial<
	Record<MealType, Array<[string, number?]> | string>
>;

/**
 * A `recipes` provider with a few recipes, for tests. `asked` keeps what it was asked, `broken`
 * makes it answer nothing, and `slowMs` is how long it takes to.
 */
export function cookbook(today: Planned = {}) {
	const asked: Array<[string, unknown]> = [];
	const book = {
		asked,
		broken: false,
		slowMs: 0,
		searches: () =>
			asked.filter(([q]) => q === "recipes.search").map(([, p]) => p),
		definition: (): PluginDefinition => ({
			pluginId: "cookbook",
			version: "1",
			provides: ["recipes"],
			queries: Object.fromEntries(
				Object.entries(ANSWERS).map(([query, answer]) => [
					query,
					async (params, ctx) => {
						asked.push([query, params]);
						if (book.slowMs)
							await new Promise((done) => setTimeout(done, book.slowMs));
						if (book.broken) throw new PluginError("offline", "Not there");
						return answer(params as never, ctx);
					},
				]),
			),
			start(ctx) {
				ctx.publish("recipes", stateOf(today));
			},
		}),
	};
	return book;
}

type Answer = NonNullable<PluginDefinition["queries"]>[string];

const ANSWERS: Record<string, Answer> = {
	"recipes.search": (params) => {
		const { name, text, limit } = params as RecipeFilter & { limit?: number };
		const words = wordsOf(name ?? text ?? "");
		// By name, one word may be enough: what is near enough is the core's to tell.
		const found = COOKBOOK.filter((r) => {
			const has = (word: string) =>
				[r.name, ...(name ? [] : r.ingredients.map((i) => i.display))]
					.join(" ")
					.toLowerCase()
					.includes(word.replace(/s$/, ""));
			return name ? words.some(has) : words.every(has);
		});
		return { items: found.slice(0, limit).map(summary) };
	},
	"recipes.get": (params) => {
		const { recipe: id } = params as { recipe: string };
		const found = COOKBOOK.find((r) => r.id === id);
		if (!found) throw new PluginError("not-found", "No such recipe");
		return found;
	},
	"recipes.showing": (params, ctx) => {
		const { recipe: id, step } = params as { recipe: string; step: string };
		const seconds = COOKBOOK.find((r) => r.id === id)?.steps.find(
			(s) => s.id === step,
		)?.durationSeconds;
		if (seconds)
			ctx.suggestTimer({
				durationMs: seconds * 1000,
				label: `Pie · ${step}`,
				origin: { recipe: id, step },
			});
		return {};
	},
};

function stateOf(planned: Planned): RecipesState {
	const date = "2026-11-21";
	const entries = Object.entries(planned) as Array<
		[MealType, Array<[string, number?]> | string]
	>;
	return {
		version: 1,
		features: {
			stepDurations: true,
			favourites: false,
			cookbooks: false,
			tools: false,
		},
		organisers: { categories: [], tags: [], tools: [], cookbooks: [] },
		today: entries.flatMap(([meal, of]): PlanEntry[] =>
			typeof of === "string"
				? [{ id: meal, date, meal, title: of }]
				: of.map(([id, scale], n) => ({
						id: `${meal}${n}`,
						date,
						meal,
						recipe: summary(COOKBOOK.find((r) => r.id === id)!),
						...(scale === undefined ? {} : { scale }),
					})),
		),
		updatedAt: "2026-11-21T07:00:00Z",
	};
}
