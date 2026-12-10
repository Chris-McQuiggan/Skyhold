import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { h, nextTick } from "vue";
import { FH_SCROLL_LABELS, SkyScrollArea } from "../src";

/** jsdom does no layout, so give the viewport a size and a content height. */
function size(el: HTMLElement, client: number, content: number, top = 0) {
	Object.defineProperty(el, "clientHeight", {
		value: client,
		configurable: true,
	});
	Object.defineProperty(el, "scrollHeight", {
		value: content,
		configurable: true,
	});
	el.scrollTop = top;
}

describe("SkyScrollArea", () => {
	const mountArea = () =>
		mount(SkyScrollArea, {
			slots: { default: () => h("p", "Content") },
			global: {
				provide: {
					[FH_SCROLL_LABELS as symbol]: () => ({ up: "Up", down: "Down" }),
				},
			},
		});

	it("shows no controls when everything fits", async () => {
		const w = mountArea();
		const viewport = w.get(".sky-scroll__viewport").element as HTMLElement;
		size(viewport, 300, 300);
		w.vm.measure();
		await nextTick();
		expect(w.find("[data-scroll-up]").exists()).toBe(false);
		expect(w.find("[data-scroll-down]").exists()).toBe(false);
	});

	it("shows a labelled control only in a direction that can scroll", async () => {
		const w = mountArea();
		const viewport = w.get(".sky-scroll__viewport").element as HTMLElement;
		size(viewport, 300, 900);
		w.vm.measure();
		await nextTick();
		expect(w.find("[data-scroll-up]").exists()).toBe(false);
		expect(w.get("[data-scroll-down]").attributes("aria-label")).toBe("Down");
		expect(w.get(".sky-scroll__viewport").classes()).toContain(
			"sky-scroll__viewport--more-down",
		);

		size(viewport, 300, 900, 600);
		await w.get(".sky-scroll__viewport").trigger("scroll");
		expect(w.get("[data-scroll-up]").attributes("aria-label")).toBe("Up");
		expect(w.find("[data-scroll-down]").exists()).toBe(false);
		expect(w.emitted("scroll")).toHaveLength(1);
	});
});
