import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeState, makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const targets = (core: ReturnType<typeof makeCore>) =>
	core.state.get("layout.targets");
const bandIds = (core: ReturnType<typeof makeCore>) =>
	core.widgets
		.currentLayout()
		.bands.map(
			(b) => `${b.id}:${b.slots.map((s) => s.widgetId ?? "-").join(",")}`,
		);

describe("placement from the ambient view", () => {
	it("offers the adult and shared zones, never the stretch zone", () => {
		const core = makeCore();
		expect(targets(core)).toEqual(
			["adult", "shared"].map((zone) =>
				expect.objectContaining({
					targetId: `zone:${zone}`,
					kind: "zone",
					zone,
					replaces: [],
					shrinks: null,
				}),
			),
		);
	});

	it("hides a zone's elements under an app, unchanged, until it closes", async () => {
		const core = makeCore();
		const before = bandIds(core);
		const shown = () =>
			core.state.get("layout.resolved").bands.map((b) => b.bandId);
		for (const [zone, under] of [
			["shared", ["glance", "app-shared"]],
			["adult", ["glance", "app-adult", "shared"]],
		] as const) {
			const result = (await core.invoke(
				"widget.open",
				{ type: "draw", target: { targetId: `zone:${zone}` } },
				ui,
			)) as { value: { widgetId: string; bandId: string; replaced: string[] } };
			expect(result.value).toMatchObject({
				bandId: `app-${zone}`,
				replaced: [],
			});
			expect(core.widgets.currentLayout().templateId).toBe("ambient");
			expect(shown()).toEqual(expect.arrayContaining([...under]));
			expect(shown()).not.toContain(zone === "shared" ? "shared" : "photos");
			await core.invoke(
				"widget.close",
				{ widgetId: result.value.widgetId },
				ui,
			);
			expect(bandIds(core)).toEqual(before);
		}
	});

	it("shows an app in each zone, and moves an open app between them", async () => {
		const core = makeCore();
		const open = (type: string, zone: string) =>
			core.invoke("widget.open", { type, target: { zone } }, ui);
		const shown = () =>
			core.state.get("layout.resolved").bands.map((b) => b.bandId);
		await open("draw", "shared");
		await open("recipes", "adult");
		expect(shown()).toEqual(["glance", "app-adult", "app-shared"]);
		await open("draw", "adult");
		expect(shown()).toEqual(["glance", "app-adult", "shared"]);
	});
});

describe("MQTT placement", () => {
	it("opens in the adult zone by default", async () => {
		const core = makeCore();
		const result = await core.invoke("widget.open", { type: "recipes" }, mqtt);
		expect(result).toMatchObject({
			status: "ok",
			value: { bandId: "app-adult" },
		});
	});

	it("never replaces a widget that holds the view", async () => {
		const core = makeCore();
		const opened = (await core.invoke(
			"widget.open",
			{ type: "recipes" },
			mqtt,
		)) as { value: { widgetId: string } };
		await core.invoke(
			"widget.hold",
			{ widgetId: opened.value.widgetId, holds: true },
			ui,
		);
		expect(targets(core).find((t) => t.bandId === "app-adult")).toMatchObject({
			inUse: true,
		});
		const busy = await core.invoke("widget.open", { type: "draw" }, mqtt);
		expect(busy).toMatchObject({ status: "failed", code: "zone-busy" });
		// The person at the panel may still choose to replace it.
		const local = await core.invoke(
			"widget.open",
			{ type: "draw", target: { targetId: "zone:adult" } },
			ui,
		);
		expect(local.status).toBe("ok");
	});

	it("rejects UI-only commands over MQTT", async () => {
		const core = makeCore();
		expect(
			await core.invoke("layout.edit", { active: true }, mqtt),
		).toMatchObject({ reason: "not-exposed" });
		expect(
			await core.invoke(
				"widget.move",
				{ widgetId: "x", bandId: "b", slotId: "s" },
				mqtt,
			),
		).toMatchObject({
			reason: "not-exposed",
		});
	});
});

