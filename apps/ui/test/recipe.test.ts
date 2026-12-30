import { inProcessLauncher } from "@skyhold/core";
import { afterEach, describe, expect, it } from "vitest";
import { fakeRecipesPlugin } from "../src/dev/fake-recipes";
import { htmlToText } from "../src/widgets/recipe/model";
import { buttonByText, mountApp, settle } from "./helpers";

afterEach(() => {
	document.body.innerHTML = "";
});

const ui = { channel: "ui", source: "ui" } as const;

/** As someone who asks by voice; only what is granted is not looked at here. */
const voice = { channel: "voice", source: "voice:test" } as const;

async function openRecipes() {
	await import("../src/widgets/recipe/RecipeWidget.vue");
	const app = await mountApp({
		pluginLauncher: inProcessLauncher({
			"dev-recipes": () => fakeRecipesPlugin({ today: "2026-11-23" }),
		}),
	});
	app.core.plugins.add({
		instanceId: "dev",
		pluginId: "dev-recipes",
		entry: "in-process",
		settings: {},
		credentials: {},
		grants: [],
		dataDir: "",
	});
	await settle();
	const opened = await app.core.invoke(
		"widget.open",
		{ type: "recipes", target: { zone: "adult" } },
		ui,
	);
	// The widget loads as its own chunk.
	await new Promise((r) => setTimeout(r, 200));
	await settle();
	const widgetId = (opened as { value: { widgetId: string } }).value.widgetId;
	return {
		...app,
		widgetId,
		frame: () => app.wrapper.get('[data-widget-type="recipes"]'),
	};
}

describe("Recipe widget", () => {
	it("shows today's plan, opens a recipe and cooks it step by step with a timer offer", async () => {
		const { frame, core, widgetId } = await openRecipes();
		expect(frame().text()).toContain("Chicken and leek pie");
		expect(frame().text()).toContain("Leftovers");
		await frame().get(".card").trigger("click");
		await settle();
		expect(frame().text()).toContain("4 servings");
		expect(frame().text()).toContain("For the filling");

		// Two more servings: parsed quantities scale, the rest are marked.
		await frame().get('button[aria-label="More servings"]').trigger("click");
		await settle();
		await frame().get('button[aria-label="More servings"]').trigger("click");
		await settle();
		expect(frame().text()).toContain("6 servings");
		expect(frame().text()).toContain("3 tbsp plain flour");
		expect(frame().text()).toContain("not scaled");

		await buttonByText(frame() as never, "Start").trigger("click");
		await settle();
		expect(frame().text()).toContain("Step 1 of 3");
		expect(frame().text()).toContain("Soften the leeks");
		expect(core.state.get(`widgets.instances.${widgetId}.holds`)).toBe(true);
		expect(
			core.state.get(`widgets.instances.${widgetId}.snapshot`),
		).toMatchObject({
			recipe: "dev/pie",
			view: "cooking",
			stepId: "s1",
			scale: 1.5,
		});

		await buttonByText(frame() as never, "Start 8 min").trigger("click");
		await settle();
		const [timer] = core.timers.list();
		expect(timer).toMatchObject({
			durationMs: 480_000,
			origin: { widgetId, step: "s1" },
		});
		expect(frame().text()).not.toContain("Start 8 min");

		await buttonByText(frame() as never, "Next step").trigger("click");
		await settle();
		expect(frame().text()).toContain("Step 2 of 3");
		expect(frame().find("li").text()).toBeTruthy();
		expect(frame().text()).toContain("Keep stirring");

		// A step with two times offers both, and no Not now.
		await buttonByText(frame() as never, "Next step").trigger("click");
		await settle();
		expect(frame().text()).toContain("Start 25 min");
		expect(frame().text()).toContain("Start 5 min");
		expect(frame().text()).not.toContain("Not now");
		await buttonByText(frame() as never, "Start 5 min").trigger("click");
		await settle();
		expect(frame().text()).toContain("Start 25 min");
		expect(frame().text()).not.toContain("Start 5 min");
		core.stop();
	});

	it("leaves cooking for the recipe at any step, and Start carries on from it", async () => {
		const { frame, core, widgetId } = await openRecipes();
		await frame().get(".card").trigger("click");
		await settle();
		await buttonByText(frame() as never, "Start").trigger("click");
		await settle();
		await buttonByText(frame() as never, "Next step").trigger("click");
		await settle();
		await frame().get("[data-recipe-exit]").trigger("click");
		await settle();
		expect(frame().text()).toContain("4 servings");
		expect(frame().text()).not.toContain("Step 2 of 3");
		expect(core.state.get(`widgets.instances.${widgetId}.holds`)).toBe(false);
		await buttonByText(frame() as never, "Start").trigger("click");
		await settle();
		expect(frame().text()).toContain("Step 2 of 3");
		core.stop();
	});

	it("starts from the first step again once the dish is done", async () => {
		const { frame, core, widgetId } = await openRecipes();
		const press = async (label: string) => {
			await buttonByText(frame() as never, label).trigger("click");
			await settle();
		};
		await frame().get(".card").trigger("click");
		await settle();
		await frame().get('.recipe [role="checkbox"]').trigger("click");
		await settle();
		await press("Start");
		await press("Next step");
		await press("Next step");
		await press("Done");
		expect(core.state.get(`widgets.instances.${widgetId}.snapshot`)).toEqual({
			recipe: "dev/pie",
			view: "overview",
		});
		await press("Start");
		expect(frame().text()).toContain("Step 1 of 3");
		core.stop();
	});

	it("shows the step that someone goes to by voice, also in place of all of them", async () => {
		const { frame, core, widgetId } = await openRecipes();
		await frame().get(".card").trigger("click");
		await settle();
		await buttonByText(frame() as never, "Start").trigger("click");
		await settle();
		await buttonByText(frame() as never, "All steps").trigger("click");
		expect(frame().findAll(".recipe__all > li")).toHaveLength(3);
		const at = core.widgets.instance(widgetId)!.snapshot as object;
		core.widgets.setSnapshot(widgetId, { ...at, stepId: "s2", stepIndex: 1 });
		await settle();
		expect(frame().find(".recipe__all").exists()).toBe(false);
		expect(frame().text()).toContain("Step 2 of 3");
		core.stop();
	});

	it("comes back to a recipe at its step after another one", async () => {
		const { frame, core } = await openRecipes();
		const open = async (recipe: string) => {
			await core.widgets.openWithArgs({ type: "recipes", recipe }, voice);
			await settle();
		};
		await open("chicken pie");
		await buttonByText(frame() as never, "Start").trigger("click");
		await settle();
		await buttonByText(frame() as never, "Next step").trigger("click");
		await settle();
		await open("lentil soup");
		expect(frame().text()).toContain("Lentil soup");
		// By touch too: back home, and on to the pie.
		await buttonByText(frame() as never, "Back").trigger("click");
		await settle();
		await frame().get(".card").trigger("click");
		await settle();
		expect(frame().text()).toContain("Step 2 of 3");
		core.stop();
	});

	it("reopens at the same step after being minimised", async () => {
		const { frame, core, widgetId } = await openRecipes();
		await core.invoke(
			"widget.snapshot",
			{
				widgetId,
				snapshot: {
					recipe: "dev/pie",
					view: "cooking",
					stepId: "s3",
					stepIndex: 2,
				},
			},
			ui,
		);
		await core.invoke("widget.minimise", { widgetId }, ui);
		await settle();
		await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "adult" } },
			ui,
		);
		await new Promise((r) => setTimeout(r, 100));
		await settle();
		expect(frame().text()).toContain("Step 3 of 3");
		expect(frame().text()).toContain("Top with pastry");
		core.stop();
	});
});

