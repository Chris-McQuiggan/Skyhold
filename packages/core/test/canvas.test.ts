import { describe, expect, it } from "vitest";
import {
	canvasFor,
	DEFAULT_MOUNTING,
	defaultActiveHeightCm,
	effectiveZones,
} from "../src/layout/zones";
import { makeCore, ui } from "./helpers";

describe("the canvas follows the display's shape (design 7.1)", () => {
	it("keeps the short edge at 1080 px, in portrait or landscape", () => {
		expect(canvasFor({ widthPx: 1080, heightPx: 1920 })).toEqual({
			widthPx: 1080,
			heightPx: 1920,
		});
		// A 16:10 portrait monitor, at any resolution.
		expect(canvasFor({ widthPx: 1200, heightPx: 1920 })).toEqual({
			widthPx: 1080,
			heightPx: 1728,
		});
		expect(canvasFor({ widthPx: 3840, heightPx: 2160 })).toEqual({
			widthPx: 1920,
			heightPx: 1080,
		});
		// A 4:3 tablet on its side, and a window wider than any display.
		expect(canvasFor({ widthPx: 1024, heightPx: 768 })).toEqual({
			widthPx: 1440,
			heightPx: 1080,
		});
		expect(canvasFor({ widthPx: 5000, heightPx: 500 }).widthPx).toBe(2700);
		expect(canvasFor({ widthPx: 0, heightPx: 0 })).toEqual({
			widthPx: 1080,
			heightPx: 1920,
		});
	});

	it("assumes a 55-inch panel of that shape until setup records the real height", () => {
		expect(defaultActiveHeightCm({ widthPx: 1080, heightPx: 1920 })).toBe(121);
		expect(defaultActiveHeightCm({ widthPx: 1920, heightPx: 1080 })).toBe(68);
	});

	it("scales reach zones set by hand to another canvas height", () => {
		const landscape = {
			...DEFAULT_MOUNTING,
			canvasWidthPx: 1920,
			canvasHeightPx: 1080,
		};
		expect(
			effectiveZones(landscape, {
				mode: "custom",
				stretchBottomPx: 480,
				adultBottomPx: 1360,
				canvasHeightPx: 1920,
			}),
		).toEqual({
			stretch: { topPx: 0, bottomPx: 270 },
			adult: { topPx: 270, bottomPx: 765 },
			shared: { topPx: 765, bottomPx: 1080 },
		});
	});

	it("takes the renderer's window shape, and lays out on the canvas it gives", async () => {
		const core = makeCore();
		expect(core.state.get("layout.canvas")).toEqual({
			widthPx: 1080,
			heightPx: 1920,
		});
		await core.invoke("layout.viewport", { widthPx: 3840, heightPx: 2160 }, ui);
		expect(core.state.get("layout.canvas")).toEqual({
			widthPx: 1920,
			heightPx: 1080,
		});
		const resolved = core.state.get("layout.resolved");
		expect(resolved.canvasWidthPx).toBe(1920);
		expect(resolved.canvasHeightPx).toBe(1080);
		expect(resolved.dockTopPx).toBe(1080 - 184);
		const bottom = Math.max(...resolved.bands.map((b) => b.topPx + b.heightPx));
		expect(bottom).toBeLessThanOrEqual(resolved.dockTopPx);
		// Until setup records it: a 55-inch panel of this shape, the same share of it the stretch
		// zone as on the reference panel. The canvas cannot hold every zone's minimum: the shared
		// and stretch zones keep theirs, and the adult zone has the rest.
		expect(core.state.get("layout.mounting")).toMatchObject({
			activeHeightCm: 68,
			topEdgeCm: 191,
		});
		expect(resolved.spans.stretch.bottomPx).toBe(200);
		expect(resolved.spans.adult.bottomPx).toBe(1080 - 504);
		// A recorded mounting wins over the assumed one. Where the saved layouts do not fit its
		// zones, setup keeps the zones in effect (ADR-024), as here.
		expect(
			await core.invoke(
				"settings.update",
				{
					mounting: { topEdgeCm: 180, activeHeightCm: 68 },
					reachZones: {
						mode: "custom",
						stretchBottomPx: resolved.spans.stretch.bottomPx,
						adultBottomPx: resolved.spans.adult.bottomPx,
						canvasHeightPx: 1080,
					},
				},
				ui,
			),
		).toMatchObject({ status: "ok" });
		expect(core.state.get("layout.mounting")).toMatchObject({
			topEdgeCm: 180,
			activeHeightCm: 68,
			canvasHeightPx: 1080,
		});
		// The admin remote still sees the defaults, to go back to them.
		expect(core.widgets.mountingDefaults()).toEqual({
			activeHeightCm: 68,
			topEdgeCm: 191,
		});
		// It is UI-only: MQTT cannot reshape the display.
		expect(
			await core.invoke(
				"layout.viewport",
				{ widthPx: 1080, heightPx: 1920 },
				{ channel: "mqtt", source: "mqtt" },
			),
		).toMatchObject({ status: "rejected" });
		core.stop();
	});
});
