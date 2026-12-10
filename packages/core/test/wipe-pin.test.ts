import { afterEach, describe, expect, it, vi } from "vitest";
import type { PresentedNotifications } from "../src/services/notifications";
import type { PinState } from "../src/services/pin";
import { MemoryDocumentStore } from "../src/store/document-store";
import { makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const wipe = (core: ReturnType<typeof makeCore>) =>
	(core.state.get("display") as { wipe?: { until: number } | null }).wipe ??
	null;

describe("wipe mode (design 7.3)", () => {
	it("runs for its countdown, extends by 30 s and is UI-only", async () => {
		const core = makeCore();
		expect(await core.invoke("wipe.start", {}, mqtt)).toMatchObject({
			reason: "not-exposed",
		});
		await core.invoke("wipe.start", {}, ui);
		const start = Date.now();
		expect(wipe(core)?.until).toBe(start + 60_000);
		await core.invoke("wipe.extend", {}, ui);
		expect(wipe(core)?.until).toBe(start + 90_000);
		await vi.advanceTimersByTimeAsync(89_000);
		expect(wipe(core)).not.toBeNull();
		await vi.advanceTimersByTimeAsync(1_000);
		expect(wipe(core)).toBeNull();
		core.stop();
	});

	it("holds toasts and notices until it ends, and an alarm ends it", async () => {
		const core = makeCore();
		await core.invoke("wipe.start", {}, ui);
		await core.invoke("notify.raise", { urgency: "info", title: "Parcel" }, ui);
		await core.invoke("notify.raise", { urgency: "notice", title: "Bins" }, ui);
		const presented = () =>
			core.state.get("notifications.presented") as PresentedNotifications;
		expect(presented().toasts).toEqual([]);
		expect(presented().notices).toEqual([]);
		// The toast does not time out while it waits.
		await vi.advanceTimersByTimeAsync(20_000);
		await core.invoke("notify.raise", { urgency: "alarm", title: "Smoke" }, ui);
		expect(wipe(core)).toBeNull();
		expect(presented().toasts.map((n) => n.title)).toEqual(["Parcel"]);
		expect(presented().notices.map((n) => n.title)).toEqual(["Bins"]);
		core.stop();
	});

	it("ends with wipe.end (the two-finger hold)", async () => {
		const core = makeCore();
		await core.invoke("wipe.start", { seconds: 30 }, ui);
		await core.invoke("wipe.end", {}, ui);
		expect(wipe(core)).toBeNull();
		core.stop();
	});
});

describe("settings PIN (design 8)", () => {
	const pinState = (core: ReturnType<typeof makeCore>) =>
		core.state.get("settings.pin") as PinState;

	it("is off by default, and once set gates settings and edit mode", async () => {
		const store = new MemoryDocumentStore(() => Date.now());
		const core = makeCore({ store });
		expect(pinState(core).set).toBe(false);
		expect(
			await core.invoke("settings.update", { theme: "dark" }, ui),
		).toMatchObject({ status: "ok" });
		await core.invoke("pin.set", { pin: "2468" }, ui);
		await core.invoke("pin.lock", {}, ui);
		expect(
			await core.invoke("settings.update", { theme: "light" }, ui),
		).toMatchObject({ code: "pin-required" });
		expect(
			await core.invoke("layout.edit", { active: true }, ui),
		).toMatchObject({ code: "pin-required" });
		expect(
			await core.invoke("layout.edit", { active: false }, ui),
		).toMatchObject({ status: "ok" });
		expect(await core.invoke("pin.unlock", { pin: "1111" }, ui)).toMatchObject({
			code: "wrong-pin",
		});
		expect(await core.invoke("pin.unlock", { pin: "2468" }, ui)).toMatchObject({
			status: "ok",
		});
		expect(
			await core.invoke("settings.update", { theme: "light" }, ui),
		).toMatchObject({ status: "ok" });
		// It locks again after a few minutes without use.
		await vi.advanceTimersByTimeAsync(5 * 60_000 + 1);
		expect(
			await core.invoke("settings.update", { theme: "dark" }, ui),
		).toMatchObject({ code: "pin-required" });
		// Only a salted hash is stored.
		await vi.advanceTimersByTimeAsync(50);
		const saved = JSON.stringify(store.read("pin"));
		expect(saved).not.toContain("2468");
		expect(saved).toContain("hash");
		core.stop();
	});

	it("backs off after repeated wrong entries", async () => {
		const core = makeCore();
		await core.invoke("pin.set", { pin: "2468" }, ui);
		for (let i = 0; i < 3; i++)
			await core.invoke("pin.unlock", { pin: "0000" }, ui);
		expect(await core.invoke("pin.unlock", { pin: "2468" }, ui)).toMatchObject({
			code: "locked-out",
		});
		expect(pinState(core).retryAt).toBe(Date.now() + 30_000);
		await vi.advanceTimersByTimeAsync(30_000);
		expect(await core.invoke("pin.unlock", { pin: "2468" }, ui)).toMatchObject({
			status: "ok",
		});
		core.stop();
	});

	it("needs the current PIN to change or clear it, survives a restart, and resets only from the host", async () => {
		const store = new MemoryDocumentStore(() => Date.now());
		const core = makeCore({ store });
		await core.invoke("pin.set", { pin: "2468" }, ui);
		expect(await core.invoke("pin.set", { pin: "1357" }, ui)).toMatchObject({
			code: "pin-required",
		});
		expect(
			await core.invoke("pin.clear", { current: "9999" }, ui),
		).toMatchObject({ code: "wrong-pin" });
		expect(
			await core.invoke("pin.unlock", { pin: "2468" }, mqtt),
		).toMatchObject({ reason: "not-exposed" });
		core.stop();
		const again = makeCore({ store });
		expect(pinState(again).set).toBe(true);
		expect(
			await again.invoke("settings.update", { theme: "light" }, ui),
		).toMatchObject({ code: "pin-required" });
		again.pin.reset();
		expect(pinState(again).set).toBe(false);
		expect(
			await again.invoke("settings.update", { theme: "light" }, ui),
		).toMatchObject({ status: "ok" });
		again.stop();
	});
});

describe("alarm sounds (design 4.5)", () => {
	it("lists only MP3 file names and accepts a chosen sound", async () => {
		const core = makeCore();
		core.sounds.setFiles(["kitchen.mp3", "notes.txt", "../x.mp3", "Bell.MP3"]);
		expect(core.state.get("settings.sounds")).toEqual({
			files: [
				{ id: "Bell.MP3", name: "Bell" },
				{ id: "kitchen.mp3", name: "kitchen" },
			],
		});
		expect(
			await core.invoke("settings.update", { timerSound: "kitchen.mp3" }, ui),
		).toMatchObject({ status: "ok" });
		expect(
			await core.invoke("settings.update", { timerSound: "../etc/x" }, ui),
		).toMatchObject({ reason: "invalid-args" });
		core.stop();
	});
});
