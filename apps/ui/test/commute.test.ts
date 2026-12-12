import { inProcessLauncher, type StoredConfiguredWidget } from "@skyhold/core";
import type { PluginDefinition } from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountApp, openSettings, settle } from "./helpers";

const ui = { channel: "ui", source: "ui" } as const;
afterEach(() => {
	vi.useRealTimers();
	document.body.innerHTML = "";
});

const soon = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
const plugin = (
	id: string,
	lines: string[],
	boards: boolean,
): PluginDefinition => ({
	pluginId: id,
	version: "0",
	provides: ["travel.time", "transit.status", "transit.departures"],
	start(ctx) {
		if (id === "ha")
			ctx.publish("travel.time", {
				destinations: [
					{
						name: "Work",
						minutes: 30,
						usualMinutes: 24,
						updatedAt: "2026-01-01T08:00:00Z",
					},
				],
			});
		ctx.publish("transit.status", {
			lines: lines.map((l) => ({
				id: l,
				name: l,
				status: l === "jubilee" ? "minor-delays" : "good",
				updatedAt: "2026-01-01T08:00:00Z",
				...(l === "route" ? { scope: "operator" } : {}),
			})),
			attribution: ["Powered by " + id],
		});
		if (boards)
			ctx.publish("transit.departures", {
				boards: [
					{
						id: "west",
						name: "Waterloo",
						updatedAt: soon(0),
						withoutPlatform: 2,
						departures: [
							{
								id: "1",
								destination: "Stanmore",
								state: "predicted",
								expectedAt: soon(2.5),
								platform: "5",
							},
							{
								id: "2",
								destination: "Woking",
								state: "cancelled",
								scheduledAt: soon(5),
							},
							{
								id: "3",
								destination: "Surbiton",
								state: "delayed",
								scheduledAt: soon(6),
							},
							{
								id: "4",
								destination: "Hidden",
								state: "on-time",
								scheduledAt: soon(9),
							},
						],
					},
					{
						id: "one",
						name: "Northbound",
						platforms: ["1"],
						updatedAt: soon(0),
						departures: [
							{
								id: "5",
								destination: "Blackfriars",
								state: "on-time",
								scheduledAt: soon(7),
								platform: "1",
							},
						],
					},
					{
						id: "old",
						name: "Vauxhall",
						departures: [],
						problem: "unavailable",
					},
				],
			});
	},
});

async function open(
	options: Record<string, unknown> = {},
	widgets: StoredConfiguredWidget[] = [],
) {
	const app = await mountApp({
		pluginLauncher: inProcessLauncher({
			ha: () => plugin("ha", ["central"], false),
			uk: () => plugin("uk", ["jubilee", "route"], true),
		}),
	});
	const { core, wrapper } = app;
	for (const id of ["ha", "uk"])
		core.plugins.add({
			instanceId: id,
			pluginId: id,
			entry: "x",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: "",
		});
	core.settings.update({ widgets });
	await settle();
	const configure = async (patch: Record<string, unknown>) => {
		const band = core.widgets
			.currentLayout()
			.bands.find((b) => b.slots.some((s) => s.element === "commute"))!;
		const slot = band.slots.find((s) => s.element === "commute")!;
		await core.invoke("layout.edit", { active: true }, ui);
		const r = await core.invoke(
			"layout.configure",
			{ bandId: band.id, slotId: slot.id, options: patch },
			ui,
		);
		expect(r.status).toBe("ok");
		await core.invoke("layout.edit", { active: false }, ui);
		await settle();
	};
	await configure({ rotate: false, ...options });
	const page = () =>
		wrapper.get("[data-commute-shown]").attributes("data-commute-shown");
	const next = () =>
		wrapper.get(".commute [data-glance-next]").trigger("click").then(settle);
	const lines = () =>
		wrapper
			.get("[data-commute-shown]")
			.findAll("[data-commute-line]")
			.map((l) => l.attributes("data-commute-line"));
	const text = () => wrapper.get("[data-commute-shown]").text();
	return { ...app, configure, page, next, lines, text };
}

