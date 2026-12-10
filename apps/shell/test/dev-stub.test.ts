import { createCore } from "@skyhold/core";
import { describe, expect, it } from "vitest";
import { createDevStub } from "../src/platform/dev-stub";

describe("dev-stub platform adapter", () => {
	it("records requests and validates arguments", async () => {
		const stub = createDevStub();
		await stub.display.setBrightness(30);
		await expect(stub.display.setBrightness(130)).rejects.toThrow();
		await expect(
			stub.touch.applyCalibration([1, 2], "panel"),
		).rejects.toThrow();
		await stub.audio.setDefault("headphones");
		expect(stub.state).toMatchObject({
			brightness: 30,
			defaultSink: "headphones",
		});
		expect((await stub.audio.listSinks()).find((s) => s.isDefault)?.id).toBe(
			"headphones",
		);
	});

	it("is used by the core's display chain", async () => {
		const stub = createDevStub();
		const core = createCore({ platform: stub, logSink: () => {} });
		await core.invoke(
			"display.sleep",
			{},
			{ channel: "mqtt", source: "mqtt:test" },
		);
		expect(stub.state.power).toBe(false);
		expect(core.state.get("display")).toMatchObject({
			path: "platform",
			power: "off",
		});
		core.stop();
	});
});
