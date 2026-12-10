import { afterEach, describe, expect, it } from "vitest";
import { inOrder, moved, slotAt } from "@skyhold/ui-kit";
import { buttonByText, mountApp, openSettings, settle } from "./helpers";

afterEach(() => {
	document.body.innerHTML = "";
});

async function openApps(options?: Parameters<typeof mountApp>[0]) {
	const { wrapper, core } = await mountApp(options);
	await wrapper.get('[data-dock="apps"]').trigger("click");
	await settle();
	const dialog = wrapper.get('[role="dialog"][aria-label="Apps"]');
	const tiles = () => dialog.findAll("[data-apps-tile]");
	const ids = () => tiles().map((b) => b.attributes("data-app")!);
	const press = async (text: string) => {
		await buttonByText(dialog as never, text).trigger("click");
		await settle();
	};
	const tap = async (id: string) => {
		await dialog.get(`[data-app="${id}"]`).trigger("click");
		await settle();
	};
	/** From Settings › Dock, which opens Apps to be rearranged. */
	const rearrange = async () => {
		const settings = await openSettings(wrapper, "Dock");
		await buttonByText(settings as never, "Rearrange apps").trigger("click");
		await settle();
	};
	const settingsOpen = () =>
		wrapper.find('[role="dialog"][aria-label="Settings"]').exists();
	return {
		wrapper,
		core,
		dialog,
		tiles,
		ids,
		press,
		tap,
		rearrange,
		settingsOpen,
	};
}

