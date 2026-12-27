import type { UpdateController, UpdatesState } from "@skyhold/core";
import { afterEach, describe, expect, it } from "vitest";
import { buttonByText, mountApp, openSettings, settle } from "./helpers";

afterEach(() => {
	document.body.innerHTML = "";
});

const MB = 1024 * 1024;

async function open() {
	const { wrapper, core } = await mountApp();
	let state: UpdatesState = {
		installed: "1.0.0",
		available: true,
		version: "1.1.0",
		sizeBytes: 100 * MB,
		checkedAt: 1,
		downloaded: false,
		canInstall: true,
		canRollback: false,
		busy: false,
	};
	const listeners = new Set<() => void>();
	const asked: string[] = [];
	const controller: UpdateController = {
		status: () => state,
		check: async () => (asked.push("check"), state),
		install: async () => void asked.push("install"),
		rollback: async () => void asked.push("rollback"),
		onChange: (l) => (listeners.add(l), () => listeners.delete(l)),
	};
	core.system.setController(controller);
	const settings = await openSettings(wrapper, "System");
	const set = async (patch: Partial<UpdatesState>) => {
		state = { ...state, ...patch };
		for (const l of listeners) l();
		await settle();
	};
	return {
		wrapper,
		core,
		section: () => settings.get("[data-updates]"),
		set,
		asked,
	};
}

describe("updates on the panel (ADR-045)", () => {
	it("says how large an update is, and shows how far its download is", async () => {
		const { wrapper, section, set, asked } = await open();
		expect(section().get("[data-update-size]").text()).toContain("100");
		expect(section().find("[data-update-activity]").exists()).toBe(false);
		await buttonByText(wrapper, "Download and install")!.trigger("click");
		await settle();
		expect(asked).toEqual(["install"]);
		await set({
			busy: true,
			phase: "downloading",
			receivedBytes: 42 * MB,
		});
		expect(
			section().get('[role="progressbar"]').attributes("aria-valuenow"),
		).toBe("42");
		expect(section().get("[data-update-activity]").text()).toContain("42%");
		await set({ phase: "installing" });
		expect(section().find('[role="progressbar"]').exists()).toBe(false);
		expect(section().text()).toContain("Skyhold restarts by itself");
	});

	it("skips a version, keeps the way to install it, and takes the skip back", async () => {
		const { wrapper, core, section } = await open();
		await buttonByText(wrapper, "Skip this version")!.trigger("click");
		await settle();
		expect(core.system.updates()?.skipped).toBe(true);
		expect(section().text()).toContain("Skipped");
		expect(buttonByText(wrapper, "Download and install")).toBeTruthy();
		await buttonByText(wrapper, "Stop skipping it")!.trigger("click");
		await settle();
		expect(core.system.updates()?.skipped).toBeUndefined();
	});
});
