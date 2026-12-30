/**
 * The recipe on the screen, for someone who cooks from it by voice (ADR-047): `recipe.step` goes to
 * the next step, the one before or one by its number, and `recipe.read` gives what is to be read
 * aloud. Both say what the panel shows: the same step, and the ingredients at the same scale. It keeps
 * the recipes that the panel last got, so that neither has to wait for their provider.
 */
import {
	ingredientLine,
	meantBy,
	readAloud,
	resumeStep,
	stepIngredients,
	type Ingredient,
	type Recipe,
	type RecipeReading,
	type VoiceOffer,
	type VoiceState,
} from "@skyhold/sdk";
import { CommandError, type CommandRegistry } from "../commands/registry";
import type { QueryService } from "../plugins/queries";
import type { StateTree } from "../state";
import type { WidgetService } from "../widgets/service";
import { isOnRecipe, type ShownRecipe } from "./recipes";

/** The panel has one recipe open for each app; a few more, for going back and forth. */
const MAX_KNOWN = 5;

/** The step to go to; a number is the step's own, from 1. */
type To = "next" | "previous" | number;
interface ReadArgs {
	what: "step" | "ingredients" | "step-ingredients";
	/** Of the ingredients, only this one. */
	ingredient?: string;
	/** The recipe it is about, as someone called it: it has to be the one on the screen. */
	recipe?: string;
}

export class OpenRecipe {
	private readonly known = new Map<string, Recipe>();

	constructor(
		private readonly state: StateTree,
		private readonly widgets: WidgetService,
		private readonly queries: QueryService,
	) {}

	/** An answer that the panel or the core got (`QueryService.onAnswer`). */
	learn(query: string, result: unknown): void {
		if (query !== "recipes.get") return;
		const recipe = result as Recipe;
		this.known.delete(recipe.id);
		this.known.set(recipe.id, recipe);
		if (this.known.size > MAX_KNOWN)
			this.known.delete(this.known.keys().next().value!);
	}

	registerCommands(registry: CommandRegistry): void {
		registry.register<{ to: To }, RecipeReading>({
			commandId: "recipe.step",
			exposure: ["voice"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["to"],
				properties: {
					to: {
						anyOf: [
							{ type: "string", enum: ["next", "previous"] },
							{ type: "integer", minimum: 1 },
						],
					},
				},
			},
			handler: ({ to }, ctx) => this.step(to, ctx.source),
		});
		registry.register<ReadArgs, RecipeReading>({
			commandId: "recipe.read",
			exposure: ["voice"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["what"],
				properties: {
					what: {
						type: "string",
						enum: ["step", "ingredients", "step-ingredients"],
					},
					ingredient: { type: "string", minLength: 1, maxLength: 200 },
					recipe: { type: "string", minLength: 1, maxLength: 300 },
				},
			},
			handler: (args) => this.read(args),
		});
	}

	/** Whether a recipe is on the screen, and at one of its steps. */
	stage(): NonNullable<VoiceState["recipe"]> {
		const at = this.shown()?.at;
		if (!at) return "none";
		return at.view === "cooking" ? "cooking" : "open";
	}

	/** The timers offered for the step on the screen, in the order the step has them. */
	offers(): VoiceOffer[] {
		const at = this.shown()?.at;
		if (at?.view !== "cooking") return [];
		const name = this.known.get(at.recipe)?.name;
		return Object.values(this.state.get("timers.suggestions"))
			.filter(
				(s) =>
					s.status === "offered" &&
					s.origin.recipe === at.recipe &&
					s.origin.step === at.stepId,
			)
			.sort((a, b) => a.createdAt - b.createdAt)
			.map(({ id, durationMs }) => ({
				id,
				durationMs,
				...(name === undefined ? {} : { name }),
			}));
	}

	/** The app that shows a recipe. */
	showing(recipe: string): string | undefined {
		return this.apps().find(({ at }) => at.recipe === recipe)?.widgetId;
	}