describe("the order of Apps", () => {
	it("marks each app as the dock does: on screen, or kept to resume", async () => {
		const { wrapper, core } = await mountApp();
		const ui = { channel: "ui", source: "ui" } as const;
		await core.invoke(
			"widget.open",
			{ type: "draw", target: { zone: "adult" } },
			ui,
		);
		await settle();
		await wrapper.get('[data-dock="apps"]').trigger("click");
		await settle();
		const tile = (id: string) =>
			wrapper.get(`[role="dialog"][aria-label="Apps"] [data-app="${id}"]`);
		expect(
			tile("draw").get("[data-app-status]").attributes("data-app-status"),
		).toBe("open");
		expect(tile("draw").attributes("aria-description")).toBeTruthy();
		expect(tile("recipes").find("[data-app-status]").exists()).toBe(false);
		const widgetId = Object.values(core.state.get("widgets.instances")!).find(
			(w) => w.type === "draw",
		)!.id;
		// Minimised, it is kept to resume.
		await core.invoke("widget.minimise", { widgetId }, ui);
		await settle();
		expect(
			tile("draw").get("[data-app-status]").attributes("data-app-status"),
		).toBe("kept");
		core.stop();
	});

	it("puts chosen apps first, then the rest, and ignores unknown ones", () => {
		expect(inOrder(["a", "b", "c"], ["c", "gone", "a"])).toEqual([
			"c",
			"a",
			"b",
		]);
	});

	it("leaves apps that are not shown in their places", () => {
		const all = ["a", "hidden", "b", "c"];
		expect(moved(all, ["a", "b", "c"], "c", "a")).toEqual([
			"c",
			"hidden",
			"a",
			"b",
		]);
		expect(moved(all, ["a", "b", "c"], "a", "c")).toEqual([
			"b",
			"hidden",
			"c",
			"a",
		]);
	});

	it("moves an app by tap and tap, and goes back to the default order", async () => {
		const a = await openApps();
		const before = a.ids();
		const last = before.at(-1)!;
		await a.rearrange();
		await a.tap(last);
		await a.tap(before[0]!);
		const after = [last, ...before.slice(0, -1)];
		expect(a.ids()).toEqual(after);
		expect(a.core.settings.get().appOrder).toEqual(after);
		// The dock has its own order.
		expect(a.core.settings.get().pinnedApps).toEqual(["recipes", "draw"]);
		await a.press("Default order");
		expect(a.ids()).toEqual(before);
		expect(a.core.settings.get().appOrder).toEqual([]);
		a.core.stop();
	});

	it("opens a slot where a dragged app would go, and inserts it there", async () => {
		const a = await openApps();
		const before = a.ids();
		await a.rearrange();
		// One row of 100 px tiles; jsdom has no layout of its own.
		const tiles = a.tiles().map((t) => t.element as HTMLElement);
		const set = (el: HTMLElement, name: string, value: number) =>
			Object.defineProperty(el, name, { value, configurable: true });
		tiles.forEach((el, i) => {
			set(el, "offsetLeft", i * 100);
			set(el, "offsetTop", 0);
			set(el, "offsetWidth", 100);
			set(el, "offsetHeight", 100);
		});
		const grid = tiles[0]!.parentElement!;
		set(grid, "offsetWidth", tiles.length * 100);
		set(grid, "offsetHeight", 100);
		const first = tiles[0]!;
		const send = async (type: string, clientX: number) => {
			first.dispatchEvent(
				new PointerEvent(type, { bubbles: true, pointerId: 1, clientX }),
			);
			await settle();
		};
		const visual = () =>
			a
				.tiles()
				.map((t) => t.element as HTMLElement)
				.sort((x, y) => Number(x.style.order) - Number(y.style.order))
				.map((t) => t.dataset.app);

		// Cancelled (the system took the pointer): nothing changes.
		await send("pointerdown", 0);
		await send("pointermove", 200);
		await send("pointercancel", 200);
		expect(a.ids()).toEqual(before);

		await send("pointerdown", 0);
		await send("pointermove", 120);
		expect(visual().slice(0, 3)).toEqual([before[1], before[0], before[2]]);
		await send("pointermove", 200);
		expect(visual().slice(0, 3)).toEqual([before[1], before[2], before[0]]);
		expect(a.dialog.get(".apps__item--placeholder").element).toBe(first);
		expect(a.dialog.find(".apps__ghost").exists()).toBe(true);
		// Nothing is saved until it is dropped, and the drag's click is not a tap.
		expect(a.core.settings.get().appOrder).toEqual([]);
		first.dispatchEvent(
			new PointerEvent("pointerup", {
				bubbles: true,
				pointerId: 1,
				clientX: 200,
			}),
		);
		first.click();
		await settle();
		expect(a.ids().slice(0, 3)).toEqual([before[1], before[2], before[0]]);
		expect(a.dialog.find(".apps__item--picked").exists()).toBe(false);
		expect(a.dialog.find(".apps__ghost").exists()).toBe(false);
		a.core.stop();
	});

	it("takes the row first, so past the end of the last row is its end", () => {
		const at = (x: number, y: number) => ({ x, y, width: 100, height: 100 });
		const slots = [at(0, 0), at(110, 0), at(220, 0), at(0, 110)];
		expect(slotAt(slots, 50, 50)).toBe(0);
		expect(slotAt(slots, 280, 60)).toBe(2);
		expect(slotAt(slots, 270, 150)).toBe(3);
	});

	it("asks for the settings PIN, and keeps the old order when it is cancelled", async () => {
		const a = await openApps();
		await a.rearrange();
		await a.core.invoke(
			"pin.set",
			{ pin: "1234" },
			{ channel: "ui", source: "ui" },
		);
		await a.core.invoke("pin.lock", {}, { channel: "ui", source: "ui" });
		const before = a.ids();
		await a.tap(before[1]!);
		await a.tap(before[0]!);
		const { pinRequest } = await import("../src/overlay/pinGate");
		expect(pinRequest.value).not.toBeNull();
		pinRequest.value!.cancel();
		await settle();
		expect(a.ids()).toEqual(before);
		expect(a.core.settings.get().appOrder).toEqual([]);
		a.core.stop();
	});

	it("goes back to Settings › Dock on Done, and Apps launches again", async () => {
		const a = await openApps();
		expect(a.dialog.text()).not.toContain("Rearrange");
		await a.rearrange();
		expect(a.settingsOpen()).toBe(false);
		await a.press("Done");
		expect(a.settingsOpen()).toBe(true);
		const settings = a.wrapper.get('[role="dialog"][aria-label="Settings"]');
		expect(settings.find('[data-dock-settings="pinned"]').exists()).toBe(true);
		await buttonByText(settings as never, "Close").trigger("click");
		await settle();
		await a.tap("draw");
		expect(a.wrapper.find('[role="dialog"][aria-label="Apps"]').exists()).toBe(
			false,
		);
		a.core.stop();
	});

	it("is over when Apps is closed", async () => {
		const a = await openApps();
		await a.rearrange();
		await a.wrapper.get(".sky-dialog__scrim").trigger("click");
		await settle();
		await a.wrapper.get('[data-dock="apps"]').trigger("click");
		await settle();
		expect(a.wrapper.find('[data-apps="settings"]').exists()).toBe(true);
		a.core.stop();
	});
});
