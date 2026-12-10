import type { ResolvedBand, Zone } from "@skyhold/core";
import { describe, expect, it } from "vitest";
import {
	allDrops,
	dropAt,
	isNoop,
	previewNewRow,
	previewRow,
	tapPlaces,
	zoneAreas,
	type Rows,
} from "../src/layout/insertion";

const band = (
	bandId: string,
	zone: Zone,
	topPx: number,
	heightPx: number,
	slots: string[],
): ResolvedBand => ({
	bandId,
	zone,
	topPx,
	heightPx,
	role: "elements",
	readOnlyPx: 0,
	grown: false,
	minHeightPx: 0,
	tooSmall: false,
	slots: slots.map((slotId, i) => ({
		slotId,
		widgetId: slotId,
		left: i / slots.length,
		width: 1 / slots.length,
		scroll: false,
		contentHeightPx: 0,
		minWidthPx: 0,
	})),
});
const spans = {
	stretch: { topPx: 0, bottomPx: 400 },
	adult: { topPx: 400, bottomPx: 1300 },
	shared: { topPx: 1300, bottomPx: 1920 },
};
const rows = (bands: ResolvedBand[], rest: Partial<Rows> = {}): Rows => ({
	bands,
	spans,
	dockTopPx: 1736,
	from: null,
	closed: () => false,
	...rest,
});
const top = band("top", "stretch", 0, 400, ["a", "b"]);
const mid = band("mid", "adult", 400, 900, ["c", "d", "e"]);
const low = band("low", "shared", 1300, 436, ["f"]);

describe("where an element goes", () => {
	it("is between a row's elements in its middle, and a new row at its edges", () => {
		const r = rows([top, mid, low]);
		expect(dropAt(0.5, 200, r)).toMatchObject({ bandId: "top", index: 1 });
		expect(dropAt(0.9, 200, r)).toMatchObject({ bandId: "top", index: 2 });
		expect(dropAt(0.5, 10, r)).toMatchObject({ kind: "new", at: 0 });
		expect(dropAt(0.5, 1730, r)).toEqual({
			kind: "new",
			zone: "shared",
			at: 3,
		});
		expect(dropAt(0.5, 1800, r)).toBeNull();
	});

	it("takes the zone of the side of the line where two zones meet", () => {
		const r = rows([top, mid, low]);
		expect(dropAt(0.5, 390, r)).toEqual({
			kind: "new",
			zone: "stretch",
			at: 1,
		});
		expect(dropAt(0.5, 410, r)).toEqual({
			kind: "new",
			zone: "adult",
			at: 1,
			beforeBandId: "mid",
		});
	});

	it("reaches a zone with no rows", () => {
		const tall = { ...mid, heightPx: 1336 };
		const r = rows([top, tall]);
		expect(dropAt(0.5, 1730, r)).toEqual({
			kind: "new",
			zone: "shared",
			at: 2,
		});
		expect(
			allDrops(r).filter((d) => d.kind === "new" && d.zone === "shared"),
		).toHaveLength(1);
		expect(dropAt(0.5, 1500, rows([]))).toMatchObject({ zone: "shared" });
	});

	it("offers no place in a full or closed row, but a row can be rearranged", () => {
		expect(dropAt(0.5, 700, rows([top, mid, low]))).toMatchObject({
			kind: "new",
			at: 1,
		});
		const from = { bandId: "mid", slotId: "c" };
		expect(dropAt(0.9, 800, rows([top, mid, low], { from }))).toMatchObject({
			kind: "row",
			bandId: "mid",
			index: 2,
		});
		const closed = rows([top, mid, low], { closed: (b) => b === low });
		expect(dropAt(0.5, 1500, closed)).toMatchObject({ kind: "new" });
	});

	it("marks a place to tap for each, in the row or in the gutter between rows", () => {
		const places = tapPlaces(rows([top, mid, low]), 1080, 80);
		const inRow = (bandId: string, from = places) =>
			from.filter((p) => p.drop.kind === "row" && p.drop.bandId === bandId);
		const onLine = (at: number) =>
			places.filter((p) => p.drop.kind === "new" && p.drop.at === at);
		// Where the element would land, towards the foot of the row; the ends stay inside it.
		expect(inRow("top").map((p) => [p.x, p.y])).toEqual([
			[120, 344],
			[540, 344],
			[960, 344],
		]);
		// Where zones meet, each zone's place is on its own side of the line.
		expect(onLine(1).map((p) => [p.drop.zone, p.x, p.y])).toEqual([
			["stretch", 1040, 364],
			["adult", 1040, 436],
		]);
		// Clear of the top of the screen and of the dock.
		expect(onLine(0).map((p) => p.y)).toEqual([36]);
		expect(onLine(3).map((p) => p.y)).toEqual([1700]);
		// The element held is left out of its own row.
		const held = tapPlaces(
			rows([top, mid, low], { from: { bandId: "mid", slotId: "c" } }),
			1080,
			80,
		);
		expect(inRow("mid", held).map((p) => Math.round(p.x))).toEqual([693, 960]);
	});

	it("knows when nothing would change", () => {
		const r = rows([top, mid, low], { from: { bandId: "low", slotId: "f" } });
		expect(isNoop({ kind: "new", zone: "shared", at: 2 }, r)).toBe(true);
		expect(isNoop({ kind: "new", zone: "adult", at: 2 }, r)).toBe(false);
		expect(
			allDrops(r).some((d) => d.kind === "row" && d.bandId === "low"),
		).toBe(false);
	});
});

describe("the preview", () => {
	it("opens a gap in a row and fills the width", () => {
		const { slots, gap } = previewRow(top, null, 1);
		expect(slots.get("a")!.left).toBe(0);
		expect(gap!.left).toBeCloseTo(1 / 3);
		expect(slots.get("b")!.left).toBeCloseTo(2 / 3);
		const left = previewRow(top, { bandId: "top", slotId: "a" }, null);
		expect(left.gap).toBeNull();
		expect(left.slots.get("b")).toEqual({ left: 0, width: 1 });
	});

	it("opens a new row inside its own zone", () => {
		const drop = { kind: "new", zone: "stretch", at: 1 } as const;
		const p = previewNewRow([top, mid, low], drop, 1736);
		expect(p.gap.topPx + p.gap.heightPx).toBe(400);
		expect(p.bands[1]).toEqual(mid);
	});

	it("draws the zones where their rows are", () => {
		const moved = [{ ...top, heightPx: 500 }, { ...mid, topPx: 500 }, low];
		expect(zoneAreas(moved, spans, 1736).map((a) => a.topPx)).toEqual([
			0, 500, 1300,
		]);
	});
});
