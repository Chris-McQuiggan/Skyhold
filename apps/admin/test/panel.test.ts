import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../src/i18n";

const calls: Array<{ name: string; args: unknown }> = [];
let results: Record<string, unknown> = {};
/** Operations that fail once, with this error code. */
let fail: Record<string, string> = {};
vi.mock("../src/api", () => {
	class ApiError extends Error {
		constructor(
			readonly status: number,
			readonly code: string,
			message: string,
		) {
			super(message);
		}
	}
	return {
		ApiError,
		op: vi.fn(async (name: string, args?: unknown) => {
			calls.push({ name, args });
			const code = fail[name];
			if (code) {
				delete fail[name];
				throw new ApiError(400, code, `failed: ${code}`);
			}
			return structuredClone(results[name] ?? {});
		}),
		auth: { reauth: null, username: "", signedOut: false },
		logout: vi.fn(async () => {}),
		reauth: vi.fn(async () => null),
		events: vi.fn(() => () => {}),
		download: vi.fn(async () => {}),
	};
});

const { default: PanelPage } = await import("../src/pages/PanelPage.vue");

const sent = (name: string) =>
	calls.filter((c) => c.name === name).at(-1)?.args;
const app = (id: string, more = {}) => ({
	id,
	type: id,
	icon: "list",
	hidden: false,
	...more,
});

beforeEach(() => {
	calls.length = 0;
	fail = {};
	results = {
		"settings.read": {
			theme: "auto",
			mounting: null,
			reachZones: { mode: "mounting" },
			pinnedApps: ["recipes", "gone", "draw"],
			showUnavailableApps: false,
			timerPresetsMin: [1, 3, 5],
			timerSound: "default",
			skipBackSec: 10,
			skipForwardSec: 30,
		},
		"panel.read": {
			mounting: {
				topEdgeCm: 200,
				activeHeightCm: 121,
				canvasWidthPx: 1080,
				canvasHeightPx: 1920,
				stretchFromCm: 180,
				sharedBelowCm: 115,
			},
			defaults: { topEdgeCm: 200, activeHeightCm: 121 },
			zones: {
				stretch: { topPx: 0, bottomPx: 320 },
				adult: { topPx: 320, bottomPx: 1350 },
				shared: { topPx: 1350, bottomPx: 1920 },
			},
			dockPx: 184,
			sounds: [{ id: "bell.mp3", name: "bell" }],
		},
		"widgets.read": {
			configured: [
				app("recipes"),
				app("draw"),
				app("lists"),
				app("watch", { hidden: true }),
				app("clock", { glanceOnly: true }),
			],
			types: [],
			available: ["recipes", "draw"],
		},
	};
});

async function open() {
	const w = mount(PanelPage, { global: { plugins: [i18n] } });
	await flushPromises();
	const saveButton = () => w.get("[data-panel-save]");
	const save = async () => {
		await saveButton().trigger("click");
		await flushPromises();
	};
	return { w, saveButton, save };
}

describe("Panel page", () => {
	it("records the mounting height, sending only what changed", async () => {
		const { w, saveButton, save } = await open();
		expect(
			(w.get("[data-mounting-defaults]").element as HTMLInputElement).checked,
		).toBe(true);
		expect(saveButton().attributes("disabled")).toBeDefined();
		await w.get("[data-mounting-defaults]").setValue(false);
		await w.get('[data-mounting="topEdgeCm"]').setValue(210);
		expect(w.find("[data-panel-unsaved]").exists()).toBe(true);
		// The zones follow the new height before it is saved.
		expect(w.get('[data-zone-row="stretch"]').text()).toContain("0–480 px");
		await save();
		expect(sent("settings.update")).toEqual({
			mounting: { topEdgeCm: 210, activeHeightCm: 121 },
		});
		w.unmount();
	});

	it("sets zones by hand from those in effect, and refuses a shared zone too small", async () => {
		const { w, saveButton, save } = await open();
		await w.get("[data-zone-mode]").setValue("custom");
		expect(
			(w.get('[data-zone="adultBottomPx"]').element as HTMLInputElement).value,
		).toBe("1350");
		await w.get('[data-zone="adultBottomPx"]').setValue(1800);
		expect(w.find("[data-zone-too-small]").exists()).toBe(true);
		expect(saveButton().attributes("disabled")).toBeDefined();
		await w.get('[data-zone="adultBottomPx"]').setValue(1400);
		expect(w.find("[data-zone-too-small]").exists()).toBe(false);
		await save();
		expect(sent("settings.update")).toEqual({
			reachZones: {
				mode: "custom",
				stretchBottomPx: 320,
				adultBottomPx: 1400,
				canvasHeightPx: 1920,
			},
		});
		w.unmount();
	});

	it("turns on scrolling where the zones need it, then saves again", async () => {
		const { w, save } = await open();
		await w.get("[data-zone-mode]").setValue("custom");
		await w.get('[data-zone="stretchBottomPx"]').setValue(700);
		fail["settings.update"] = "needs-scrolling";
		await save();
		expect(w.text()).toContain("failed: needs-scrolling");
		await w.get("[data-fit-zones]").trigger("click");
		await flushPromises();
		expect(sent("layouts.fitZones")).toEqual({
			stretchBottomPx: 700,
			adultBottomPx: 1350,
		});
		expect(calls.filter((c) => c.name === "settings.update")).toHaveLength(2);
		expect(w.find("[data-fit-zones]").exists()).toBe(false);
		w.unmount();
	});

	it("changes the dock, keeping a pinned app that is not configured", async () => {
		const { w, save } = await open();
		const rows = () =>
			w
				.findAll("[data-panel-dock] [data-item]")
				.map((r) => r.attributes("data-item"));
		expect(rows()).toEqual(["recipes", "draw"]);
		// Hidden and glance-only apps are never offered.
		const offered = w
			.findAll("[data-dock-add] option")
			.map((o) => o.attributes("value"));
		expect(offered).toEqual(["", "lists"]);
		await w.get("[data-dock-add]").setValue("lists");
		await w.get("[data-panel-dock] .add button").trigger("click");
		await w.get('[data-item="recipes"] [data-remove]').trigger("click");
		await w.get("[data-show-unavailable]").setValue(true);
		await save();
		expect(sent("settings.update")).toEqual({
			pinnedApps: ["gone", "draw", "lists"],
			showUnavailableApps: true,
		});
		w.unmount();
	});

	it("saves timer presets, sound and skip lengths, and checks the presets", async () => {
		const { w, saveButton, save } = await open();
		const sounds = w
			.findAll("[data-timer-sound] option")
			.map((o) => o.attributes("value"));
		expect(sounds).toContain("chime");
		expect(sounds).toContain("bell.mp3");
		await w.get("[data-timer-presets]").setValue("2, 0");
		expect(saveButton().attributes("disabled")).toBeDefined();
		await w.get("[data-timer-presets]").setValue("2, 4 20");
		await w.get("[data-timer-sound]").setValue("bell.mp3");
		await w.get('[data-skip="skipForwardSec"]').setValue("60");
		await save();
		expect(sent("settings.update")).toEqual({
			timerPresetsMin: [2, 4, 20],
			timerSound: "bell.mp3",
			skipForwardSec: 60,
		});
		w.unmount();
	});

	it("keeps a chosen sound file that has gone, marked", async () => {
		(results["settings.read"] as Record<string, unknown>).timerSound =
			"old.mp3";
		const { w } = await open();
		expect(w.get("[data-sound-missing]").text()).toContain("old.mp3");
		w.unmount();
	});
});
