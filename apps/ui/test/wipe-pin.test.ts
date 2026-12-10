import { afterEach, describe, expect, it, vi } from "vitest";
import { buttonByText, mountApp, openSettings, settle } from "./helpers";

afterEach(() => {
	document.body.innerHTML = "";
});

const ui = { channel: "ui", source: "ui" } as const;
const pointer = (type: string, pointerId: number) =>
	new PointerEvent(type, { bubbles: true, pointerId });

describe("wipe mode", () => {
	it("covers the screen and ends only after a two-finger hold", async () => {
		const { wrapper, core } = await mountApp();
		await core.invoke("wipe.start", {}, ui);
		await settle();
		const overlay = wrapper.get(".wipe");
		expect(overlay.text()).toContain("Hold with two fingers to finish");
		const finish = overlay.get(".wipe__finish").element;
		// One finger (or a cloth that only registers one contact) does nothing.
		finish.dispatchEvent(pointer("pointerdown", 1));
		await new Promise((r) => setTimeout(r, 2100));
		await settle();
		expect(wrapper.find(".wipe").exists()).toBe(true);
		finish.dispatchEvent(pointer("pointerdown", 2));
		await new Promise((r) => setTimeout(r, 2100));
		await settle();
		expect(wrapper.find(".wipe").exists()).toBe(false);
		core.stop();
	}, 10_000);

	it("adds 30 seconds", async () => {
		const { wrapper, core } = await mountApp();
		await core.invoke("wipe.start", { seconds: 30 }, ui);
		await settle();
		await buttonByText(wrapper.get(".wipe") as never, "+30 s").trigger("click");
		await settle();
		const until = (
			core.state.get("display") as {
				wipe: { until: number; startedAt: number };
			}
		).wipe;
		expect(until.until - until.startedAt).toBe(60_000);
		core.stop();
	});
});

describe("settings PIN", () => {
	it("offers edit mode only once the PIN is entered, and then opens it", async () => {
		const { wrapper, core } = await mountApp();
		await core.invoke("pin.set", { pin: "2468" }, ui);
		await core.invoke("pin.lock", {}, ui);
		await settle();
		const settings = await openSettings(wrapper, "Display");
		expect(settings.text()).toContain("Unlock settings");
		expect(settings.find(".zones").exists()).toBe(false);
		expect(settings.find('[data-settings="edit-layout"]').exists()).toBe(false);
		// The core's own gate holds too, whatever the settings show.
		expect(
			await core.invoke("layout.edit", { active: true }, ui),
		).toMatchObject({ status: "failed", code: "pin-required" });
		await buttonByText(settings as never, "Unlock settings").trigger("click");
		await settle();
		const pad = () =>
			wrapper.get('[role="dialog"][aria-label="Enter the settings PIN"]');
		for (const d of ["1", "1", "1", "1"])
			await buttonByText(pad() as never, d).trigger("click");
		await pad().get('button[aria-label="OK"]').trigger("click");
		await new Promise((r) => setTimeout(r, 300));
		await settle();
		expect(pad().text()).toContain("That PIN is not right");
		for (const d of ["2", "4", "6", "8"])
			await buttonByText(pad() as never, d).trigger("click");
		await pad().get('button[aria-label="OK"]').trigger("click");
		await new Promise((r) => setTimeout(r, 300));
		await settle();
		expect(core.state.get("layout.editing")).toBeNull();
		await settings.get('[data-settings="edit-layout"]').trigger("click");
		await settle();
		expect(core.state.get("layout.editing")).not.toBeNull();
		// Both dialogs get out of the way.
		expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
		core.stop();
	}, 10_000);

	it("confirms a new PIN with a toast, not text in the settings", async () => {
		const { wrapper, core } = await mountApp();
		const settings = await openSettings(wrapper, "Security");
		await buttonByText(settings as never, "Set a PIN").trigger("click");
		await settle();
		// The PIN pad opens over the settings dialog: the last dialog.
		const pad = () => wrapper.findAll('[role="dialog"]').at(-1)!;
		const enter = async () => {
			for (const d of ["2", "4", "6", "8"])
				await buttonByText(pad() as never, d).trigger("click");
			await pad().get('button[aria-label="OK"]').trigger("click");
			await settle();
		};
		await enter(); // new
		await enter(); // confirm
		// Saving hashes the PIN, which takes a moment.
		await vi.waitFor(() =>
			expect(
				(
					core.state.get("notifications.presented") as {
						toasts: Array<{ title: string; channel: string }>;
					}
				).toasts,
			).toEqual([
				expect.objectContaining({ title: "PIN saved", channel: "ui" }),
			]),
		);
		await settle();
		expect(wrapper.find(".pin-settings").text()).not.toContain("PIN saved");
		core.stop();
	});
});