describe("recipe helpers", () => {
	it("reduces provider HTML to its text with a real parser, never leaving markup", () => {
		// A malformed tag is an element named `scr<script` (HTML spec), so its text is just text.
		expect(htmlToText("<scr<script>x</script>ipt>alert(1)</script>")).toBe(
			"xipt>alert(1)",
		);
		expect(htmlToText("<script>bad()</script>Fine")).toBe("Fine");
		expect(
			htmlToText(
				'<img src=x onerror="bad()">Salt <style>p{}</style>&amp; pepper',
			),
		).toBe("Salt & pepper");
		expect(htmlToText("<template><b>t</b></template>a < b")).toBe("a < b");
		expect(htmlToText("plain")).toBe("plain");
	});
});

describe("cooking in the space above the adult zone (design 8.2)", () => {
	it("puts the title and step up there to read, with every control below", async () => {
		const { mount } = await import("@vue/test-utils");
		const { createAppI18n } = await import("../src/i18n");
		const { BridgeClient, createPortPair } = await import("@skyhold/core");
		const { CLIENT } = await import("../src/bridge/useCore");
		const { WIDGET_CONTEXT } = await import("../src/widgets/context");
		const { ref } = await import("vue");
		const RecipeView = (await import("../src/widgets/recipe/RecipeView.vue"))
			.default;
		const { core } = await openRecipes();
		const [server, port] = createPortPair();
		core.connect(server, "ui");
		const readOnlyPx = ref(300);
		const view = mount(RecipeView, {
			props: {
				snapshot: { recipe: "dev/pie", view: "cooking", stepIndex: 0 },
				widgetId: "w",
			},
			global: {
				plugins: [createAppI18n()],
				provide: {
					[CLIENT as symbol]: new BridgeClient(port),
					[WIDGET_CONTEXT as symbol]: {
						readOnlyPx,
						instance: ref({ id: "w" }),
					},
				},
			},
		});
		for (let i = 0; i < 10; i++) {
			await new Promise((r) => setTimeout(r, 20));
			await settle();
		}
		const lifted = () => view.find("[data-recipe-lifted]");
		expect(lifted().text()).toContain("Step 1 of 3");
		expect(lifted().text()).toContain("Soften the leeks");
		expect(lifted().findAll("button, input, a, [tabindex]")).toHaveLength(0);
		// It fits, so it is not repeated below.
		expect(view.findAll(".recipe__step")).toHaveLength(1);
		// Every step is a control, so the whole list stays in reach.
		await buttonByText(view as never, "All steps").trigger("click");
		expect(lifted().exists()).toBe(false);
		await buttonByText(view as never, "This step").trigger("click");
		expect(lifted().exists()).toBe(true);
		readOnlyPx.value = 0;
		await settle();
		expect(lifted().exists()).toBe(false);
		expect(view.text()).toContain("Step 1 of 3");
		core.stop();
	});
});
