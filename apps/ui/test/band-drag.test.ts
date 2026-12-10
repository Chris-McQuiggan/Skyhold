import { describe, expect, it } from "vitest";
import {
	clampBandDrag,
	pairWeights,
	zoneDragHeights,
	type DragBand,
} from "../src/layout/bandDrag";

const band = (
	id: string,
	zone: string,
	heightPx: number,
	minPx: number,
	weight = 1,
	fixed = false,
): DragBand => ({ id, zone, heightPx, minPx, weight, fixed });

describe("band boundary drag", () => {
	const bands = [band("a", "adult", 400, 200), band("b", "adult", 400, 240)];

	it("stops at the minimum of the band it shrinks", () => {
		expect(clampBandDrag(bands, "a", "b", -500)).toBe(-200);
		expect(clampBandDrag(bands, "a", "b", 500)).toBe(160);
		expect(clampBandDrag(bands, "a", "b", 50)).toBe(50);
	});

	it("never goes past what the core accepts as a weight", () => {
		const loose = [band("a", "adult", 400, 0), band("b", "adult", 400, 0)];
		// Weights sum to 2, so 0.25 of 2 is an eighth of the 800 px.
		expect(clampBandDrag(loose, "a", "b", -1000)).toBe(-300);
	});

	it("sends the growing band first, so the shrinking one never dips below", () => {
		const a = { id: "a", sizePx: 400, weight: 1 };
		const b = { id: "b", sizePx: 400, weight: 1 };
		expect(pairWeights(a, b, -200).map((w) => w.id)).toEqual(["b", "a"]);
		expect(pairWeights(a, b, 160).map((w) => w.id)).toEqual(["a", "b"]);
		const [first, second] = pairWeights(a, b, -200);
		expect(first!.weight).toBe(1.5);
		expect(second!.weight).toBe(0.5);
	});

	it("rounds weights finely enough to land within a pixel", () => {
		const a = { id: "a", sizePx: 613, weight: 1.3 };
		const b = { id: "b", sizePx: 587, weight: 0.7 };
		const [wa, wb] = pairWeights(a, b, -13);
		const height = (w: number) => (1200 * w) / (wa!.weight + wb!.weight);
		expect(Math.abs(height(wb!.weight) - 600)).toBeLessThan(1);
	});
});

describe("zone boundary drag", () => {
	const bands = [
		band("top", "stretch", 300, 200),
		band("a", "adult", 300, 120),
		band("x", "adult", 300, 280),
		band("fixed", "adult", 100, 0, 1, true),
	];
	const zone = { above: "stretch", below: "adult" };

	it("stops where any flexible band of the shrinking zone reaches its minimum", () => {
		// The adult zone shrinks by twice the drag for each band; x has 20 px to spare.
		expect(clampBandDrag(bands, "top", "a", 400, zone)).toBe(40);
		expect(clampBandDrag(bands, "top", "a", -400, zone)).toBe(-100);
	});

	it("moves in whole steps inside the limit", () => {
		expect(clampBandDrag(bands, "top", "a", 37, zone)).toBe(40);
		expect(clampBandDrag(bands, "top", "a", -94, zone)).toBe(-90);
	});

	it("shares the change among the flexible bands of both zones", () => {
		const change = zoneDragHeights(bands, "stretch", "adult", 40);
		expect(Object.fromEntries(change)).toEqual({ top: 40, a: -20, x: -20 });
	});
});
