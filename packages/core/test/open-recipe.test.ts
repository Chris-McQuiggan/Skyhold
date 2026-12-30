import type { VoiceResult } from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RecipeSnapshot } from "../src";
import { nullPlatform } from "../src/platform";
import { inProcessLauncher } from "../src/plugins/in-process";
import { cookbook, PIE } from "./cookbook";
import { addPlugin, assistant, makeCore, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const NAME = PIE.name;
const FIRST = {
	recipe: NAME,
	step: 1,
	steps: 3,
	text: "For the pastry: Rub the butter into the flour. Keep it cold. Be quick.",
};
const SECOND = {
	recipe: NAME,
	step: 2,
	steps: 3,
	text: "For the filling: Soften the leeks for 10 minutes.",
};
const THIRD = { recipe: NAME, step: 3, steps: 3, text: "Fill and bake." };

/** The Recipes app, on the snapshot given. */
async function setup(snapshot?: RecipeSnapshot) {
	const speaker = assistant();
	const book = cookbook();
	const core = makeCore({
		pluginLauncher: inProcessLauncher({
			cookbook: book.definition,
			assistant: speaker.definition,
		}),
		platform: {
			...nullPlatform,
			display: { ...nullPlatform.display, setPower: async () => {} },
		},
	});
	addPlugin(core, "cookbook");
	addPlugin(core, "assistant", [
		"widget.open",
		"recipe.step",
		"recipe.read",
		"timer.suggestion.accept",
	]);
	await settle();
	const app = () => core.widgets.openApps()[0]!;
	/** What the panel does when it shows something else. */
	const show = (at: RecipeSnapshot) =>
		core.invoke("widget.snapshot", { widgetId: app().id, snapshot: at }, ui);
	if (snapshot) {
		await core.invoke("widget.open", { type: "recipes" }, ui);
		await show(snapshot);
	}
	const ask = async (commandId: string, args: object) =>
		answer(await speaker.ask(commandId, args));
	return {
		core,
		speaker,
		book,
		app,
		show,
		at: () => app().snapshot as RecipeSnapshot,
		step: (to: "next" | "previous" | number) => ask("recipe.step", { to }),
		read: (what: string, of: object = {}) =>
			ask("recipe.read", { what, ...of }),
	};
}

const settle = () => vi.advanceTimersByTimeAsync(200);

/** What there is to say, or why not and what of. */
const answer = (r: VoiceResult) =>
	r.status === "failed"
		? r.facts
			? [r.code, r.facts]
			: r.code
		: r.status === "ok"
			? r.value
			: r.status;

const overview = (recipe: string, more: object = {}): RecipeSnapshot => ({
	recipe: `cookbook/${recipe}`,
	view: "overview",
	...more,
});
const cooking = (stepIndex: number): RecipeSnapshot =>
	overview("pie", {
		view: "cooking",
		stepId: PIE.steps[stepIndex]!.id,
		stepIndex,
	});

describe("moving through a recipe by voice", () => {
	it("starts cooking, goes on and back a step, and says when there is no other", async () => {
		const { core, at, step } = await setup(overview("pie", { scale: 2 }));
		expect(await step("next")).toEqual(FIRST);
		expect(at()).toEqual({ ...cooking(0), scale: 2 });
		expect(await step("previous")).toEqual(["first-step", { recipe: NAME }]);
		expect(await step("next")).toEqual(SECOND);
		expect(await step("next")).toEqual(THIRD);
		expect(await step("next")).toEqual(["last-step", { recipe: NAME }]);
		expect(at()).toMatchObject({ stepId: "s3", stepIndex: 2 });
		expect(await step("previous")).toEqual(SECOND);
		core.stop();
	});

	it("starts where Start would: at the step that was left", async () => {
		const { core, step } = await setup(
			overview("pie", { stepId: "s2", stepIndex: 1 }),
		);
		expect(await step("next")).toEqual(SECOND);
		core.stop();
	});

	it("goes to a step by its number, and says how many there are when there is none", async () => {
		const { core, at, step } = await setup(overview("pie"));
		expect(await step(2)).toEqual(SECOND);
		expect(at()).toEqual(cooking(1));
		expect(await step(1)).toEqual(FIRST);
		expect(await step(4)).toEqual(["no-such-step", { recipe: NAME, steps: 3 }]);
		expect(at()).toEqual(cooking(0));
		expect(await step(0)).toBe("rejected");
		core.stop();
	});

	it("needs a recipe on the screen, with steps", async () => {
		const { core, speaker, show, step, read } = await setup();
		const none = "no-recipe-open";
		expect(speaker.now()!.recipe).toBe("none");
		expect(await step("next")).toBe(none);
		await core.invoke("widget.open", { type: "recipes" }, ui);
		expect(await step("next")).toBe(none);
		expect(await read("ingredients")).toBe(none);
		await show(overview("apple"));
		for (const got of [
			await step("next"),
			await step("previous"),
			await step(1),
		])
			expect(got).toEqual(["no-steps", { recipe: "Apple pie" }]);
		expect(await read("step")).toEqual(["no-steps", { recipe: "Apple pie" }]);
		core.stop();
	});

	it("needs no answer from the provider for a recipe that the panel has", async () => {
		const { core, book, step } = await setup(overview("pie"));
		book.broken = true;
		expect(await step("next")).toBe("unavailable");
		book.broken = false;
		await core.queries.query("recipes", "recipes.get", {
			recipe: "cookbook/pie",
		});
		book.broken = true;
		expect(await step("next")).toEqual(FIRST);
		core.stop();
	});

	it("counts as being there: the app stays, and a sleeping display wakes", async () => {
		const { core, step, read } = await setup(cooking(0));
		const power = () => core.state.get("display").power;
		await vi.advanceTimersByTimeAsync(100_000);
		await step("next");
		await vi.advanceTimersByTimeAsync(100_000);
		expect(core.widgets.openApps()).toHaveLength(1);
		await core.invoke("display.sleep", {}, ui);
		await read("step");
		await settle();
		expect(power()).toBe("off");
		await step("next");
		await settle();
		expect(power()).toBe("on");
		core.stop();
	});

	it("tells an assistant whether a recipe is open, and whether someone cooks from it", async () => {
		const { core, speaker, step } = await setup(overview("pie"));
		await settle();
		expect(speaker.now()!.recipe).toBe("open");
		await step("next");
		await settle();
		expect(speaker.now()!.recipe).toBe("cooking");
		core.stop();
	});
});

describe("having a recipe read aloud", () => {
	it("reads the step on the screen, or the one it would start at", async () => {
		const { core, show, at, read } = await setup(overview("pie"));
		expect(await read("step")).toEqual(FIRST);
		expect(at().view).toBe("overview");
		await show(cooking(2));
		expect(await read("step")).toEqual(THIRD);
		core.stop();
	});

	it("reads the ingredients as the screen has them: by part, and scaled", async () => {
		const { core, show, read } = await setup(overview("pie", { scale: 2 }));
		expect(await read("ingredients")).toEqual({
			recipe: NAME,
			ingredients: [
				"For the filling: 4 leeks, sliced",
				"100 g butter",
				"For the pastry: 400 g plain flour",
				"200 g butter, cold",
			],
		});
		await show({ ...cooking(0), scale: 0.5 });
		expect(await read("step-ingredients")).toEqual({
			recipe: NAME,
			ingredients: ["100 g plain flour", "50 g butter, cold"],
		});
		// A step that uses none says so.
		await show(cooking(2));
		expect(await read("step-ingredients")).toEqual([
			"no-ingredients",
			{ recipe: NAME, step: 3 },
		]);
		await show(overview("toast"));
		expect(await read("ingredients")).toEqual([
			"no-ingredients",
			{ recipe: "Toast" },
		]);
		core.stop();
	});

	it("says how much of one ingredient, in each part that has it", async () => {
		const { core, show, read } = await setup(overview("pie"));
		const amount = async (ingredient: string) => {
			const got = await read("ingredients", { ingredient });
			return Array.isArray(got)
				? got
				: (got as { ingredients: string[] }).ingredients;
		};
		expect(await amount("the leek")).toEqual(["2 leeks, sliced"]);
		expect(await amount("flour")).toEqual(["200 g plain flour"]);
		expect(await amount("butter")).toEqual([
			"50 g butter (For the filling)",
			"100 g butter, cold (For the pastry)",
		]);
		expect(await amount("sugar")).toEqual(["no-ingredient", { recipe: NAME }]);
		// Written down as a line only.
		await show(overview("soup"));
		expect(await amount("salt")).toEqual(["A pinch of salt"]);
		core.stop();
	});

	it("is of the recipe on the screen, and says when another is meant", async () => {
		const { core, read } = await setup(overview("pie"));
		const leek = { ingredient: "leeks" };
		expect(
			await read("ingredients", { ...leek, recipe: "the leek pie" }),
		).toMatchObject({ ingredients: ["2 leeks, sliced"] });
		expect(await read("ingredients", { ...leek, recipe: "lasagne" })).toEqual([
			"other-recipe",
			{ recipe: NAME },
		]);
		core.stop();
	});
});

describe("the timers offered with a step, by voice", () => {
	it("are those of the step on the screen, and start for its app", async () => {
		const { core, speaker, app, show } = await setup(cooking(1));
		const offers = async () => {
			await settle();
			return speaker.now()!.offers!;
		};
		const showing = async (index: number) => {
			const step = PIE.steps[index]!.id;
			await core.queries.query("recipes", "recipes.showing", {
				recipe: "cookbook/pie",
				step,
			});
		};
		await core.queries.query("recipes", "recipes.get", {
			recipe: "cookbook/pie",
		});
		expect(await offers()).toEqual([]);
		await showing(1);
		const [offer] = await offers();
		expect(offer).toEqual({
			id: expect.any(String),
			durationMs: 600_000,
			name: NAME,
		});
		// Not while another step or the whole recipe shows.
		await show(cooking(2));
		expect(await offers()).toEqual([]);
		await show(overview("pie", { stepId: "s2", stepIndex: 1 }));
		expect(await offers()).toEqual([]);
		await show(cooking(1));
		expect(await offers()).toEqual([offer]);

		await core.invoke("display.sleep", {}, ui);
		expect(
			await speaker.say("timer.suggestion.accept", {
				suggestionId: offer!.id,
			}),
		).toBe("ok");
		expect(core.timers.list()).toMatchObject([
			{
				durationMs: 600_000,
				label: "Pie · s2",
				origin: { widgetId: app().id, step: "s2" },
			},
		]);
		expect(await offers()).toEqual([]);
		expect(core.state.get("display").power).toBe("on");
		core.stop();
	});

	it("come in the order the step has them", async () => {
		const { core, speaker } = await setup(cooking(1));
		for (const [durationMs, step] of [
			[600_000, "s2"],
			[300_000, "s2"],
			[60_000, "s1"],
		] as const)
			core.suggestions.suggest("cookbook", {
				durationMs,
				label: "Pie",
				origin: { recipe: "pie", step },
			});
		await settle();
		// Without the recipe itself, they have no name.
		expect(speaker.now()!.offers).toMatchObject([
			{ durationMs: 600_000 },
			{ durationMs: 300_000 },
		]);
		expect(speaker.now()!.offers![0]).not.toHaveProperty("name");
		core.stop();
	});
});