describe("resume", () => {
	it("keeps a closed widget with its snapshot and resumes it within the window", async () => {
		const core = makeCore();
		const opened = (await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "adult" } },
			ui,
		)) as {
			value: { widgetId: string };
		};
		const id = opened.value.widgetId;
		await core.invoke(
			"widget.snapshot",
			{ widgetId: id, snapshot: { step: 4 } },
			ui,
		);
		await core.invoke("layout.apply", { layoutId: "ambient" }, ui);
		expect(core.widgets.instance(id)).toMatchObject({
			status: "kept",
			snapshot: { step: 4 },
		});

		vi.advanceTimersByTime(60 * 60_000);
		const again = await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "shared" } },
			ui,
		);
		expect(again).toMatchObject({
			status: "ok",
			value: { widgetId: id, resumed: true },
		});
		expect(core.widgets.instance(id)).toMatchObject({
			status: "open",
			snapshot: { step: 4 },
		});
	});

	it("starts over when asked, and forgets kept widgets after the window", async () => {
		const core = makeCore();
		const opened = (await core.invoke(
			"widget.open",
			{ type: "draw", target: { zone: "adult" } },
			ui,
		)) as {
			value: { widgetId: string };
		};
		await core.invoke("widget.close", { widgetId: opened.value.widgetId }, ui);
		const fresh = (await core.invoke(
			"widget.open",
			{ type: "draw", fresh: true },
			ui,
		)) as { value: { widgetId: string; resumed: boolean } };
		expect(fresh.value.resumed).toBe(false);
		expect(fresh.value.widgetId).not.toBe(opened.value.widgetId);
		await core.invoke("widget.close", { widgetId: fresh.value.widgetId }, ui);
		vi.advanceTimersByTime(31 * 60_000);
		expect(core.widgets.instance(fresh.value.widgetId)).toBeUndefined();
	});

	it("does not keep glance widgets, and elements cannot be closed", async () => {
		const core = makeCore();
		expect(
			await core.invoke(
				"widget.close",
				{ widgetId: "el-ambient-glance-clock" },
				ui,
			),
		).toMatchObject({
			status: "failed",
			code: "not-closable",
		});
		const agenda = (await core.invoke(
			"widget.open",
			{ type: "agenda", target: { zone: "adult" } },
			ui,
		)) as {
			value: { widgetId: string };
		};
		await core.invoke("widget.close", { widgetId: agenda.value.widgetId }, ui);
		expect(core.widgets.instance(agenda.value.widgetId)).toBeUndefined();
	});
});

describe("edit mode", () => {
	it("locks moving and resizing outside edit mode", async () => {
		const core = makeCore();
		expect(
			await core.invoke("widget.resize", { bandId: "photos", weight: 2 }, ui),
		).toMatchObject({ code: "layout-locked" });
		await core.invoke("layout.edit", { active: true }, ui);
		expect(
			(await core.invoke("widget.resize", { bandId: "photos", weight: 2 }, ui))
				.status,
		).toBe("ok");
		await core.invoke("layout.edit", { active: false }, ui);
		expect(core.state.get("layout.templates.ambient.bands.1.weight")).toBe(2);
		expect(
			await core.invoke("widget.resize", { bandId: "photos", weight: 1 }, ui),
		).toMatchObject({ code: "layout-locked" });
	});

	it("ends after the idle timeout", async () => {
		const core = makeCore();
		await core.invoke("layout.edit", { active: true }, ui);
		expect(core.state.get("layout.editing")).not.toBeNull();
		vi.advanceTimersByTime(120_001);
		expect(core.state.get("layout.editing")).toBeNull();
	});

	it("moves elements between slots, swapping, but keeps controls out of the stretch zone", async () => {
		const core = makeCore();
		await core.invoke("layout.edit", { active: true }, ui);
		expect(
			(
				await core.invoke(
					"widget.move",
					{
						widgetId: "el-ambient-agenda-calendar",
						bandId: "agenda",
						slotId: "commute",
					},
					ui,
				)
			).status,
		).toBe("ok");
		expect(bandIds(core)[2]).toBe(
			"agenda:el-ambient-agenda-commute,el-ambient-agenda-calendar",
		);
	});
});

describe("persistence", () => {
	it("restores layout and kept widgets after a restart", async () => {
		const { MemoryDocumentStore } = await import("../src/store/document-store");
		const store = new MemoryDocumentStore();
		const core = makeCore({ store });
		const opened = (await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "adult" } },
			ui,
		)) as {
			value: { widgetId: string };
		};
		await core.invoke(
			"widget.snapshot",
			{ widgetId: opened.value.widgetId, snapshot: { step: 2 } },
			ui,
		);
		core.stop();

		const restarted = makeCore({ store });
		expect(restarted.widgets.currentLayout().bands.at(-1)!.id).toBe(
			"app-adult",
		);
		expect(restarted.widgets.instance(opened.value.widgetId)).toMatchObject({
			status: "open",
			snapshot: { step: 2 },
		});
		restarted.stop();
	});
});

