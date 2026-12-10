import { afterEach, describe, expect, it, vi } from "vitest";
import { nullPlatform, type PlatformAdapter } from "../src/platform";
import { makeCore, mqtt } from "./helpers";

afterEach(() => vi.useRealTimers());

describe("display control chain", () => {
	it("falls back to software dimming when the platform cannot help", async () => {
		const core = makeCore();
		await core.invoke("display.brightness", { pct: 40 }, mqtt);
		expect(core.state.get("display")).toMatchObject({
			brightness: 40,
			path: "software",
			softwareDim: 0.51,
		});
		await core.invoke("display.sleep", {}, mqtt);
		expect(core.state.get("display")).toMatchObject({
			power: "off",
			softwareDim: 1,
		});
		await core.invoke("display.wake", {}, mqtt);
		expect(core.state.get("display")).toMatchObject({
			power: "on",
			softwareDim: 0.51,
		});
	});

	it("uses the platform adapter when it works", async () => {
		const setPower = vi.fn(() => Promise.resolve());
		const platform: PlatformAdapter = {
			...nullPlatform,
			name: "test",
			display: { setPower, setBrightness: () => Promise.resolve() },
		};
		const core = makeCore({ platform });
		await core.invoke("display.sleep", {}, mqtt);
		expect(setPower).toHaveBeenCalledWith(false);
		expect(core.state.get("display")).toMatchObject({
			power: "off",
			path: "platform",
			softwareDim: 0,
		});
	});

	it("logs each power change with its path, to match against stalls", async () => {
		const logged: Array<{ message: string; data?: unknown }> = [];
		const core = makeCore({ logSink: (e) => logged.push(e) });
		// Info, as an admin looking into stalls would choose.
		core.settings.update({ logLevel: "info" });
		await core.invoke("display.sleep", {}, mqtt);
		await core.invoke("display.wake", {}, mqtt);
		expect(
			logged.filter((e) => e.message.startsWith("Display turned")),
		).toEqual([
			expect.objectContaining({
				message: "Display turned off",
				data: expect.objectContaining({ path: "software" }),
			}),
			expect.objectContaining({ message: "Display turned on" }),
		]);
	});
});
