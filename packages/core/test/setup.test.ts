import { afterEach, describe, expect, it, vi } from "vitest";
import {
	computeZones,
	DEFAULT_MOUNTING,
	RECOMMENDED_ADULT_MIN_PX,
	RECOMMENDED_STRETCH_MIN_PX,
	effectiveZones,
} from "../src";
import { MemoryDocumentStore } from "../src/store/document-store";
import { makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const settings = (core: ReturnType<typeof makeCore>) =>
	core.state.get("settings.core");
const zonesOf = (core: ReturnType<typeof makeCore>) =>
	core.state.get("layout.zones");
const update = (core: ReturnType<typeof makeCore>, patch: object, ctx = ui) =>
	core.invoke("settings.update", patch, ctx);

describe("first-time setup (design 7.4)", () => {
	it("is offered on a new hub until it is finished, over restarts", async () => {
		const store = new MemoryDocumentStore();
		const first = makeCore({ store, offerSetup: true });
		expect(settings(first).setupDone).toBe(false);
		// Put off part-way, with something already saved.
		await update(first, { theme: "dark" });
		first.stop();
		const second = makeCore({ store, offerSetup: true });
		expect(settings(second).setupDone).toBe(false);
		await update(second, { setupDone: true });
		second.stop();
		const third = makeCore({ store, offerSetup: true });
		expect(settings(third).setupDone).toBe(true);
		third.stop();
	});

	it("is not offered on a hub set up before setup existed, or where it is off", async () => {
		const store = new MemoryDocumentStore();
		const old = makeCore({ store });
		expect(settings(old).setupDone).toBe(true);
		await update(old, { theme: "dark" });
		old.stop();
		const now = makeCore({ store, offerSetup: true });
		expect(settings(now).setupDone).toBe(true);
		now.stop();
	});

	it("is not offered when the saved data cannot be read", () => {
		const store = new MemoryDocumentStore();
		store.write("settings", 99, { theme: "dark" });
		const core = makeCore({ store, offerSetup: true });
		expect(settings(core).setupDone).toBe(true);
		core.stop();
	});
});

describe("mounting height (design 8, ADR-024)", () => {
	it("moves the zones, keeps it over a restart, and only the panel may set it", async () => {
		const store = new MemoryDocumentStore();
		const core = makeCore({ store });
		const before = zonesOf(core);
		const mounting = { topEdgeCm: 195, activeHeightCm: 121 };
		expect((await update(core, { mounting }, mqtt as never)).status).toBe(
			"rejected",
		);
		expect((await update(core, { mounting })).status).toBe("ok");
		const after = zonesOf(core);
		expect(after).toEqual(computeZones({ ...DEFAULT_MOUNTING, ...mounting }));
		expect(after).not.toEqual(before);
		expect(core.state.get("layout.mounting").topEdgeCm).toBe(195);
		core.stop();
		const again = makeCore({ store });
		expect(zonesOf(again)).toEqual(after);
		again.stop();
	});

	it("refuses heights that cannot be meant", async () => {
		const core = makeCore();
		for (const mounting of [
			{ topEdgeCm: 1950, activeHeightCm: 121 },
			{ topEdgeCm: 195, activeHeightCm: 0 },
			{ topEdgeCm: 195.5, activeHeightCm: 121 },
			{ topEdgeCm: 195 },
		])
			expect((await update(core, { mounting })).status).toBe("rejected");
		core.stop();
	});

	it("keeps the dock and every stop control in the shared zone of a panel hung high", async () => {
		const high = { ...DEFAULT_MOUNTING, topEdgeCm: 240 };
		const z = effectiveZones(high, { mode: "mounting" }, 504);
		expect(z.shared.bottomPx - z.shared.topPx).toBe(504);
		expect(z.adult.topPx).toBeLessThanOrEqual(z.adult.bottomPx);
		// Zones set by hand are the person's own.
		const hand = { stretchBottomPx: 100, adultBottomPx: 1900 };
		expect(
			effectiveZones(high, { mode: "custom", ...hand }, 504).adult.bottomPx,
		).toBe(1900);
		for (let topEdgeCm = 60; topEdgeCm <= 300; topEdgeCm += 5)
			for (const activeHeightCm of [20, 60, 121, 200]) {
				const s = effectiveZones(
					{ ...DEFAULT_MOUNTING, topEdgeCm, activeHeightCm },
					{ mode: "mounting" },
					504,
				);
				expect(s.shared.bottomPx - s.shared.topPx).toBeGreaterThanOrEqual(504);
				expect(s.stretch.bottomPx).toBeGreaterThanOrEqual(
					RECOMMENDED_STRETCH_MIN_PX,
				);
				expect(s.adult.bottomPx - s.adult.topPx).toBeGreaterThanOrEqual(
					RECOMMENDED_ADULT_MIN_PX,
				);
			}
	});

	it("never computes a stretch or adult zone smaller than its minimum", () => {
		// Hung low: the stretch zone would be empty and the adult zone a sliver.
		expect(
			effectiveZones(
				{ ...DEFAULT_MOUNTING, topEdgeCm: 130 },
				{ mode: "mounting" },
				504,
			),
		).toEqual({
			stretch: { topPx: 0, bottomPx: 200 },
			adult: { topPx: 200, bottomPx: 800 },
			shared: { topPx: 800, bottomPx: 1920 },
		});
		// A landscape canvas cannot hold every minimum: the adult zone gives way first.
		const landscape = {
			...DEFAULT_MOUNTING,
			topEdgeCm: 191,
			activeHeightCm: 68,
			canvasWidthPx: 1920,
			canvasHeightPx: 1080,
		};
		expect(effectiveZones(landscape, { mode: "mounting" }, 504)).toEqual({
			stretch: { topPx: 0, bottomPx: 200 },
			adult: { topPx: 200, bottomPx: 576 },
			shared: { topPx: 576, bottomPx: 1080 },
		});
		// Zones set by hand are the person's own, however small.
		expect(
			effectiveZones(
				DEFAULT_MOUNTING,
				{ mode: "custom", stretchBottomPx: 50, adultBottomPx: 300 },
				504,
			).stretch.bottomPx,
		).toBe(50);
	});

	it("can always be recorded by keeping the zones in effect", async () => {
		// A third band in the adult zone: more than the zone's minimum holds.
		const core = makeCore();
		await core.invoke("layout.edit", { active: true }, ui);
		await core.invoke(
			"layout.insert",
			{ type: "commute", newBand: { zone: "adult" } },
			ui,
		);
		await core.invoke("layout.edit", { active: false }, ui);
		const before = zonesOf(core);
		// So low that the adult zone has only its minimum.
		const mounting = { topEdgeCm: 130, activeHeightCm: 121 };
		const refused = await update(core, {
			mounting,
			reachZones: { mode: "mounting" },
		});
		expect(refused.status).toBe("failed");
		expect(settings(core).mounting).toBeNull();
		const kept = await update(core, {
			mounting,
			reachZones: {
				mode: "custom",
				stretchBottomPx: before.stretch.bottomPx,
				adultBottomPx: before.adult.bottomPx,
			},
		});
		expect(kept.status).toBe("ok");
		expect(settings(core).mounting).toEqual(mounting);
		expect(zonesOf(core)).toEqual(before);
		core.stop();
	});
});
