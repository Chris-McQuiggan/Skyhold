import type { ElementOptions } from "@skyhold/core";
import { mount } from "@vue/test-utils";
import { shallowRef } from "vue";
import { describe, expect, it, vi } from "vitest";
import { createAppI18n } from "../src/i18n";

const widgets = shallowRef<Record<string, unknown>>({});
vi.mock("../src/bridge/useCore", () => ({
	useCoreState: () => widgets,
}));
const { default: CommuteElementSettings } =
	await import("../src/layout/CommuteElementSettings.vue");

const open = (options: ElementOptions) =>
	mount(CommuteElementSettings, {
		props: { options },
		global: { plugins: [createAppI18n()] },
	});
const saved = (w: ReturnType<typeof open>) =>
	(w.emitted("save") ?? []).map((e) => e[0]);
const byLabel = (w: ReturnType<typeof open>, label: string) =>
	w.get(`button[aria-label="${label}"]`);

describe("Commute element settings", () => {
	it("offers the pages, their order and rotation while the carousel is on", async () => {
		widgets.value = {};
		const w = open({ showDepartures: false, departureRows: 3 });
		// Only the default app: no app choice.
		expect(w.find("[data-commute-app]").exists()).toBe(false);
		expect(w.text()).toContain("Page shown first");
		await w.get('[data-commute-page="departures"]').trigger("click");
		await w.get('[data-commute-page="times"]').trigger("click");
		await w.get('[data-choice="status"]').trigger("click");
		await w.get("[data-commute-rotate] [role=switch]").trigger("click");
		await w.get("[data-commute-carousel] [role=switch]").trigger("click");
		expect(saved(w)).toEqual([
			{ showDepartures: true },
			{ showTimes: false },
			{ page: "status" },
			{ rotate: false },
			{ carousel: false },
		]);
	});

	it("says an element with no pages is hidden", () => {
		widgets.value = {};
		const w = open({
			showTimes: false,
			showStatus: false,
			showDepartures: false,
		});
		expect(w.text()).toContain("With no pages, the element is hidden");
	});

	it("shows one page with the carousel off, and no rotation", () => {
		widgets.value = {};
		const w = open({ carousel: false });
		expect(w.text()).toContain("Page shown");
		expect(w.text()).not.toContain("Page shown first");
		expect(w.find("[data-commute-rotate]").exists()).toBe(false);
		expect(w.find("[data-commute-page]").exists()).toBe(false);
	});

	it("changes the departure rows within one to ten", async () => {
		widgets.value = {};
		const w = open({ departureRows: 1 });
		expect(byLabel(w, "Fewer").attributes("disabled")).toBeDefined();
		await byLabel(w, "More").trigger("click");
		const top = open({ departureRows: 10 });
		expect(byLabel(top, "More").attributes("disabled")).toBeDefined();
		await byLabel(top, "Fewer").trigger("click");
		expect(saved(w)).toEqual([{ departureRows: 2 }]);
		expect(saved(top)).toEqual([{ departureRows: 9 }]);
	});

	it("chooses between commute apps, and keeps a removed one until another is chosen", async () => {
		widgets.value = {
			commute: { id: "commute", type: "commute" },
			school: { id: "school", type: "commute", name: "School run" },
			clock: { id: "clock", type: "clock" },
		};
		const w = open({});
		expect(w.get("[data-commute-app]").text()).toContain("School run");
		await w.get('[data-choice="school"]').trigger("click");
		await w.get('[data-choice="commute"]').trigger("click");
		expect(saved(w)).toEqual([{ app: ["school"] }, { app: [] }]);
		const gone = open({ app: ["old"] });
		expect(gone.get("[data-commute-app]").text()).toContain("Removed app");
	});
});
