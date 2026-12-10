import { afterEach, describe, expect, it } from "vitest";
import { fakeState, mountApp, openSettings, settle } from "./helpers";

afterEach(() => {
	document.body.innerHTML = "";
});

const dockApps = (wrapper: Awaited<ReturnType<typeof mountApp>>["wrapper"]) =>
	wrapper
		.get("nav")
		.findAll("[data-app]")
		.map((b) => b.attributes("data-app"));

describe("choosing the dock's apps", () => {
	it("reorders, removes and adds dock apps, and keeps every app in Apps", async () => {
		const { wrapper, core } = await mountApp();
		expect(dockApps(wrapper)).toEqual(["recipes", "draw"]);
		const settings = await openSettings(wrapper, "Dock");
		const pinned = () => settings.get('[data-dock-settings="pinned"]');
		const press = async (selector: string) => {
			await settings.get(selector).trigger("click");
			await settle();
		};
		// Nothing to act on until an app is chosen.
		expect(settings.find('button[aria-label^="Move"]').exists()).toBe(false);
		await press('[data-app-setting="draw"]');
		await press('button[aria-label="Move Draw earlier"]');
		expect(core.settings.get().pinnedApps).toEqual(["draw", "recipes"]);
		expect(
			pinned()
				.findAll("[data-app-setting]")
				.map((b) => b.attributes("data-app-setting")),
		).toEqual(["draw", "recipes"]);
		// It stays chosen, and is now first.
		expect(
			settings
				.get('button[aria-label="Move Draw earlier"]')
				.attributes("disabled"),
		).toBeDefined();
		await press('[data-app-setting="recipes"]');
		await press('button[aria-label="Take Recipes out of the dock"]');
		await press('[data-app-setting="watch"]');
		expect(dockApps(wrapper)).toEqual(["draw", "watch"]);
		// Recipes left the dock but is still in Apps.
		const apps = wrapper.get('[role="dialog"][aria-label="Apps"]');
		expect(apps.find('[data-app="recipes"]').exists()).toBe(true);
		core.stop();
	});

	it("stops adding when the dock is full", async () => {
		const { wrapper, core } = await mountApp();
		await core.invoke(
			"settings.update",
			{
				pinnedApps: ["recipes", "watch", "draw", "listen", "music", "photos"],
			},
			{ channel: "ui", source: "ui" },
		);
		const settings = await openSettings(wrapper, "Dock");
		expect(settings.text()).toContain("The dock is full");
		const add = settings.get(
			'[data-dock-settings="unpinned"] [data-app-setting]',
		);
		expect(add.attributes("disabled")).toBeDefined();
		core.stop();
	});
});

describe("apps that are not set up", () => {
	it("are hidden from the dock and Apps, and stay pinned for when they are", async () => {
		const { wrapper, core } = await mountApp({
			layout: { showUnprovidedElements: false },
		});
		// Recipes needs a recipes provider; Draw needs nothing.
		expect(dockApps(wrapper)).toEqual(["draw"]);
		await wrapper.get('[data-dock="apps"]').trigger("click");
		await settle();
		const apps = wrapper.get('[role="dialog"][aria-label="Apps"]');
		expect(apps.find('[data-app="recipes"]').exists()).toBe(false);
		expect(apps.find('[data-app="photos"]').exists()).toBe(false);
		expect(core.settings.get().pinnedApps).toContain("recipes");
		fakeState(core, "plugins.instances", {
			"mealie-1": { provides: ["recipes", "lists"] },
		});
		await settle();
		expect(dockApps(wrapper)).toEqual(["recipes", "draw"]);
		expect(apps.find('[data-app="lists"]').exists()).toBe(true);
		core.stop();
	});

	it("are shown, marked, when Settings › Dock asks for them", async () => {
		const { wrapper, core } = await mountApp({
			layout: { showUnprovidedElements: false },
		});
		const settings = await openSettings(wrapper, "Dock");
		await settings
			.findAll(".sky-toggle")
			.find((l) => l.text().startsWith("Show apps that are not set up"))!
			.get('[role="switch"]')
			.trigger("click");
		await settle();
		expect(core.settings.get().showUnavailableApps).toBe(true);
		expect(dockApps(wrapper)).toEqual(["recipes", "draw"]);
		const recipes = wrapper.get('nav [data-app="recipes"]');
		expect(recipes.classes()).toContain("dock__item--not-set-up");
		const apps = wrapper.get('[role="dialog"][aria-label="Apps"]');
		expect(apps.get('[data-app="photos"]').text()).toContain("Not set up");
		expect(apps.get('[data-app="draw"]').text()).not.toContain("Not set up");
		core.stop();
	});
});
