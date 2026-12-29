import { describe, expect, it } from "vitest";
import { resolveLayout } from "../src/layout/resolve";
import { AMBIENT_TEMPLATE, WORKING_TEMPLATE } from "../src/layout/templates";
import type { CurrentLayout, LayoutTemplate } from "../src/layout/types";
import { computeZones, DEFAULT_MOUNTING, zoneAt } from "../src/layout/zones";

/** Fixed zones for the layout tests, whatever the reach thresholds. */
const zones = {
	stretch: { topPx: 0, bottomPx: 480 },
	adult: { topPx: 480, bottomPx: 1350 },
	shared: { topPx: 1350, bottomPx: 1920 },
};

function current(
	t: LayoutTemplate,
	fill: Record<string, string | null> = {},
): CurrentLayout {
	return {
		templateId: t.id,
		kind: t.kind,
		bands: t.bands.map((b) => ({
			...b,
			slots: b.slots.map((s) => ({
				id: s.id,
				weight: s.weight,
				widgetId: s.id in fill ? fill[s.id]! : (s.element ?? null),
			})),
		})),
	};
}

describe("computeZones", () => {
	it("matches the design's default zones for a 200 cm top edge", () => {
		const zones = computeZones(DEFAULT_MOUNTING);
		expect(zones).toEqual({
			stretch: { topPx: 0, bottomPx: 320 },
			adult: { topPx: 320, bottomPx: 1350 },
			shared: { topPx: 1350, bottomPx: 1920 },
		});
		expect(zoneAt(zones, 100)).toBe("stretch");
		expect(zoneAt(zones, 1400)).toBe("shared");
	});

	it("moves the zones with the mounting height", () => {
		const low = computeZones({ ...DEFAULT_MOUNTING, topEdgeCm: 190 });
		expect(low.stretch.bottomPx).toBe(160);
		expect(low.adult.bottomPx).toBe(1190);
		const veryLow = computeZones({ ...DEFAULT_MOUNTING, topEdgeCm: 170 });
		expect(veryLow.stretch.bottomPx).toBe(0);
	});
});

describe("resolveLayout", () => {
	const all = () => true;

	it("fills each zone, keeps the dock clear and never overlaps", () => {
		const r = resolveLayout(current(AMBIENT_TEMPLATE), {
			zones,
			dockPx: 220,
			isVisible: all,
		});
		expect(r.dockTopPx).toBe(1700);
		let cursor = 0;
		for (const band of r.bands) {
			expect(band.topPx).toBe(cursor);
			cursor += band.heightPx;
		}
		expect(cursor).toBe(1700);
		expect(r.bands.find((b) => b.bandId === "glance")).toMatchObject({
			topPx: 0,
			heightPx: 480,
		});
		const agenda = r.bands.find((b) => b.bandId === "agenda")!;
		expect(agenda.slots.map((s) => s.width)).toEqual([0.6, 0.4]);
	});

	it("collapses the ambient timers band when nothing runs and gives its space to the band above", () => {
		const r = resolveLayout(current(AMBIENT_TEMPLATE), {
			zones,
			dockPx: 220,
			isVisible: (id) => id !== "ambient-timers" && id !== "now-playing",
		});
		expect(r.bands.map((b) => b.bandId)).toEqual([
			"glance",
			"photos",
			"agenda",
		]);
		expect(r.bands.at(-1)!.topPx + r.bands.at(-1)!.heightPx).toBe(1700);
	});

	it("lets the working widget extend read-only into the stretch zone below the status strip", () => {
		const r = resolveLayout(
			current(WORKING_TEMPLATE, { main: "recipe", shared: null }),
			{ zones, dockPx: 220, isVisible: all },
		);
		const [status, main] = r.bands;
		expect(status).toMatchObject({ bandId: "status", topPx: 0, heightPx: 120 });
		// With the shared band empty, the widget also extends down to the dock.
		expect(main).toMatchObject({
			bandId: "main",
			topPx: 120,
			heightPx: 1580,
			readOnlyPx: 360,
			grown: true,
		});
		expect(r.bands).toHaveLength(2);
		const both = resolveLayout(
			current(WORKING_TEMPLATE, { main: "recipe", shared: "tv" }),
			{ zones, dockPx: 220, isVisible: all },
		);
		expect(both.bands.map((b) => [b.bandId, b.topPx, b.heightPx])).toEqual([
			["status", 0, 120],
			["main", 120, 1230],
			["shared", 1350, 350],
		]);
	});

	it("grows a shared widget into an empty adult zone, keeping its controls in the shared zone", () => {
		const r = resolveLayout(
			current(WORKING_TEMPLATE, { main: null, shared: "draw" }),
			{ zones, dockPx: 220, isVisible: all },
		);
		const status = r.bands.find((b) => b.bandId === "status")!;
		const shared = r.bands.find((b) => b.bandId === "shared")!;
		expect(status.heightPx).toBe(480);
		expect(shared).toMatchObject({
			topPx: 480,
			heightPx: 1220,
			readOnlyPx: 870,
			grown: true,
		});
		// The non-read-only part starts at the shared zone boundary.
		expect(shared.topPx + shared.readOnlyPx).toBe(zones.shared.topPx);
	});

	it("shows empty bands and slots in edit mode", () => {
		const r = resolveLayout(
			current(WORKING_TEMPLATE, { main: null, shared: null }),
			{
				zones,
				dockPx: 220,
				isVisible: all,
				showEmpty: true,
			},
		);
		expect(r.bands.map((b) => b.bandId)).toEqual(["status", "main", "shared"]);
	});
});

