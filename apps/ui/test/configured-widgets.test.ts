import { inProcessLauncher } from "@skyhold/core";
import { afterEach, describe, expect, it } from "vitest";
import { fakeListsPlugin } from "../src/dev/fake-lists";
import { mountApp, openSettings, settle, tapApp } from "./helpers";

afterEach(() => {
	document.body.innerHTML = "";
});

const ui = { channel: "ui", source: "ui" } as const;

const dockApps = (wrapper: Awaited<ReturnType<typeof mountApp>>["wrapper"]) =>
	wrapper
		.get("nav")
		.findAll("[data-app]")
		.map((b) => b.attributes("data-app"));

describe("configured widgets (ADR-029)", () => {
	it("shows a children's Lists app only its own restricted source", async () => {
		const { wrapper, core } = await mountApp({
			pluginLauncher: inProcessLauncher({
				"dev-lists": () => fakeListsPlugin(),
			}),
		});
		core.plugins.add({
			instanceId: "kids",
			pluginId: "dev-lists",
			entry: "in-process",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: "",
			restricted: true,
		});
		await settle();
		// Set up from the admin remote (ADR-029), not from the panel.
		core.settings.update({
			widgets: [
				{
					id: "kids-lists",
					type: "lists",
					name: "Kids' lists",
					sources: { lists: { mode: "all", instances: ["kids"] } },
				},
			],
		});
		const frame = () => wrapper.get('[data-widget-type="lists"]');

		// The household's Lists app never shows the restricted instance.
		await core.invoke(
			"widget.open",
			{ type: "lists", target: { zone: "adult" } },
			ui,
		);
		await settle();
		expect(frame().text()).not.toContain("Fruit and veg");

		await core.invoke(
			"widget.open",
			{ configured: "kids-lists", target: { zone: "adult" } },
			ui,
		);
		await settle();
		expect(frame().text()).toContain("Fruit and veg");
		expect(frame().text()).toContain("Kids' lists");
		const milk = frame()
			.findAll('[role="checkbox"]')
			.find((b) => b.text().includes("Milk"))!;
		await milk.trigger("click");
		await settle();
		expect(frame().text()).toContain("2 ticked");
		core.stop();
	});

	it("puts a configured app in the dock under its own name and opens it", async () => {
		const { wrapper, core } = await mountApp();
		core.settings.update({
			widgets: [{ id: "sams-drawing", type: "draw", name: "Sam's drawing" }],
			pinnedApps: ["draw", "sams-drawing"],
		});
		await settle();
		expect(dockApps(wrapper)).toEqual(["draw", "sams-drawing"]);
		expect(wrapper.get('[data-app="sams-drawing"]').text()).toBe(
			"Sam's drawing",
		);
		await tapApp(wrapper, "sams-drawing");
		expect(wrapper.text()).toContain("Sam's drawing");
		await wrapper.get("[data-target-id]").trigger("click");
		await settle();
		const opened = Object.values(core.widgets.document().instances).find(
			(w) => !w.element,
		);
		expect(opened).toMatchObject({ type: "draw", configured: "sams-drawing" });
		core.stop();
	});

	it("sets up apps only from the admin remote: the panel's Dock tab points there", async () => {
		const { wrapper } = await mountApp();
		const settings = await openSettings(wrapper, "Dock");
		expect(settings.get('[data-dock-settings="admin-note"]').text()).toContain(
			"admin remote",
		);
		const tabs = settings.findAll('[role="tab"]').map((b) => b.text());
		expect(tabs.some((tab) => tab.startsWith("Apps"))).toBe(false);
	});
});