	private async step(to: To, source: string): Promise<RecipeReading> {
		const { widgetId, at, recipe, facts } = await this.require();
		const index = stepOf(at, recipe);
		const next =
			typeof to === "number"
				? to - 1
				: to === "previous"
					? index - 1
					: // Not cooking yet: it starts, at the step that Start would.
						index + Number(at.view === "cooking");
		if (next < 0)
			throw new CommandError("first-step", "That is the first step", facts);
		const step = recipe.steps[next];
		if (!step)
			throw typeof to === "number"
				? new CommandError("no-such-step", "It has fewer steps", {
						...facts,
						steps: recipe.steps.length,
					})
				: new CommandError("last-step", "That was the last step", facts);
		this.widgets.setSnapshot(widgetId, {
			...at,
			view: "cooking",
			stepId: step.id,
			stepIndex: next,
		} satisfies ShownRecipe);
		// Whoever cooks by voice is there without touching it.
		this.widgets.focus(widgetId, source);
		return readStep(recipe, next);
	}

	private async read(args: ReadArgs): Promise<RecipeReading> {
		const { at, recipe, facts } = await this.require(args.recipe);
		if (args.what === "step") return readStep(recipe, stepOf(at, recipe));
		const { what, ingredient } = args;
		const step = what === "ingredients" ? undefined : stepOf(at, recipe);
		const all =
			step === undefined
				? recipe.ingredients
				: stepIngredients(recipe, recipe.steps[step]!);
		const wanted =
			ingredient === undefined ? all : ingredientsCalled(ingredient, all);
		if (!wanted.length)
			throw ingredient === undefined
				? new CommandError("no-ingredients", "None are listed", {
						...facts,
						...(step === undefined ? {} : { step: step + 1 }),
					})
				: new CommandError("no-ingredient", "It is not in it", facts);
		const { locale } = this.state.get("settings.core");
		const ingredients = wanted.map((i, n) => {
			const { section } = i;
			const { text } = ingredientLine(i, at.scale ?? 1, locale);
			if (!section) return text;
			// One may be in several parts of the recipe. All of them come part by part.
			if (ingredient !== undefined)
				return wanted.length > 1 ? `${text} (${section})` : text;
			const begins = step === undefined && section !== wanted[n - 1]?.section;
			return begins ? `${section}: ${text}` : text;
		});
		return { recipe: recipe.name, ingredients };
	}

	/** The recipe on the screen, as the panel has it, if it is the one that someone means. */
	private async require(called?: string) {
		const shown = this.shown();
		if (!shown) throw new CommandError("no-recipe-open", "No recipe is open");
		const id = shown.at.recipe;
		if (!this.known.has(id))
			await this.queries.query(
				"recipes",
				"recipes.get",
				{ recipe: id },
				undefined,
				shown.widgetId,
			);
		const recipe = this.known.get(id);
		if (!recipe)
			throw new CommandError("unavailable", "The recipe cannot be read now");
		const facts = { recipe: recipe.name };
		if (called !== undefined && !meantBy(called, [recipe], (r) => r.name)[0])
			throw new CommandError("other-recipe", "Another recipe is open", facts);
		return { ...shown, recipe, facts };
	}

	private shown() {
		return this.apps()[0];
	}

	/** The open apps that are on a recipe, the one last touched or opened first. */
	private apps(): Array<{ widgetId: string; at: ShownRecipe }> {
		return this.widgets.openApps().flatMap(({ id, type, snapshot }) => {
			const at = type === "recipes" ? (snapshot as ShownRecipe) : undefined;
			return isOnRecipe(at) ? [{ widgetId: id, at }] : [];
		});
	}
}

/** The step it is at, or that Start would show. */
function stepOf(at: ShownRecipe, recipe: Recipe): number {
	if (!recipe.steps.length)
		throw new CommandError("no-steps", "The recipe has no steps", {
			recipe: recipe.name,
		});
	return resumeStep(recipe, at.stepId, at.stepIndex).index;
}

function readStep(recipe: Recipe, index: number): RecipeReading {
	const { section, text } = recipe.steps[index]!;
	const begins = section && section !== recipe.steps[index - 1]?.section;
	const says = readAloud(text);
	return {
		recipe: recipe.name,
		step: index + 1,
		steps: recipe.steps.length,
		text: begins ? [section, says].filter(Boolean).join(": ") : says,
	};
}

/** By what it is, such as "butter"; failing that, by all that its line says. */
function ingredientsCalled(name: string, all: Ingredient[]): Ingredient[] {
	const byFood = meantBy(name, all, (i) => i.food ?? i.display);
	return byFood.length ? byFood : meantBy(name, all, (i) => i.display);
}