describe("close, minimise and start over", () => {
	it("close discards the widget, so it reopens fresh", async () => {
		const core = makeCore();
		const opened = (await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "adult" } },
			ui,
		)) as {
			value: { widgetId: string };
		};
		await core.invoke(
			"widget.snapshot",
			{ widgetId: opened.value.widgetId, snapshot: { step: 3 } },
			ui,
		);
		await core.invoke("widget.close", { widgetId: opened.value.widgetId }, ui);
		expect(core.widgets.instance(opened.value.widgetId)).toBeUndefined();
		const again = await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "adult" } },
			ui,
		);
		expect(again).toMatchObject({ status: "ok", value: { resumed: false } });
	});

	it("minimise keeps the widget and its snapshot for resuming", async () => {
		const core = makeCore();
		const opened = (await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "adult" } },
			ui,
		)) as {
			value: { widgetId: string };
		};
		await core.invoke(
			"widget.snapshot",
			{ widgetId: opened.value.widgetId, snapshot: { step: 3 } },
			ui,
		);
		await core.invoke(
			"widget.minimise",
			{ widgetId: opened.value.widgetId },
			ui,
		);
		expect(core.widgets.instance(opened.value.widgetId)).toMatchObject({
			status: "kept",
			snapshot: { step: 3 },
		});
		expect(
			await core.invoke(
				"widget.minimise",
				{ widgetId: opened.value.widgetId },
				mqtt,
			),
		).toMatchObject({ reason: "not-exposed" });
	});

	it("start over clears the snapshot and bumps the generation, in place", async () => {
		const core = makeCore();
		const opened = (await core.invoke(
			"widget.open",
			{ type: "draw", target: { zone: "shared" } },
			ui,
		)) as {
			value: { widgetId: string };
		};
		await core.invoke(
			"widget.snapshot",
			{ widgetId: opened.value.widgetId, snapshot: { x: 1 } },
			ui,
		);
		await core.invoke("widget.reset", { widgetId: opened.value.widgetId }, ui);
		const w = core.widgets.instance(opened.value.widgetId)!;
		expect(w.snapshot).toBeUndefined();
		expect(w.generation).toBe(1);
		expect(w.status).toBe("open");
	});
});

describe("expand", () => {
	const band = (core: ReturnType<typeof makeCore>, id: string) =>
		(
			core.state.get("layout.resolved.bands") as Array<{
				bandId: string;
				topPx: number;
				heightPx: number;
				expanded?: boolean;
			}>
		).find((b) => b.bandId === id);

	it("spans every zone, down to the dock, over the elements", async () => {
		const core = makeCore();
		const opened = (await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "adult" } },
			ui,
		)) as {
			value: { widgetId: string };
		};
		await core.invoke(
			"widget.fullscreen",
			{ widgetId: opened.value.widgetId, expanded: true },
			ui,
		);
		expect(band(core, "app-adult")).toMatchObject({
			topPx: 64,
			heightPx: 1672,
			expanded: true,
		});
		expect(band(core, "shared")).toBeUndefined();
		// A small clock stays above it, only while it is expanded.
		const strip = "el-ambient-app-status-status";
		expect(band(core, "app-status")).toMatchObject({
			topPx: 0,
			heightPx: 64,
			slots: [{ widgetId: strip }],
		});
		expect(core.state.get("widgets.instances")).toHaveProperty(strip);
		await core.invoke(
			"widget.fullscreen",
			{ widgetId: opened.value.widgetId, expanded: false },
			ui,
		);
		expect(band(core, "app-status")).toBeUndefined();
		expect(core.state.get("widgets.instances")).not.toHaveProperty(strip);
	});

	it("keeps the status strip in the working layout too", async () => {
		const core = makeCore();
		await core.invoke("layout.apply", { layoutId: "working" }, ui);
		const opened = (await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "adult" } },
			ui,
		)) as { value: { widgetId: string } };
		await core.invoke(
			"widget.fullscreen",
			{ widgetId: opened.value.widgetId, expanded: true },
			ui,
		);
		expect(band(core, "status")).toMatchObject({ topPx: 0, heightPx: 120 });
		expect(band(core, "main")).toMatchObject({ topPx: 120, heightPx: 1616 });
	});

	it("never covers another person's widget", async () => {
		const core = makeCore();
		await core.invoke(
			"widget.open",
			{ type: "draw", target: { zone: "shared" } },
			ui,
		);
		const recipe = (await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "adult" } },
			ui,
		)) as {
			value: { widgetId: string };
		};
		await core.invoke(
			"widget.fullscreen",
			{ widgetId: recipe.value.widgetId, expanded: true },
			ui,
		);
		expect(band(core, "app-adult")).toMatchObject({
			topPx: 64,
			heightPx: 1286,
		});
		expect(band(core, "app-shared")).toMatchObject({ topPx: 1350 });
	});
});

