import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryDocumentStore } from "../src/index";
import type { UpdateController, UpdatesState } from "../src/services/system";
import { makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

function controller(patch: Partial<UpdatesState> = {}) {
	const calls: string[] = [];
	let state: UpdatesState = {
		installed: "1.0.0",
		available: true,
		version: "1.1.0",
		checkedAt: 1,
		downloaded: true,
		canInstall: true,
		canRollback: false,
		busy: false,
		...patch,
	};
	const listeners = new Set<() => void>();
	const c: UpdateController = {
		status: () => state,
		check: async () => (calls.push("check"), state),
		install: async () => void calls.push("install"),
		rollback: async () => void calls.push("rollback"),
		onChange: (l) => (listeners.add(l), () => listeners.delete(l)),
	};
	return {
		c,
		calls,
		set: (p: Partial<UpdatesState>) => {
			state = { ...state, ...p };
			listeners.forEach((l) => l());
		},
	};
}

describe("updates on the panel (ADR-026)", () => {
	it("publishes the state and installs only from the UI, behind the settings PIN", async () => {
		const core = makeCore();
		const { c, calls, set } = controller();
		core.system.setController(c);
		expect(core.state.get("settings.updates")).toMatchObject({
			version: "1.1.0",
		});
		set({ version: "1.2.0" });
		expect(core.state.get("settings.updates")).toMatchObject({
			version: "1.2.0",
		});
		expect(await core.invoke("system.update", {}, mqtt)).toMatchObject({
			status: "rejected",
		});
		await core.invoke("pin.set", { pin: "2468" }, ui);
		await core.invoke("pin.lock", {}, ui);
		expect(await core.invoke("system.update", {}, ui)).toMatchObject({
			status: "failed",
			code: "pin-required",
		});
		await core.invoke("pin.unlock", { pin: "2468" }, ui);
		expect(await core.invoke("system.update", {}, ui)).toMatchObject({
			status: "ok",
		});
		expect(await core.invoke("system.check-updates", {}, ui)).toMatchObject({
			status: "ok",
		});
		expect(calls).toEqual(["install", "check"]);
		expect(await core.invoke("system.rollback", {}, ui)).toMatchObject({
			status: "failed",
			code: "not-ready",
		});
	});

	it("skips the version on offer, only that one, and remembers it", async () => {
		const store = new MemoryDocumentStore(() => 0);
		const core = makeCore({ store });
		const { c } = controller();
		core.system.setController(c);
		const skip = (version: string, on = true) =>
			core.invoke("system.skip-update", { version, skip: on }, ui);
		const skipped = () =>
			(core.state.get("settings.updates") as UpdatesState).skipped;
		expect(await skip("1.0.9")).toMatchObject({
			status: "failed",
			code: "not-available",
		});
		expect(skipped()).toBeUndefined();
		expect(await skip("1.1.0")).toMatchObject({ status: "ok" });
		expect(skipped()).toBe(true);
		// Still on offer to whoever asks for it.
		expect(await core.invoke("system.update", {}, ui)).toMatchObject({
			status: "ok",
		});
		core.stop();

		const next = makeCore({ store });
		const later = controller();
		next.system.setController(later.c);
		expect(next.system.updates()?.skipped).toBe(true);
		// A newer version is announced again.
		later.set({ version: "1.2.0" });
		expect(next.system.updates()?.skipped).toBeUndefined();
		later.set({ version: "1.1.0" });
		await next.invoke(
			"system.skip-update",
			{ version: "1.1.0", skip: false },
			ui,
		);
		expect(next.system.updates()?.skipped).toBeUndefined();
		next.stop();
	});

	it("skips only from the UI, behind the settings PIN", async () => {
		const core = makeCore();
		core.system.setController(controller().c);
		const args = { version: "1.1.0", skip: true };
		expect(await core.invoke("system.skip-update", args, mqtt)).toMatchObject({
			status: "rejected",
		});
		await core.invoke("pin.set", { pin: "2468" }, ui);
		await core.invoke("pin.lock", {}, ui);
		expect(await core.invoke("system.skip-update", args, ui)).toMatchObject({
			code: "pin-required",
		});
	});

	it("is unavailable without an updater", async () => {
		const core = makeCore();
		expect(await core.invoke("system.check-updates", {}, ui)).toMatchObject({
			status: "failed",
			code: "unavailable",
		});
	});
});
