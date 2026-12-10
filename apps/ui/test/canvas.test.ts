import { describe, expect, it, vi } from "vitest";
import { mountApp, settle } from "./helpers";
import { setViewport } from "./viewport";

describe("the canvas takes the window's shape (design 7.1)", () => {
	it("is landscape in a landscape window, and portrait again when the window turns", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		setViewport(1920, 1080);
		const { wrapper, core } = await mountApp();
		await vi.advanceTimersByTimeAsync(200);
		await settle();
		const canvas = () => wrapper.get("main.canvas").attributes("style");
		expect(core.state.get("layout.canvas")).toEqual({
			widthPx: 1920,
			heightPx: 1080,
		});
		expect(canvas()).toContain("inline-size: 1920px");
		expect(canvas()).toContain("block-size: 1080px");
		setViewport(1080, 1920);
		window.dispatchEvent(new Event("resize"));
		await vi.advanceTimersByTimeAsync(200);
		await settle();
		expect(canvas()).toContain("inline-size: 1080px");
		expect(canvas()).toContain("block-size: 1920px");
		core.stop();
		vi.useRealTimers();
	});
});