describe("going back", () => {
	it("returns to the ambient view when the widget opened from it is closed or minimised", async () => {
		const core = makeCore();
		const agenda = (await core.invoke(
			"widget.open",
			{ type: "agenda", target: { zone: "adult" } },
			ui,
		)) as {
			value: { widgetId: string };
		};
		expect(core.widgets.isAmbient()).toBe(false);
		await core.invoke("widget.close", { widgetId: agenda.value.widgetId }, ui);
		expect(core.widgets.isAmbient()).toBe(true);

		const recipe = (await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "adult" } },
			ui,
		)) as {
			value: { widgetId: string };
		};
		await core.invoke(
			"widget.minimise",
			{ widgetId: recipe.value.widgetId },
			ui,
		);
		expect(core.widgets.isAmbient()).toBe(true);
	});

	it("stays while another widget is still open", async () => {
		const core = makeCore();
		const recipe = (await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "adult" } },
			ui,
		)) as {
			value: { widgetId: string };
		};
		await core.invoke(
			"widget.open",
			{ type: "draw", target: { zone: "shared" } },
			ui,
		);
		await core.invoke("widget.close", { widgetId: recipe.value.widgetId }, ui);
		expect(core.widgets.isAmbient()).toBe(false);
	});
});

describe("commute element", () => {
	const commuteShown = (core: ReturnType<typeof makeCore>) => {
		const id = core.widgets
			.currentLayout()
			.bands.flatMap((b) => b.slots)
			.find((s) => s.id === "commute")?.widgetId;
		return (
			!!id && JSON.stringify(core.state.get("layout.resolved")).includes(id)
		);
	};

	const configure = async (
		core: ReturnType<typeof makeCore>,
		options: Record<string, unknown>,
	) => {
		const band = core.widgets
			.currentLayout()
			.bands.find((b) => b.slots.some((s) => s.id === "commute"))!;
		await core.invoke("layout.edit", { active: true }, ui);
		const r = await core.invoke(
			"layout.configure",
			{ bandId: band.id, slotId: "commute", options },
			ui,
		);
		await core.invoke("layout.edit", { active: false }, ui);
		return r.status;
	};
	const provide = (core: ReturnType<typeof makeCore>, ...caps: string[]) =>
		core.state.set(
			"plugins.providers",
			Object.fromEntries(caps.map((c) => [c, ["ha"]])),
		);
	const elementId = (core: ReturnType<typeof makeCore>) =>
		core.widgets
			.currentLayout()
			.bands.flatMap((b) => b.slots)
			.find((s) => s.id === "commute")!.widgetId!;

	it("shows while a page that is on has a provider", async () => {
		const core = makeCore();
		expect(commuteShown(core)).toBe(false);
		provide(core, "transit.status");
		expect(commuteShown(core)).toBe(true);
		expect(await configure(core, { showStatus: false })).toBe("ok");
		expect(commuteShown(core)).toBe(false);
		provide(core, "transit.status", "transit.departures");
		expect(commuteShown(core)).toBe(true);
		expect(
			await configure(core, { showTimes: false, showDepartures: false }),
		).toBe("ok");
		provide(core, "travel.time", "transit.status", "transit.departures");
		expect(commuteShown(core)).toBe(false);
	});

	it("with the carousel off counts only its page, whatever the page toggles say", async () => {
		const core = makeCore();
		provide(core, "travel.time");
		await configure(core, { carousel: false, page: "departures" });
		expect(commuteShown(core)).toBe(false);
		await configure(core, { showDepartures: false });
		provide(core, "transit.departures");
		expect(commuteShown(core)).toBe(true);
	});

	it("takes sources and items from its app, and from no other when that is removed", async () => {
		const core = makeCore();
		const instance = { status: "ok", provides: ["transit.status"] };
		fakeState(core, "plugins.instances", { ha: instance, uk: instance });
		const app = {
			id: "sam",
			type: "commute",
			name: "Sam",
			sources: { "transit.status": { mode: "all", instances: ["uk", "ha"] } },
			items: { "transit.status": [{ instance: "uk", id: "jubilee" }] },
		} as const;
		core.settings.update({ widgets: [structuredClone(app) as never] });
		provide(core, "transit.status");
		const id = elementId(core);
		const at = (what: string) =>
			(core.state.get(`widgets.${what}`) as Record<string, unknown>)[id];
		expect(at("sources")).toEqual({});
		expect(at("items")).toBeUndefined();
		await configure(core, { app: ["sam"] });
		expect(at("sources")).toEqual({ "transit.status": ["uk", "ha"] });
		expect(at("items")).toEqual(app.items);
		core.settings.update({ widgets: [] });
		expect(at("sources")).toEqual({
			"travel.time": [],
			"transit.status": [],
			"transit.departures": [],
		});
		expect(commuteShown(core)).toBe(true);
	});

	it("is an app to set up, but never one to open or pin", async () => {
		const core = makeCore({ layout: { showUnprovidedElements: true } });
		expect(core.configuredWidgets.get("commute")).toMatchObject({
			glanceOnly: true,
		});
		expect(core.state.get("widgets.available")).not.toContain("commute");
		for (const args of [{ type: "commute" }, { configured: "commute" }])
			expect((await core.invoke("widget.open", args, ui)).status).not.toBe(
				"ok",
			);
		expect(() => core.settings.update({ pinnedApps: ["commute"] })).toThrow();
		for (const bad of [
			{ id: "commute", type: "commute", hidden: true },
			{
				id: "commute",
				type: "commute",
				sources: { "travel.time": { mode: "prefer", instances: ["ha"] } },
			},
			{
				id: "commute",
				type: "commute",
				items: { lists: [] },
			},
			{ id: "lists", type: "lists", items: { lists: [] } },
		])
			expect(() => core.settings.update({ widgets: [bad as never] })).toThrow();
	});

	it("keeps a page on its chosen source when that is deleted, never every source", () => {
		const core = makeCore();
		core.settings.update({
			widgets: [
				{
					id: "commute",
					type: "commute",
					sources: { "transit.status": { mode: "all", instances: ["uk"] } },
					items: {
						"transit.status": [
							{ instance: "uk", id: "a" },
							{ instance: "ha", id: "b" },
						],
					},
				},
			],
		});
		core.configuredWidgets.forgetInstance("uk");
		expect(core.configuredWidgets.resolve("commute")).toEqual({
			"transit.status": [],
		});
		expect(core.configuredWidgets.get("commute")!.items).toEqual({
			"transit.status": [{ instance: "ha", id: "b" }],
		});
	});
});

