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
			timerSource: { use: "automatic" },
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
			timers: { list: null, why: "no-assistant", assistant: false, lists: [] },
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

	describe("where timers are kept", () => {
		const kitchen = { id: "home/kitchen", name: "Kitchen satellite" };
		const hall = { id: "home/hall", name: "Hall satellite" };
		const withTimers = async (
			view: object,
			timerSource: object = { use: "automatic" },
		) => {
			Object.assign(results["settings.read"] as object, { timerSource });
			Object.assign(results["panel.read"] as object, { timers: view });
			const page = await open();
			return {
				...page,
				now: () =>
					page.w.findAll("[data-timer-source-now] li").map((li) => li.text()),
				choices: () =>
					page.w
						.findAll("[data-timer-source] option")
						.map((o) => o.text().trim()),
			};
		};

		it("offers each list, and says which is in use and why", async () => {
			const { w, save, now, choices } = await withTimers({
				list: { ...kitchen, own: true },
				why: "satellite",
				silences: true,
				assistant: true,
				lists: [
					{ ...hall, provider: "home", own: false },
					{ ...kitchen, provider: "home", own: true },
				],
			});
			expect(choices()).toEqual([
				"Automatic (recommended)",
				"This hub",
				"Hall satellite",
				"Kitchen satellite (the panel's own satellite)",
			]);
			expect(now()).toEqual([
				"Now on the list Kitchen satellite, of the panel's own voice satellite.",
				"Stopping a timer on the panel also stops the satellite ringing, and the other way round.",
			]);
			await w.get("[data-timer-source]").setValue(hall.id);
			// The assistant has said whose it is.
			expect(w.find("[data-timer-source-own]").exists()).toBe(false);
			await save();
			expect(sent("settings.update")).toEqual({
				timerSource: { use: "list", list: hall.id },
			});
			w.unmount();
		});

		it("asks whose a list is when no assistant says so", async () => {
			const { w, save, now } = await withTimers(
				{
					list: { ...hall, own: false },
					why: "chosen",
					away: true,
					assistant: false,
					lists: [{ ...hall, provider: "home" }],
				},
				{ use: "list", list: hall.id },
			);
			expect(now()).toEqual([
				"Now on the list Hall satellite, as chosen.",
				"That list cannot be reached now. The panel's timers run on and ring on time, and the list is told when it is back.",
				"It belongs to another satellite, so its timers show on the panel only while that list can be reached.",
			]);
			const own = w.get("[data-timer-source-own]");
			await own.setValue(true);
			await own.setValue(false);
			expect(w.find("[data-panel-unsaved]").exists()).toBe(false);
			await own.setValue(true);
			await save();
			expect(sent("settings.update")).toEqual({
				timerSource: { use: "list", list: hall.id, own: true },
			});
			w.unmount();
		});

		it("says what happens to timers set by voice when this hub keeps its own", async () => {
			const { w, now } = await withTimers(
				{ list: null, why: "chosen", assistant: true, lists: [] },
				{ use: "hub" },
			);
			expect(now()).toEqual([
				"Now kept by this hub, as chosen.",
				"Timers that people set by voice stay with their satellite, and do not show on the panel.",
			]);
			w.unmount();
		});

		it("says where they go next, and keeps a chosen list that has gone, marked", async () => {
			const gone = await withTimers(
				{
					list: { ...kitchen, own: true },
					why: "chosen",
					away: true,
					assistant: true,
					lists: [],
				},
				{ use: "list", list: kitchen.id },
			);
			expect(gone.w.get("[data-timer-source-missing]").text()).toBe(
				"Kitchen satellite (not found now)",
			);
			gone.w.unmount();
			const base = { assistant: true, lists: [] };
			const toList = await withTimers({
				...base,
				list: null,
				why: "satellite",
				next: { ...kitchen, own: true },
			});
			expect(toList.now()).toEqual([
				"Now kept by this hub, until no timer runs or rings.",
				"Then on the list Kitchen satellite, of the panel's own voice satellite.",
			]);
			toList.w.unmount();
			const toHub = await withTimers({
				...base,
				list: { ...kitchen, own: true },
				why: "no-assistant",
				next: "hub",
			});
			expect(toHub.now().slice(0, 2)).toEqual([
				"Now on the list Kitchen satellite, until no timer runs or rings.",
				"Then kept by this hub: no voice assistant is set up.",
			]);
			toHub.w.unmount();
		});

		it("tells lists of one name apart", async () => {
			const other = { id: "home/study", name: kitchen.name };
			const third = { id: "home/attic", name: kitchen.name };
			const { w, now, choices } = await withTimers({
				list: { ...other, own: false },
				why: "satellite",
				next: { ...kitchen, own: true },
				assistant: true,
				lists: [
					{ ...kitchen, provider: "home", own: true },
					{ ...other, provider: "home", own: false },
					{ ...third, provider: "home", own: false },
				],
			});
			expect(choices().slice(2)).toEqual([
				"Kitchen satellite (the panel's own satellite)",
				"Kitchen satellite (home/study)",
				"Kitchen satellite (home/attic)",
			]);
			// The one that they are on now is not the panel's own.
			expect(now().slice(0, 3)).toEqual([
				"Now on the list Kitchen satellite, until no timer runs or rings.",
				"Then on the list Kitchen satellite, of the panel's own voice satellite.",
				"It belongs to another satellite, so its timers show on the panel only while that list can be reached.",
			]);
			w.unmount();
		});
	});

	it("keeps a chosen sound file that has gone, marked", async () => {
		(results["settings.read"] as Record<string, unknown>).timerSound =
			"old.mp3";
		const { w } = await open();
		expect(w.get("[data-sound-missing]").text()).toContain("old.mp3");
		w.unmount();
	});
});