describe("apps over an ambient layout (ADR-015)", () => {
	const app = (zone: "adult" | "shared"): CurrentLayout["bands"][number] => ({
		id: `app-${zone}`,
		zone,
		weight: 1,
		role: "widget",
		target: "band",
		app: true,
		slots: [{ id: "app", weight: 1, widgetId: `my-${zone}` }],
	});
	/** The layout's own boundaries are far from the reach lines (480 and 1350). */
	const splits = {
		...zones,
		stretch: { topPx: 0, bottomPx: 600 },
		adult: { topPx: 600, bottomPx: 1600 },
		shared: { topPx: 1600, bottomPx: 1920 },
	};
	const info = { scroll: false, contentHeightPx: 0, minWidthPx: 0 };
	const run = (
		apps: Array<"adult" | "shared">,
		more: Partial<Parameters<typeof resolveLayout>[1]> = {},
		layout = current(AMBIENT_TEMPLATE),
	) =>
		resolveLayout(
			{ ...layout, bands: [...layout.bands, ...apps.map(app)] },
			{
				zones: splits,
				reachZones: zones,
				dockPx: 220,
				isVisible: () => true,
				isApp: (id) => id.startsWith("my-"),
				...more,
			},
		).bands;
	const box = (bands: ReturnType<typeof run>) =>
		bands.map((b) => [b.bandId, b.topPx, b.heightPx]);

	it("gives a shared app the shared zone, and the other bands the rest in proportion", () => {
		expect(box(run(["shared"]))).toEqual([
			["glance", 0, 506],
			["photos", 506, 422],
			["agenda", 928, 422],
			["app-shared", 1350, 350],
		]);
	});

	it("replaces every row of the shared zone, not one", () => {
		const layout = current(AMBIENT_TEMPLATE);
		layout.bands.push({ ...layout.bands[3]!, id: "row2", slots: [] });
		expect(run(["shared"], {}, layout).map((b) => b.bandId)).toEqual([
			"glance",
			"photos",
			"agenda",
			"app-shared",
		]);
	});

	it("gives an adult app the adult zone, between the stretch and shared bands", () => {
		const bands = run(["adult"]);
		expect(box(bands)).toEqual([
			["glance", 0, 480],
			["app-adult", 480, 870],
			["shared", 1350, 350],
		]);
		expect(bands[1]!.readOnlyPx).toBe(0);
	});

	it("keeps the stretch bands above two apps", () => {
		expect(box(run(["adult", "shared"]))).toEqual([
			["glance", 0, 480],
			["app-adult", 480, 870],
			["app-shared", 1350, 350],
		]);
	});

	it("lets an app fill a side with nothing to show", () => {
		expect(box(run(["adult"], { isVisible: (id) => id === "clock" }))).toEqual([
			["glance", 0, 480],
			["app-adult", 480, 1220],
		]);
		// The stretch band never collapses, so here it is left out of the layout.
		const layout = current(AMBIENT_TEMPLATE);
		layout.bands = layout.bands.slice(1);
		const [up] = run(["adult"], {}, layout);
		expect(up).toMatchObject({ topPx: 0, heightPx: 1350, readOnlyPx: 480 });
		layout.bands = layout.bands.slice(2);
		expect(box(run(["shared"], {}, layout))).toEqual([["app-shared", 0, 1700]]);
	});

	it("hides stretch bands when the stretch zone has no height", () => {
		const reachZones = {
			...zones,
			stretch: { topPx: 0, bottomPx: 0 },
			adult: { topPx: 0, bottomPx: 1350 },
		};
		expect(box(run(["adult"], { reachZones }))).toEqual([
			["app-adult", 0, 1350],
			["shared", 1350, 350],
		]);
	});

	it("scales stretch elements that do not fit above an adult app", () => {
		const [glance] = run(["adult"], {
			slotInfo: () => ({ ...info, contentHeightPx: 600 }),
		});
		expect(glance).toMatchObject({
			heightPx: 480,
			slots: [{ scale: 0.8 }, {}, {}],
		});
	});

	it("keeps suspended apps in the same order in edit mode", () => {
		expect(
			run(["adult", "shared"], { showEmpty: true }).map((b) => b.bandId),
		).toEqual([
			"glance",
			"app-adult",
			"photos",
			"agenda",
			"shared",
			"app-shared",
		]);
	});

	it("expands over the elements in every zone, but not over another app", () => {
		for (const zone of ["adult", "shared"] as const) {
			const expandedWidgetIds = new Set([`my-${zone}`]);
			const strip = run([zone], { expandedWidgetIds, statusStripId: "strip" });
			expect(box(strip)).toEqual([
				["app-status", 0, 64],
				[`app-${zone}`, 64, 1636],
			]);
			expect(strip[1]!.readOnlyPx).toBe(zones[zone].topPx - 64);
			expect(box(run([zone], { expandedWidgetIds }))).toEqual([
				[`app-${zone}`, 0, 1700],
			]);
			expect(box(run(["adult", "shared"], { expandedWidgetIds }))).toEqual([
				...(zone === "adult"
					? [["app-adult", 0, 1350]]
					: [
							["glance", 0, 480],
							["app-adult", 480, 870],
						]),
				["app-shared", 1350, 350],
			]);
		}
	});

	it("keeps minimums, scrolling what can scroll", () => {
		const bands = run(["shared"], {
			slotInfo: (slot) =>
				slot.id === "clock"
					? { ...info, contentHeightPx: 700 }
					: slot.id === "calendar"
						? { ...info, canScroll: true, contentHeightPx: 500 }
						: info,
		});
		expect(box(bands)[0]).toEqual(["glance", 0, 700]);
		expect(bands[0]!.slots[0]!.scale).toBeUndefined();
		const agenda = bands[2]!;
		expect(agenda.heightPx).toBe(325);
		expect(agenda.slots[0]).toMatchObject({ scroll: true });
		expect(agenda.slots[0]!.scale).toBeUndefined();
	});

	it("draws elements smaller when even the minimums do not fit", () => {
		const bands = run(["shared"], {
			slotInfo: () => ({ ...info, contentHeightPx: 900 }),
		});
		expect(box(bands).slice(0, 3)).toEqual([
			["glance", 0, 450],
			["photos", 450, 450],
			["agenda", 900, 450],
		]);
		expect(bands[0]!.slots[0]!.scale).toBe(0.5);
		// Without an app nothing is scaled or forced to scroll.
		expect(run([], {})[0]!.slots[0]!.scale).toBeUndefined();
	});
});
