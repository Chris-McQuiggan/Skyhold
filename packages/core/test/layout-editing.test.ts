import { afterEach, describe, expect, it, vi } from "vitest";
import { makeCore, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

type Core = ReturnType<typeof makeCore>;

const layout = (core: Core) =>
	core.widgets
		.currentLayout()
		.bands.map(
			(b) =>
				`${b.zone}/${b.id}:${b.slots.map((s) => s.element ?? "-").join(",")}`,
		);
const resolved = (core: Core) => core.state.get("layout.resolved");
const edit = (core: Core) => core.invoke("layout.edit", { active: true }, ui);
const done = (core: Core) => core.invoke("layout.edit", { active: false }, ui);

describe("placing and removing elements (ADR-024)", () => {
	const place = (core: Core, type: string, bandId: string) =>
		core.invoke("layout.insert", { type, into: { bandId, index: 3 } }, ui);

	it("adds elements at the end of a band up to three, and saves them on Done", async () => {
		const core = makeCore();
		await edit(core);
		expect(await place(core, "weather", "agenda")).toMatchObject({
			status: "ok",
			value: { bandId: "agenda" },
		});
		expect(await place(core, "weather", "agenda")).toMatchObject({
			code: "band-full",
		});
		await done(core);
		expect(layout(core)[2]).toBe("adult/agenda:agenda,commute,weather");
		expect(
			core.state.get("layout.templates.ambient.bands.2.slots.2.element"),
		).toBe("weather");
	});

	it("lets the user place any element in any zone, but shows it once unless it allows more", async () => {
		const core = makeCore();
		await edit(core);
		// Now playing has controls; the stretch zone is not recommended for it, but allowed.
		expect(await place(core, "now-playing", "glance")).toMatchObject({
			code: "already-shown",
		});
		for (const at of [
			{ bandId: "shared", slotId: "now-playing" },
			{ bandId: "glance", slotId: "assistant" },
		])
			await core.invoke("layout.remove", at, ui);
		expect((await place(core, "now-playing", "glance")).status).toBe("ok");
		expect(await place(core, "clock", "photos")).toMatchObject({
			code: "already-shown",
		});
		expect(await place(core, "status-strip", "photos")).toMatchObject({
			code: "not-an-element",
		});
	});

	it("removes an element, its slot and its instance, and can undo it", async () => {
		const core = makeCore();
		await edit(core);
		await core.invoke(
			"layout.remove",
			{ bandId: "agenda", slotId: "commute" },
			ui,
		);
		expect(layout(core)[2]).toBe("adult/agenda:agenda");
		expect(core.widgets.instance("el-ambient-agenda-commute")).toBeUndefined();
		expect(core.state.get("layout.editing.canUndo")).toBe(true);
		await core.invoke("layout.undo", {}, ui);
		expect(layout(core)[2]).toBe("adult/agenda:agenda,commute");
		expect(core.widgets.instance("el-ambient-agenda-commute")).toBeDefined();
		expect(await core.invoke("layout.undo", {}, ui)).toMatchObject({
			code: "nothing-to-undo",
		});
	});

	it("never removes a widget someone opened", async () => {
		const core = makeCore();
		await core.invoke(
			"widget.open",
			{ type: "draw", target: { targetId: "zone:shared" } },
			ui,
		);
		await edit(core);
		const bandId = "app-shared";
		expect(
			await core.invoke("layout.remove", { bandId, slotId: bandId }, ui),
		).toMatchObject({ code: "widget-open" });
		expect(
			await core.invoke("layout.remove-band", { bandId }, ui),
		).toMatchObject({ code: "widget-open" });
		expect(
			await core.invoke(
				"layout.insert",
				{ type: "lights", into: { bandId, index: 0 } },
				ui,
			),
		).toMatchObject({ code: "widget-open" });
	});

	it("edits the whole layout under an open app, which stays and is never saved", async () => {
		const core = makeCore();
		const before = layout(core);
		await core.invoke(
			"widget.open",
			{ type: "draw", target: { zone: "shared" } },
			ui,
		);
		await edit(core);
		const shown = () => resolved(core).bands.filter((b) => !b.suspended);
		expect(shown().map((b) => b.bandId)).toEqual([
			"glance",
			"photos",
			"agenda",
			"shared",
		]);
		expect(shown().find((b) => b.bandId === "glance")!.heightPx).toBe(320);
		await core.invoke("layout.remove-band", { bandId: "photos" }, ui);
		await core.invoke("layout.undo", {}, ui);
		await core.invoke("layout.reset", {}, ui);
		await done(core);
		expect(resolved(core).bands.at(-1)!.bandId).toBe("app-shared");
		expect(
			(
				core.state.get("layout.templates.ambient") as {
					bands: Array<{ id: string; slots: Array<{ element?: string }> }>;
				}
			).bands.at(-1),
		).toMatchObject({
			id: "shared",
			slots: [{ element: "ambient-timers" }, { element: "now-playing" }],
		});
		await core.invoke("layout.apply", { layoutId: "ambient" }, ui);
		expect(layout(core)).toEqual(before);
	});
});

describe("bands (ADR-024)", () => {
	it("ships four ambient bands, and adds and removes bands in any zone", async () => {
		const core = makeCore();
		expect(core.widgets.currentLayout().bands).toHaveLength(4);
		await edit(core);
		const added = (await core.invoke(
			"layout.insert",
			{ type: "lights", newBand: { zone: "shared" } },
			ui,
		)) as { value: { bandId: string } };
		const above = (await core.invoke(
			"layout.insert",
			{ type: "weather", newBand: { zone: "adult", beforeBandId: "agenda" } },
			ui,
		)) as { value: { bandId: string } };
		expect(layout(core)).toEqual([
			"stretch/glance:clock,weather,assistant",
			"adult/photos:photos",
			`adult/${above.value.bandId}:weather`,
			"adult/agenda:agenda,commute",
			"shared/shared:ambient-timers,now-playing",
			`shared/${added.value.bandId}:lights`,
		]);
		// A new adult band in the ambient view opens the working layout, like the shipped ones.
		expect(core.widgets.currentLayout().bands[2]!.target).toBe("apply-working");

		await core.invoke("layout.remove-band", { bandId: "glance" }, ui);
		await done(core);
		expect(core.state.get("layout.editing")).toBeNull();
		expect(layout(core)[0]).toBe("adult/photos:photos");
	});

	it("keeps the bands where widgets open and the status strip", async () => {
		const core = makeCore();
		await core.invoke("layout.apply", { layoutId: "working" }, ui);
		await edit(core);
		for (const bandId of ["main", "status"])
			expect(
				await core.invoke("layout.remove-band", { bandId }, ui),
			).toMatchObject({ code: "required-band" });
	});

	it("resets to the shipped template, with undo", async () => {
		const core = makeCore();
		await edit(core);
		await core.invoke("layout.remove-band", { bandId: "photos" }, ui);
		await core.invoke("layout.remove-band", { bandId: "agenda" }, ui);
		await core.invoke("layout.reset", {}, ui);
		expect(core.widgets.currentLayout().bands).toHaveLength(4);
		await core.invoke("layout.undo", {}, ui);
		expect(core.widgets.currentLayout().bands).toHaveLength(2);
	});
});

describe("minimum sizes and scrolling (ADR-024)", () => {
	const agendaBand = (core: Core) =>
		resolved(core).bands.find((b) => b.bandId === "agenda")!;

	it("reports each band's minimum and stops shrinking there", async () => {
		const core = makeCore();
		await edit(core);
		// Commute needs 240 px; the calendar scrolls by default, so it needs only 160 px.
		expect(agendaBand(core).minHeightPx).toBe(240);
		expect(
			await core.invoke(
				"widget.resize",
				{ bandId: "agenda", weight: 0.25 },
				ui,
			),
		).toMatchObject({ code: "too-small" });
		expect(core.widgets.currentLayout().bands[2]!.weight).toBe(1);
	});

	it("lets an element scroll, or stop scrolling, per instance", async () => {
		const core = makeCore();
		await edit(core);
		const calendarSlot = () =>
			agendaBand(core).slots.find((s) => s.slotId === "calendar")!;
		expect(calendarSlot()).toMatchObject({
			scroll: true,
			contentHeightPx: 320,
		});
		await core.invoke(
			"layout.configure",
			{ bandId: "agenda", slotId: "calendar", scroll: false },
			ui,
		);
		expect(calendarSlot().scroll).toBe(false);
		expect(agendaBand(core).minHeightPx).toBe(320);
		await core.invoke(
			"layout.configure",
			{ bandId: "agenda", slotId: "commute", scroll: true },
			ui,
		);
		await core.invoke(
			"layout.configure",
			{ bandId: "agenda", slotId: "calendar", scroll: true },
			ui,
		);
		expect(agendaBand(core).minHeightPx).toBe(160);
		expect(
			await core.invoke(
				"layout.configure",
				{ bandId: "glance", slotId: "clock", scroll: true },
				ui,
			),
		).toMatchObject({ code: "no-scroll" });
		await done(core);
		expect(
			core.state.get("layout.templates.ambient.bands.2.slots.1.scroll"),
		).toBe(true);
	});

	it("keeps the slot of an element whose type is unknown, and shows it as unavailable", async () => {
		const core = makeCore();
		const doc = structuredClone(core.widgets.document());
		doc.current.bands[1]!.slots.push({
			id: "plugin",
			weight: 1,
			widgetId: null,
			element: "removed-plugin-widget",
		});
		core.widgets.restore(doc);
		await edit(core);
		const band = resolved(core).bands.find((b) => b.bandId === "photos")!;
		expect(band.slots.at(-1)).toMatchObject({
			slotId: "plugin",
			widgetId: null,
			unavailable: "removed-plugin-widget",
		});
		await done(core);
		expect(
			core.state.get("layout.templates.ambient.bands.1.slots.1.element"),
		).toBe("removed-plugin-widget");
	});
});

describe("reach zones (ADR-024)", () => {
	const custom = (stretchBottomPx: number, adultBottomPx: number) => ({
		reachZones: { mode: "custom", stretchBottomPx, adultBottomPx },
	});

	it("can be set by hand, and back to the mounting height", async () => {
		const core = makeCore();
		expect(
			(await core.invoke("settings.update", custom(400, 1200), ui)).status,
		).toBe("ok");
		expect(core.state.get("layout.zones")).toEqual({
			stretch: { topPx: 0, bottomPx: 400 },
			adult: { topPx: 400, bottomPx: 1200 },
			shared: { topPx: 1200, bottomPx: 1920 },
		});
		await core.invoke(
			"settings.update",
			{ reachZones: { mode: "mounting" } },
			ui,
		);
		expect(core.state.get("layout.zones.adult.bottomPx")).toBe(1350);
	});

	it("keeps room for the dock and 320 px above it in the shared zone", async () => {
		const core = makeCore();
		// The dock is 184 px, so the shared zone needs 504 px.
		expect(
			await core.invoke("settings.update", custom(480, 1420), ui),
		).toMatchObject({ code: "zone-too-small" });
		expect(
			(await core.invoke("settings.update", custom(480, 1416), ui)).status,
		).toBe("ok");
	});

	it("offers to turn on scrolling when layouts fit only with it, and refuses what never fits", async () => {
		const core = makeCore();
		// Adult zone of 450 px: photos (240) and commute (240) do not fit; with commute scrolling
		// (160) they do.
		expect(
			await core.invoke("settings.update", custom(480, 930), ui),
		).toMatchObject({ code: "needs-scrolling" });
		expect(
			await core.invoke(
				"layout.fit-zones",
				{ stretchBottomPx: 480, adultBottomPx: 930 },
				ui,
			),
		).toMatchObject({ status: "ok", value: { changed: 1 } });
		expect(
			(await core.invoke("settings.update", custom(480, 930), ui)).status,
		).toBe("ok");
		expect(
			await core.invoke("settings.update", custom(480, 780), ui),
		).toMatchObject({ code: "layout-does-not-fit" });
	});
});

describe("moving a band boundary across zones (ADR-024)", () => {
	const top = (core: Core, bandId: string) =>
		resolved(core).bands.find((b) => b.bandId === bandId)!.topPx;

	it("moves only this layout's bands; the reach zones and other layouts stay", async () => {
		const core = makeCore();
		await edit(core);
		expect(top(core, "photos")).toBe(320);
		await core.invoke("layout.split", { zone: "stretch", bottomPx: 400 }, ui);
		expect(top(core, "photos")).toBe(400);
		expect(core.state.get("layout.zones.stretch.bottomPx")).toBe(320);
		expect(core.state.get("settings.core.reachZones")).toEqual({
			mode: "mounting",
		});
		await done(core);
		expect(core.state.get("layout.templates.ambient.splits")).toEqual({
			stretchBottomPx: 400,
			adultBottomPx: 1350,
		});
		expect(core.state.get("layout.templates.working.splits")).toBeUndefined();

		await core.invoke("layout.apply", { layoutId: "working" }, ui);
		expect(resolved(core).spans.stretch.bottomPx).toBe(320);
		await core.invoke("layout.apply", { layoutId: "ambient" }, ui);
		expect(resolved(core).spans.stretch.bottomPx).toBe(400);
	});

	it("keeps its own boundaries when the reach zones change", async () => {
		const core = makeCore();
		await edit(core);
		await core.invoke("layout.split", { zone: "adult", bottomPx: 1300 }, ui);
		await core.invoke(
			"settings.update",
			{
				reachZones: {
					mode: "custom",
					stretchBottomPx: 480,
					adultBottomPx: 1400,
				},
			},
			ui,
		);
		expect(top(core, "shared")).toBe(1300);
		expect(core.state.get("layout.zones.adult.bottomPx")).toBe(1400);
	});

	it("stops at band minimums, the next boundary and the dock, and resets with the layout", async () => {
		const core = makeCore();
		await edit(core);
		// The glance band needs 200 px for the clock.
		expect(
			await core.invoke("layout.split", { zone: "stretch", bottomPx: 150 }, ui),
		).toMatchObject({ code: "too-small" });
		expect(
			await core.invoke("layout.split", { zone: "adult", bottomPx: 1800 }, ui),
		).toMatchObject({ code: "out-of-order" });
		await core.invoke("layout.split", { zone: "stretch", bottomPx: 560 }, ui);
		await core.invoke("layout.reset", {}, ui);
		expect(top(core, "photos")).toBe(320);
	});
});

describe("the administrator's default layout", () => {
	const removeAgenda = async (core: Core) => {
		await edit(core);
		await core.invoke("layout.remove-band", { bandId: "agenda" }, ui);
		await done(core);
	};
	const ambient = (core: Core) =>
		core.widgets.layoutDefaults().find((d) => d.layoutId === "ambient")!;

	it("starts as the shipped layout, for every shipped layout", () => {
		const core = makeCore();
		expect(core.widgets.layoutDefaults()).toMatchObject([
			{
				layoutId: "ambient",
				custom: false,
				setAt: null,
				savedIsDefault: true,
				defaultIsPackaged: true,
			},
			{ layoutId: "working", custom: false },
		]);
	});

	it("uses the panel's saved layout, which Reset to default then puts back", async () => {
		const core = makeCore();
		await removeAgenda(core);
		expect(ambient(core)).toMatchObject({
			savedIsDefault: false,
			defaultIsPackaged: true,
		});
		expect(core.widgets.setLayoutDefault("ambient")).toMatchObject({
			custom: true,
			savedIsDefault: true,
			defaultIsPackaged: false,
		});
		expect(ambient(core).setAt).toEqual(expect.any(Number));

		await edit(core);
		await core.invoke(
			"layout.insert",
			{ type: "agenda", into: { bandId: "photos", index: 3 } },
			ui,
		);
		await core.invoke("layout.reset", {}, ui);
		expect(layout(core)).toEqual([
			"stretch/glance:clock,weather,assistant",
			"adult/photos:photos",
			"shared/shared:ambient-timers,now-playing",
		]);
		await done(core);
	});

	it("goes back to the packaged layout without changing the panel's own", async () => {
		const core = makeCore();
		await removeAgenda(core);
		core.widgets.setLayoutDefault("ambient");
		expect(core.widgets.resetLayoutDefault("ambient")).toMatchObject({
			custom: false,
			setAt: null,
			savedIsDefault: false,
			defaultIsPackaged: true,
		});
		expect(layout(core)).toHaveLength(3);
		await edit(core);
		await core.invoke("layout.reset", {}, ui);
		expect(layout(core)).toHaveLength(4);
	});

	it("counts edits in progress on the panel", async () => {
		const core = makeCore();
		await edit(core);
		await core.invoke("layout.remove-band", { bandId: "photos" }, ui);
		expect(
			core.widgets.setLayoutDefault("ambient").default.bands.map((b) => b.id),
		).toEqual(["glance", "agenda", "shared"]);
	});

	it("is kept in the widgets document and restored", async () => {
		const core = makeCore();
		await removeAgenda(core);
		core.widgets.setLayoutDefault("ambient");
		const doc = structuredClone(core.widgets.document());
		expect(Object.keys(doc.defaults ?? {})).toEqual(["ambient"]);

		const next = makeCore();
		next.widgets.restore(doc);
		expect(next.widgets.layoutDefaults()[0]).toMatchObject({
			custom: true,
			savedIsDefault: true,
		});
		// A default for a layout that does not exist is dropped.
		next.widgets.restore({
			...doc,
			defaults: { ...doc.defaults, other: doc.defaults!.ambient! },
		});
		expect(Object.keys(next.widgets.document().defaults ?? {})).toEqual([
			"ambient",
		]);
		expect(() => next.widgets.setLayoutDefault("other")).toThrow(
			"No such layout",
		);
	});

	it("records the zone boundaries, so a reset restores every band's size whatever the reach zones are", async () => {
		const core = makeCore();
		const spans = () => core.state.get("layout.resolved").spans;
		const before = structuredClone(spans());
		expect(core.widgets.setLayoutDefault("ambient").default.splits).toEqual({
			stretchBottomPx: before.stretch!.bottomPx,
			adultBottomPx: before.adult!.bottomPx,
		});
		expect(ambient(core)).toMatchObject({
			savedIsDefault: true,
			defaultIsPackaged: true,
		});

		const custom = {
			reachZones: { mode: "custom", stretchBottomPx: 400, adultBottomPx: 1200 },
		};
		expect((await core.invoke("settings.update", custom, ui)).status).toBe(
			"ok",
		);
		expect(spans().adult!.bottomPx).toBe(1200);
		// The panel's layout follows the new zones; the default no longer matches it.
		expect(ambient(core)).toMatchObject({
			savedIsDefault: false,
			defaultIsPackaged: false,
		});

		await edit(core);
		await core.invoke("layout.reset", {}, ui);
		await done(core);
		expect(spans()).toEqual(before);
	});
});

describe("inserting elements (layout.insert)", () => {
	const insert = (core: Core, args: object) =>
		core.invoke("layout.insert", args, ui);
	const timers = { bandId: "shared", slotId: "timers" };

	it("is locked outside edit mode, and takes one thing and one place", async () => {
		const core = makeCore();
		const args = { type: "lights", into: { bandId: "agenda", index: 0 } };
		expect(await insert(core, args)).toMatchObject({ code: "layout-locked" });
		await edit(core);
		expect(await insert(core, { type: "lights" })).toMatchObject({
			code: "invalid-args",
		});
		expect(await insert(core, { ...args, from: timers })).toMatchObject({
			code: "invalid-args",
		});
	});

	it("puts a new element between others, and undoes it", async () => {
		const core = makeCore();
		await edit(core);
		const before = layout(core);
		await insert(core, {
			type: "lights",
			into: { bandId: "agenda", index: 1 },
		});
		expect(layout(core)[2]).toBe("adult/agenda:agenda,lights,commute");
		expect(
			await insert(core, {
				type: "weather",
				into: { bandId: "agenda", index: 0 },
			}),
		).toMatchObject({ code: "band-full" });
		await core.invoke("layout.undo", {}, ui);
		expect(layout(core)).toEqual(before);
	});

	it("moves within a full band, and into a new band, removing one left empty", async () => {
		const core = makeCore();
		await edit(core);
		await insert(core, {
			type: "lights",
			into: { bandId: "agenda", index: 2 },
		});
		await insert(core, {
			from: { bandId: "agenda", slotId: "calendar" },
			into: { bandId: "agenda", index: 2 },
		});
		expect(layout(core)[2]).toBe("adult/agenda:commute,lights,agenda");
		const before = layout(core);
		await insert(core, {
			from: { bandId: "photos", slotId: "photos" },
			newBand: { zone: "shared" },
		});
		const bands = layout(core);
		expect(bands).toHaveLength(4);
		expect(bands[3]).toMatch(/^shared\/b\d+:photos$/);
		await core.invoke("layout.undo", {}, ui);
		expect(layout(core)).toEqual(before);
		await insert(core, {
			from: { bandId: "photos", slotId: "photos" },
			newBand: { zone: "adult" },
		});
		expect(layout(core).map((b) => b.replace(/b\d+/, "new"))).toEqual([
			"stretch/glance:clock,weather,assistant",
			"adult/agenda:commute,lights,agenda",
			"adult/new:photos",
			"shared/shared:ambient-timers,now-playing",
		]);
	});

	it("refuses a wrong place without changing anything", async () => {
		const core = makeCore();
		await edit(core);
		const before = layout(core);
		expect(
			await insert(core, {
				type: "lights",
				newBand: { zone: "shared", beforeBandId: "agenda" },
			}),
		).toMatchObject({ code: "wrong-zone" });
		expect(
			await insert(core, {
				type: "clock",
				into: { bandId: "agenda", index: 0 },
			}),
		).toMatchObject({ code: "already-shown" });
		expect(layout(core)).toEqual(before);
		expect(core.state.get("layout.editing.canUndo")).toBe(false);
	});

	it("keeps a moved element's identity and settings after Done and reapplying", async () => {
		const core = makeCore();
		await edit(core);
		const result = await insert(core, {
			from: { bandId: "photos", slotId: "photos" },
			into: { bandId: "shared", index: 0 },
		});
		expect(result).toMatchObject({
			value: { widgetId: "el-ambient-photos-photos" },
		});
		await done(core);
		await core.invoke("layout.apply", { layoutId: "working" }, ui);
		await core.invoke("layout.apply", { layoutId: "ambient" }, ui);
		const slot = core.widgets
			.currentLayout()
			.bands.find((b) => b.id === "shared")!.slots[0]!;
		expect(slot.element).toBe("photos");
		expect(slot.widgetId).toBe("el-ambient-photos-photos");
		// A new element never takes an id a moved one still has.
		await edit(core);
		const ids = new Set<string | null>();
		for (const type of ["weather", "weather", "lights", "weather"])
			await insert(core, { type, newBand: { zone: "adult" } });
		const slots = core.widgets.currentLayout().bands.flatMap((b) => b.slots);
		for (const s of slots) ids.add(s.widgetId);
		expect(ids.size).toBe(slots.length);
	});
});
