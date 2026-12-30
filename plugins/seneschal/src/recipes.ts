/**
 * Recipes by voice: opening one, searching for some, and cooking from the one on the screen. The hub
 * says what is to be read out; Seneschal's characters say it, and put it in words for the ear.
 */
import type { RecipeReading, VoiceState } from "@skyhold/sdk";
import {
	done,
	failed,
	NO_MORE,
	NOTHING_PLAYING,
	notOpened,
	passed,
	refused,
	unreachable,
	type Action,
	type Answer,
	type Args,
	type Facts,
	type Known,
	type Panel,
	type Said,
} from "./action";
import { appFor, meant, ofType } from "./apps";
import { openedOn, searched, searchIn } from "./searching";
import { choicesOf } from "./values";

const APP = "recipes";
const isRecipes = ofType(APP);
/** The app that a request about recipes is for. */
const appIn = ({ state }: Panel) => appFor(state.apps, APP);
/** The most that Seneschal takes of a list to read out. */
const MAX_READ = 100;

const NONE_OPEN: Said = { outcome: "core.recipe.none_open" };

const opened = (recipe: string) =>
	done({ outcome: "core.recipe.opened", facts: { recipe } });
const unknown = (recipe: string): Said => ({
	outcome: "core.recipe.unknown",
	facts: { recipe },
});

/** A refusal that says what the hub does, in the characters' words. */
const no = (outcome: string) => (facts: Facts) => refused({ outcome, facts });

/** What someone calls a recipe. One that they chose comes by its id, and is on the screen. */
const called = (recipe: unknown, { state }: Panel) =>
	state.results?.find(({ id }) => id === recipe)?.name ?? String(recipe);

/** What a search in the app came to, or that it goes on. */
const search = (how: "shown" | "running", query: string, panel: Panel) =>
	searched(how, appIn(panel).name, query);

interface Wanted {
	/** What was asked for, in words. */
	words: string;
	/** The argument that says which of several is meant, and what it then is for one of them. */
	argument: string;
	valueFor?(id: string): string;
}

/**
 * Open the app on a recipe. When a few fit, the assistant asks which. When many do, or two that are
 * called the same, they are there to look at.
 */
async function open(
	panel: Panel,
	args: object,
	{ words, argument, valueFor = (id) => id }: Wanted,
	known: Known,
): Promise<Answer> {
	const app = appIn(panel);
	const result = await panel.ask("widget.open", {
		configured: app.id,
		...args,
	});
	if (result.status !== "ok")
		return failed(result, { ...notOpened(app.name), ...known });
	const { name, choices } = openedOn(result.value);
	if (!choices) return opened(name);
	const among = choicesOf(
		choices.map(({ id, name }) => ({ id: valueFor(id), names: [name] })),
	);
	return among
		? { status: "ask", argument, choices: among }
		: done(search("shown", words, panel));
}

/** Ask the hub about the recipe on the screen, and answer with what is to be read out. */
async function read(
	panel: Panel,
	commandId: string,
	args: object,
	answer: (reading: RecipeReading) => Answer,
	known: Known = {},
): Promise<Answer> {
	const result = await panel.ask(commandId, args);
	return result.status === "ok"
		? answer(result.value as RecipeReading)
		: failed(result, {
				"no-recipe-open": passed(NONE_OPEN),
				"first-step": no("core.recipe.first_step"),
				"last-step": no("core.recipe.last_step"),
				"no-such-step": no("core.recipe.no_such_step"),
				"no-steps": no("core.recipe.no_steps"),
				unavailable: refused(unreachable(appIn(panel).name)),
				...known,
			});
}

/** A step, read out. One without words, such as a picture, is there to look at. */
const aStep = ({ recipe, step, steps, text }: RecipeReading): Answer =>
	step && steps && text
		? done({
				outcome: "core.recipe.step",
				facts: { recipe, step, steps, text },
			})
		: { status: "shown" };

const theIngredients = ({ recipe, ingredients = [] }: RecipeReading): Answer =>
	done({
		outcome: "core.recipe.ingredients",
		facts: { recipe, ingredients: ingredients.slice(0, MAX_READ) },
	});

const noneOpen = ({ recipe = "none" }: VoiceState) =>
	recipe === "none" ? NONE_OPEN : undefined;

