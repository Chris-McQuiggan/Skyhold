import { afterEach, describe, expect, it, vi } from "vitest";
import { nullPlatform, type PlatformAdapter } from "../src/platform";
import { MemoryDocumentStore } from "../src/store/document-store";
import { makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

function platform() {
	const world = {
		ids: ["hdmi", "usb"],
		current: "hdmi",
		volume: 50,
		broken: false,
	};
	const adapter: PlatformAdapter = {
		...nullPlatform,
		audio: {
			listSinks: async () => {
				if (world.broken) throw new Error("no PipeWire");
				return world.ids.map((id) => ({
					id,
					name: id.toUpperCase(),
					isDefault: id === world.current,
				}));
			},
			setDefault: async (id) => {
				world.current = id;
			},
			clearDefault: async () => {
				world.current = "hdmi";
			},
			getVolume: async () => world.volume,
			setVolume: async (level) => {
				world.volume = level;
			},
		},
	};
	return { world, adapter };
}

describe("audio output (design 7.2)", () => {
	it("applies a choice, keeps it over a restart, and uses it when it comes back", async () => {
		const { world, adapter } = platform();
		const store = new MemoryDocumentStore();
		const core = makeCore({ platform: adapter, store });
		const state = () => core.state.get("settings.audio");
		await vi.advanceTimersByTimeAsync(20);
		expect(state()).toMatchObject({ sinks: expect.any(Array), volume: 50 });
		expect(state().sinks).toHaveLength(2);
		await core.audioOutput.select("usb");
		expect(world.current).toBe("usb");
		expect(state().chosen).toBe("usb");
		expect(
			(await core.invoke("audio.volume", { level: 85, category: "master" }, ui))
				.status,
		).toBe("ok");
		expect(world.volume).toBe(85);
		expect(state().volume).toBe(85);
		expect(
			(
				await core.invoke(
					"audio.volume",
					{ level: 101, category: "master" },
					ui,
				)
			).status,
		).toBe("rejected");
		expect(world.volume).toBe(85);
		await expect(core.audioOutput.select("nope")).rejects.toMatchObject({
			code: "unknown-output",
		});
		// The admin remote chooses the output; the panel and MQTT cannot.
		expect(
			(await core.invoke("audio.select", { id: "hdmi" }, ui)).status,
		).not.toBe("ok");
		expect(
			(await core.invoke("audio.select", { id: "hdmi" }, mqtt)).status,
		).not.toBe("ok");
		expect(world.current).toBe("usb");
		core.stop();

		Object.assign(world, { ids: ["hdmi"], current: "hdmi", volume: 20 });
		const again = makeCore({ platform: adapter, store });
		await vi.advanceTimersByTimeAsync(20);
		const later = () => again.state.get("settings.audio");
		expect(later()).toMatchObject({
			chosen: "usb",
			missing: true,
			volume: 85,
		});
		expect(world.volume).toBe(85);
		world.ids = ["hdmi", "usb"];
		await again.invoke("audio.refresh", {}, ui);
		expect(world.current).toBe("usb");
		expect(later().missing).toBe(false);
		await again.audioOutput.select(null);
		expect(later().chosen).toBeNull();
		expect(world.current).toBe("hdmi");
		again.stop();
	});

	it("uses the chosen display's sound again once the display wakes", async () => {
		const { world, adapter } = platform();
		const core = makeCore({ platform: adapter });
		const state = () => core.state.get("settings.audio");
		await vi.advanceTimersByTimeAsync(20);
		await core.audioOutput.select("hdmi");
		// The display sleeps: its sound goes, and the platform falls back to the other output.
		await core.invoke("display.sleep", {}, ui);
		Object.assign(world, { ids: ["usb"], current: "usb" });
		await core.invoke("audio.refresh", {}, ui);
		expect(state().missing).toBe(true);
		// It wakes, and its sound comes back a moment later.
		await core.invoke("display.wake", {}, ui);
		world.ids = ["hdmi", "usb"];
		await vi.advanceTimersByTimeAsync(3_100);
		expect(world.current).toBe("hdmi");
		expect(state().missing).toBe(false);
		core.stop();
	});

	it("says so when outputs cannot be listed, and does not stop the core", async () => {
		const { world, adapter } = platform();
		world.broken = true;
		const core = makeCore({ platform: adapter });
		await vi.advanceTimersByTimeAsync(20);
		expect(core.state.get("settings.audio").failed).toBe(true);
		core.stop();
	});

	it("needs the settings PIN when one is set, except for Media (ADR-036)", async () => {
		vi.useRealTimers();
		const { adapter, world } = platform();
		const core = makeCore({ platform: adapter });
		await core.invoke("pin.set", { pin: "1234" }, ui);
		await core.invoke("pin.lock", {}, ui);
		for (const category of ["master", "alarms", "notifications", "assistant"])
			expect(
				await core.invoke("audio.volume", { level: 90, category }, ui),
			).toMatchObject({ status: "failed", code: "pin-required" });
		expect(world.volume).toBe(50);
		expect(core.state.get("settings.audio").volumes).toEqual({
			media: 100,
			alarms: 100,
			notifications: 100,
			assistant: 100,
		});
		expect(
			(await core.invoke("audio.volume", { level: 40, category: "media" }, ui))
				.status,
		).toBe("ok");
		expect(core.audioOutput.mediaVolume()).toBe(40);
		core.stop();
	});
});

describe("sound categories (ADR-036)", () => {
	it("turns a volume into a gain on the cubic curve", async () => {
		const { volumeGain } = await import("../src/services/audio-output");
		expect(volumeGain(100)).toBe(1);
		expect(volumeGain(50)).toBeCloseTo(0.125);
		expect(volumeGain(0)).toBe(0);
		expect(volumeGain(150)).toBe(1);
	});

	it("keeps each category apart, down to 0, and over a restart", async () => {
		const { world, adapter } = platform();
		const store = new MemoryDocumentStore();
		const core = makeCore({ platform: adapter, store });
		await vi.advanceTimersByTimeAsync(20);
		const state = () => core.state.get("settings.audio");
		expect(state().volumes).toEqual({
			media: 100,
			alarms: 100,
			notifications: 100,
			assistant: 100,
		});
		await core.invoke(
			"audio.volume",
			{ level: 0, category: "notifications" },
			ui,
		);
		await core.invoke("audio.volume", { level: 35, category: "alarms" }, ui);
		await core.invoke("audio.volume", { level: 60, category: "media" }, ui);
		expect(state().volumes).toEqual({
			media: 60,
			alarms: 35,
			notifications: 0,
			assistant: 100,
		});
		// The master volume is untouched by any category.
		expect(world.volume).toBe(50);
		await vi.advanceTimersByTimeAsync(1000);
		core.stop();
		const again = makeCore({ platform: adapter, store });
		await vi.advanceTimersByTimeAsync(20);
		expect(again.state.get("settings.audio").volumes).toEqual({
			media: 60,
			alarms: 35,
			notifications: 0,
			assistant: 100,
		});
		again.stop();
	});

	it("needs a category, so nothing sets Master by leaving it out", async () => {
		const { world, adapter } = platform();
		const core = makeCore({ platform: adapter });
		await vi.advanceTimersByTimeAsync(20);
		expect((await core.invoke("audio.volume", { level: 10 }, ui)).status).toBe(
			"rejected",
		);
		expect(world.volume).toBe(50);
		core.stop();
	});

	it("lets MQTT set the Media volume only", async () => {
		const { world, adapter } = platform();
		const core = makeCore({ platform: adapter });
		await vi.advanceTimersByTimeAsync(20);
		for (const category of ["master", "alarms", "notifications", "assistant"])
			expect(
				await core.invoke("audio.volume", { level: 5, category }, mqtt),
			).toMatchObject({ status: "failed", code: "not-allowed" });
		expect(world.volume).toBe(50);
		expect(
			(
				await core.invoke(
					"audio.volume",
					{ level: 30, category: "media" },
					mqtt,
				)
			).status,
		).toBe("ok");
		expect(core.audioOutput.mediaVolume()).toBe(30);
		core.stop();
	});

	it("moves the Media volume a step up or down, from the panel but not over MQTT", async () => {
		const core = makeCore();
		const set = async (args: object, ctx: typeof ui | typeof mqtt = ui) => {
			const r = await core.invoke("audio.volume", args, ctx);
			return r.status === "failed" ? r.code : r.status;
		};
		expect(await set({ category: "media", step: -30 })).toBe("ok");
		expect(core.audioOutput.mediaVolume()).toBe(70);
		expect(await set({ category: "media", step: 10 }, mqtt)).toBe(
			"invalid-args",
		);
		for (const args of [
			{ category: "media" },
			{ category: "media", step: 10, level: 10 },
			{ category: "alarms", step: 10 },
			{ category: "master", step: 10 },
		])
			expect(await set(args), JSON.stringify(args)).toBe("invalid-args");
		expect(core.audioOutput.mediaVolume()).toBe(70);
		core.stop();
	});

	it("does not let media.volume set the hub's own volume", async () => {
		const core = makeCore();
		expect((await core.invoke("media.volume", { level: 10 }, ui)).status).toBe(
			"rejected",
		);
		expect(
			(await core.invoke("media.volume", { player: "x/y", level: 10 }, mqtt))
				.status,
		).not.toBe("ok");
		expect(core.audioOutput.mediaVolume()).toBe(100);
		core.stop();
	});
});