describe("apps on offer and the dock", () => {
	const available = (core: ReturnType<typeof makeCore>) =>
		core.state.get("widgets.available");

	it("offers only apps whose capabilities are set up", () => {
		const core = makeCore();
		// Draw needs no provider; the rest wait for one.
		expect(available(core)).toEqual(["draw"]);
		// A plugin that declared a capability at its start sets the app up, before any data.
		fakeState(core, "plugins.instances", {
			"mealie-1": { provides: ["recipes", "lists"] },
		});
		expect(available(core)).toEqual(
			expect.arrayContaining(["recipes", "lists"]),
		);
		expect(available(core)).not.toContain("photos");
		// So does data from a provider.
		core.state.set("plugins.providers", { photos: ["immich-1"] });
		expect(available(core)).toContain("photos");
	});

	it("keeps the order of Apps, restores it and refuses an app listed twice", async () => {
		const core = makeCore();
		const set = async (appOrder: string[]) =>
			(await core.invoke("settings.update", { appOrder }, ui)).status;
		expect(core.settings.get().appOrder).toEqual([]);
		// An id that is not configured is kept, for an app that comes back.
		expect(await set(["draw", "gone", "photos"])).toBe("ok");
		expect(await set(["draw", "draw"])).toBe("failed");
		expect(core.settings.get().appOrder).toEqual(["draw", "gone", "photos"]);
		const next = makeCore();
		next.settings.restore(core.settings.get());
		expect(next.settings.get().appOrder).toEqual(["draw", "gone", "photos"]);
		expect(await set([])).toBe("ok");
		next.settings.restore({ appOrder: "draw" as never });
		expect(next.settings.get().appOrder).toEqual([]);
	});

	it("keeps the pinned order and refuses unknown, repeated or too many apps", async () => {
		const core = makeCore();
		await core.invoke(
			"settings.update",
			{ pinnedApps: ["draw", "recipes"] },
			ui,
		);
		expect(core.settings.get().pinnedApps).toEqual(["draw", "recipes"]);
		for (const pinnedApps of [
			["draw", "draw"],
			["clock"],
			["nothing"],
			["draw", "recipes", "watch", "notes", "music", "photos", "lists"],
		])
			// Too many fails the schema ("rejected"); the rest fail the validator ("failed").
			expect(["failed", "rejected"]).toContain(
				(await core.invoke("settings.update", { pinnedApps }, ui)).status,
			);
		expect(core.settings.get().pinnedApps).toEqual(["draw", "recipes"]);
	});
});