const toStep = (
	to: (args: Args) => unknown,
	idle: Action["idle"] = noneOpen,
): Action => ({
	uses: ["recipe.step"],
	app: isRecipes,
	idle,
	run: (args, panel) => read(panel, "recipe.step", { to: to(args) }, aStep),
});
const next = () => "next";
const previous = () => "previous";

/** About ingredients. The recipe that is named may be another one, which someone else may know. */
const ofIngredients = (
	what: (args: Args) => object,
	known: (args: Args) => Known,
): Action => ({
	uses: ["recipe.read"],
	app: isRecipes,
	idle: noneOpen,
	run: (args, panel) => {
		const { recipe } = args;
		return read(
			panel,
			"recipe.read",
			{ ...what(args), ...(recipe === undefined ? {} : { recipe }) },
			theIngredients,
			{
				"other-recipe": (facts) =>
					passed({ outcome: "core.recipe.another_open", facts }),
				...known(args),
			},
		);
	},
});

export const RECIPES: Record<string, Action> = {
	"core.recipe.open": {
		uses: ["widget.open"],
		app: isRecipes,
		run: ({ recipe }, panel) => {
			const words = called(recipe, panel);
			return open(
				panel,
				{ recipe },
				{ words, argument: "recipe" },
				// Seneschal may know it from elsewhere, and what was named may be no recipe at all.
				{
					"no-recipe": passed(unknown(words)),
					unavailable: passed(unreachable(appIn(panel).name)),
				},
			);
		},
		late: ({ recipe }, panel) =>
			done(search("running", called(recipe, panel), panel)),
	},
	"core.meal.open": {
		uses: ["widget.open"],
		app: isRecipes,
		run: ({ meal: given }, panel) => {
			// Of a meal with several recipes, the one chosen comes after it.
			const [meal = "", ...chosen] = String(given).split("/");
			const recipe = chosen.length ? { recipe: chosen.join("/") } : {};
			return open(
				panel,
				{ meal: `today:${meal}`, ...recipe },
				{ words: meal, argument: "meal", valueFor: (id) => `${meal}/${id}` },
				{
					"no-meal": refused({ outcome: "core.meal.none", facts: { meal } }),
					"meal-without-recipe": ({ title }) =>
						refused({
							outcome: "core.meal.no_recipe",
							facts: { meal, title: title! },
						}),
				},
			);
		},
	},
	"core.recipe.search": {
		uses: ["widget.open"],
		app: isRecipes,
		run: ({ query }, panel) => {
			const apps = (panel.state.apps ?? []).filter(isRecipes);
			const place = {
				...meant(
					apps.map(({ id }) => id),
					panel,
				),
				name: appIn(panel).name,
			};
			return searchIn(place, String(query), panel);
		},
		late: ({ query }, panel) => done(search("running", String(query), panel)),
	},

	"core.recipe.next": toStep(next),
	"core.recipe.back": toStep(previous),
	"core.recipe.go": toStep(({ step }) => step),
	// These alone may be about what plays: "next" with no recipe open is the next song.
	"core.screen.next": toStep(next, (state) =>
		noneOpen(state) ? NOTHING_PLAYING : undefined,
	),
	"core.screen.back": toStep(previous, (state) => {
		if (noneOpen(state)) return NOTHING_PLAYING;
		return state.recipe === "cooking" ? undefined : NO_MORE;
	}),
	"core.recipe.read": {
		uses: ["recipe.read"],
		app: isRecipes,
		idle: noneOpen,
		run: (_args, panel) => {
			const { recipe, commands } = panel.state;
			// Not cooking yet: "what do I do now?" is how that starts.
			return recipe === "open" && commands.includes("recipe.step")
				? read(panel, "recipe.step", { to: "next" }, aStep)
				: read(panel, "recipe.read", { what: "step" }, aStep);
		},
	},
	"core.recipe.ingredients": ofIngredients(
		({ step }) => ({ what: step ? "step-ingredients" : "ingredients" }),
		() => ({ "no-ingredients": no("core.recipe.no_ingredients") }),
	),
	"core.recipe.amount": ofIngredients(
		({ ingredient }) => ({ what: "ingredients", ingredient }),
		({ ingredient }) => ({
			"no-ingredient": (facts) =>
				refused({
					outcome: "core.recipe.no_ingredient",
					facts: { ...facts, ingredient: String(ingredient) },
				}),
		}),
	),
};