describe("Commute element", () => {
	it("goes round travel times, line status and departures", async () => {
		const { core, wrapper, page, next, text, lines } = await open();
		expect(page()).toBe("times");
		expect(text()).toContain("6 min slower");
		await next();
		expect(page()).toBe("status");
		expect(lines()).toEqual(["ha/central", "uk/jubilee", "uk/route"]);
		expect(text()).toContain("Minor delays");
		expect(text()).toContain("Whole company");
		await next();
		expect(page()).toBe("departures");
		expect(text()).toMatch(/2 min\s*Stanmore/);
		expect(text()).toContain("Plat 5");
		// One platform: said once, in the heading.
		const one = wrapper.get(
			'[data-commute-shown] [data-commute-board="uk/one"]',
		);
		expect(one.text().match(/Plat 1/g)).toHaveLength(1);
		expect(one.get("h3").text()).toContain("Plat 1");
		expect(text()).toContain("Cancelled");
		expect(text()).toContain("Delayed");
		expect(text()).toContain("2 more without a platform yet");
		// Three trains for each board unless chosen otherwise.
		expect(text()).not.toContain("Hidden");
		expect(text()).toContain("No live departures");
		expect(text()).toContain("Live times are not available right now");
		// Credits are in system settings, not here.
		expect(text()).not.toContain("Powered by");
		await next();
		expect(page()).toBe("times");
		core.stop();
	});

	it("leaves out pages that are off, and starts on the chosen page", async () => {
		const { core, page, next, configure } = await open({
			showStatus: false,
			page: "departures",
		});
		expect(page()).toBe("departures");
		await next();
		expect(page()).toBe("times");
		await next();
		expect(page()).toBe("departures");
		// The chosen page is off: the first one that is on.
		await configure({ showDepartures: false });
		expect(page()).toBe("times");
		core.stop();
	});

	it("with the carousel off shows only its page, even one turned off in the carousel", async () => {
		const { core, wrapper, page } = await open({
			carousel: false,
			page: "status",
			showStatus: false,
		});
		expect(page()).toBe("status");
		expect(wrapper.find(".commute [data-glance-next]").exists()).toBe(false);
		expect(wrapper.findAll(".commute__page")).toHaveLength(1);
		core.stop();
	});

	it("shows its app's sources and items only, and says so when the app is removed", async () => {
		const { core, wrapper, configure, lines } = await open(
			{ carousel: false, page: "status" },
			[
				{
					id: "sam",
					type: "commute",
					name: "Sam",
					sources: { "transit.status": { mode: "all", instances: ["uk"] } },
					items: {
						"transit.status": [
							{ instance: "uk", id: "route" },
							{ instance: "uk", id: "gone" },
						],
					},
				},
			],
		);
		expect(lines()).toHaveLength(3);
		await configure({ app: ["sam"] });
		expect(lines()).toEqual(["uk/route", "uk/gone"]);
		expect(wrapper.get('[data-commute-line="uk/gone"]').text()).toContain(
			"Not available",
		);
		core.settings.update({ widgets: [] });
		await settle();
		expect(wrapper.find("[data-commute-gone]").exists()).toBe(true);
		core.stop();
	});

	it("shows two apps at once, with different lines and boards from one instance", async () => {
		const app = (id: string, line: string, board: string) => ({
			id,
			type: "commute",
			name: id,
			items: {
				"transit.status": [{ instance: "uk", id: line }],
				"transit.departures": [{ instance: "uk", id: board }],
			},
		});
		const { core, wrapper } = await open({}, [
			app("sam", "jubilee", "west"),
			app("alex", "route", "one"),
		]);
		const slots = () =>
			core.widgets
				.currentLayout()
				.bands.flatMap((b) => b.slots.map((slot) => ({ band: b.id, slot })))
				.filter((s) => s.slot.element === "commute");
		await core.invoke("layout.edit", { active: true }, ui);
		expect(
			(
				await core.invoke(
					"layout.insert",
					{ type: "commute", into: { bandId: slots()[0]!.band, index: 3 } },
					ui,
				)
			).status,
		).toBe("ok");
		expect(slots()).toHaveLength(2);
		const show = async (page: string) => {
			await core.invoke("layout.edit", { active: true }, ui);
			for (const [i, name] of ["sam", "alex"].entries()) {
				const { band, slot } = slots()[i]!;
				await core.invoke(
					"layout.configure",
					{
						bandId: band,
						slotId: slot.id,
						options: { app: [name], carousel: false, page },
					},
					ui,
				);
			}
			await core.invoke("layout.edit", { active: false }, ui);
			await settle();
			return (attribute: string) =>
				wrapper
					.findAll("[data-commute-shown]")
					.map((p) =>
						p.findAll(`[${attribute}]`).map((e) => e.attributes(attribute)),
					);
		};
		expect((await show("status"))("data-commute-line")).toEqual([
			["uk/jubilee"],
			["uk/route"],
		]);
		expect((await show("departures"))("data-commute-board")).toEqual([
			["uk/west"],
			["uk/one"],
		]);
		core.stop();
	});

	it("never offers Commute as an app to open", async () => {
		const { core, wrapper } = await open();
		core.settings.update({ showUnavailableApps: true });
		await wrapper.get('[data-dock="apps"]').trigger("click");
		await settle();
		expect(wrapper.find('[data-app="commute"]').exists()).toBe(false);
		core.stop();
	});

	it("drops a plugin's credits as soon as it is turned off, and the section with the last", async () => {
		const { core, wrapper } = await open();
		const dialog = await openSettings(wrapper, "System");
		const credits = () => dialog.find("[data-credits]");
		// Turning an instance off, or deleting it, removes it from the host.
		await core.plugins.remove("uk");
		await settle();
		expect(credits().text()).toContain("Powered by ha");
		expect(credits().text()).not.toContain("Powered by uk");
		await core.plugins.remove("ha");
		await settle();
		expect(credits().exists()).toBe(false);
		core.stop();
	});

	it("lists the credits in Settings, System", async () => {
		const { core, wrapper } = await open();
		const dialog = await openSettings(wrapper, "System");
		const credits = dialog.get("[data-credits]").text();
		expect(credits).toContain("Data credits");
		expect(credits).toContain("Powered by ha");
		expect(credits).toContain("Powered by uk");
		core.stop();
	});
});