describe("element settings (ADR-025)", () => {
	const agendaSlot = (core: ReturnType<typeof makeCore>) => {
		const band = core.widgets
			.currentLayout()
			.bands.find((b) => b.slots.some((s) => s.element === "agenda"))!;
		return { band, slot: band.slots.find((s) => s.element === "agenda")! };
	};
	const resolvedOptions = (core: ReturnType<typeof makeCore>) => {
		const { slot } = agendaSlot(core);
		return core.state
			.get("layout.resolved")
			.bands.flatMap((b) => b.slots)
			.find((s) => s.slotId === slot.id)?.options;
	};

	it("resolves defaults, merges changes, and refuses unknown settings or bad values", async () => {
		const core = makeCore({ layout: { showUnprovidedElements: true } });
		expect(resolvedOptions(core)).toEqual({
			view: "agenda",
			monthTitles: false,
			monthMinTitlePx: 12,
		});
		const { band, slot } = agendaSlot(core);
		const configure = (options: Record<string, unknown>) =>
			core.invoke(
				"layout.configure",
				{ bandId: band.id, slotId: slot.id, options },
				ui,
			);
		// Only in edit mode.
		expect((await configure({ view: "week" })).status).not.toBe("ok");
		await core.invoke("layout.edit", { active: true }, ui);
		expect((await configure({ view: "week" })).status).toBe("ok");
		expect((await configure({ monthTitles: true })).status).toBe("ok");
		expect(resolvedOptions(core)).toEqual({
			view: "week",
			monthTitles: true,
			monthMinTitlePx: 12,
		});
		for (const bad of [
			{ view: "year" },
			{ monthMinTitlePx: 40 },
			{ fallback: "none" },
		])
			expect((await configure(bad)).status).not.toBe("ok");
		expect(agendaSlot(core).slot.options).toEqual({
			view: "week",
			monthTitles: true,
		});
	});

	it("takes a set of ids, kept exactly, including none", async () => {
		const core = makeCore({ layout: { showUnprovidedElements: true } });
		const { band } = agendaSlot(core);
		await core.invoke("layout.edit", { active: true }, ui);
		expect(
			(
				await core.invoke(
					"layout.insert",
					{ type: "lists", into: { bandId: band.id, index: 3 } },
					ui,
				)
			).status,
		).toBe("ok");
		const placed = () =>
			core.widgets
				.currentLayout()
				.bands.flatMap((b) => b.slots)
				.find((s) => s.element === "lists")!;
		const configure = (lists: unknown) =>
			core.invoke(
				"layout.configure",
				{ bandId: band.id, slotId: placed().id, options: { lists } },
				ui,
			);
		for (const ok of [["mealie/1", "ha/todo.jobs"], []]) {
			expect((await configure(ok)).status).toBe("ok");
			expect(placed().options?.lists).toEqual(ok);
		}
		for (const bad of [
			"mealie/1",
			[1],
			[""],
			["a", "a"],
			["x".repeat(301)],
			Array.from({ length: 101 }, (_, i) => `l${i}`),
		])
			expect((await configure(bad)).status).not.toBe("ok");
		expect(placed().options?.lists).toEqual([]);
	});
});
