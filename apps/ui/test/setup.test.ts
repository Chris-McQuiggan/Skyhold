import { afterEach, describe, expect, it } from "vitest";
import { buttonByText, mountApp, openSettings, settle } from "./helpers";

afterEach(() => {
	document.body.innerHTML = "";
});
const ui = { channel: "ui", source: "ui" } as const;
type App = Awaited<ReturnType<typeof mountApp>>;
const settings = (core: App["core"]) => core.state.get("settings.core");
const step = (w: App["wrapper"]) => {
	const found = w.find("[data-setup-step]");
	return found.exists() ? found.attributes("data-setup-step") : undefined;
};
async function press(w: App["wrapper"], selector: string) {
	await w.get(selector).trigger("click");
	await settle();
}
const next = (w: App["wrapper"]) => press(w, "[data-setup-next]");

describe("setup wizard (design 7.4)", () => {
	it("opens on a new hub, saves each step as it goes, and finishes", async () => {
		const { wrapper, core } = await mountApp({ offerSetup: true });
		expect(step(wrapper)).toBe("welcome");
		await press(wrapper, "[data-time-zone-change]");
		await buttonByText(wrapper, "Australia").trigger("click");
		await settle();
		await press(wrapper, '[data-zone="Australia/Sydney"]');
		expect(settings(core).timeZone).toBe("Australia/Sydney");
		await next(wrapper);
		expect(step(wrapper)).toBe("mounting");
		await buttonByText(wrapper, "−1").trigger("click");
		await settle();
		const height = () => wrapper.get('[data-mounting="topEdgeCm"]').text();
		expect(height()).toMatch(/^190 cm$/);
		await press(wrapper, "[data-mounting-save]");
		expect(settings(core).mounting?.topEdgeCm).toBe(190);
		await next(wrapper);
		expect(step(wrapper)).toBe("sound");
		expect(wrapper.find('[data-settings="audio-output"]').exists()).toBe(true);
		// Master and Alarms only (ADR-036).
		expect(wrapper.find('[data-volume="alarms"]').exists()).toBe(true);
		expect(wrapper.find('[data-volume="media"]').exists()).toBe(false);
		expect(wrapper.find('[data-volume="notifications"]').exists()).toBe(false);
		await next(wrapper);
		await next(wrapper);
		expect(step(wrapper)).toBe("pin");
		await next(wrapper);
		expect(step(wrapper)).toBe("services");
		expect(settings(core).setupDone).toBe(false);
		await press(wrapper, "[data-setup-finish]");
		expect(settings(core).setupDone).toBe(true);
		expect(step(wrapper)).toBeUndefined();
		core.stop();
	});

	it("can be put off, stays offered, and shows no admin address", async () => {
		const { wrapper, core } = await mountApp({ offerSetup: true });
		core.host.setAdminRemote({
			state: "on",
			urls: ["https://kitchen.local:8443"],
			fingerprint: "AA:BB",
		});
		for (let i = 0; i < 5; i++) await next(wrapper);
		expect(step(wrapper)).toBe("services");
		expect(wrapper.text()).not.toContain("kitchen.local");
		expect(wrapper.text()).not.toContain("AA:BB");
		await press(wrapper, "[data-setup-later]");
		expect(step(wrapper)).toBeUndefined();
		expect(settings(core).setupDone).toBe(false);
		core.stop();
	});

	it("goes on to arranging the layout when asked", async () => {
		const { wrapper, core } = await mountApp({ offerSetup: true });
		for (let i = 0; i < 3; i++) await next(wrapper);
		await press(wrapper, "[data-setup-arrange]");
		await next(wrapper);
		await next(wrapper);
		await press(wrapper, "[data-setup-finish]");
		expect(core.state.get("layout.editing")).not.toBeNull();
		core.stop();
	});

	it("saves a height changed without its own button, and asks before going on", async () => {
		const { wrapper, core } = await mountApp({ offerSetup: true });
		// A third band in the adult zone: more than the zone's minimum holds.
		await core.invoke("layout.edit", { active: true }, ui);
		await core.invoke(
			"layout.insert",
			{ type: "commute", newBand: { zone: "adult" } },
			ui,
		);
		await core.invoke("layout.edit", { active: false }, ui);
		await settle();
		await next(wrapper);
		await buttonByText(wrapper, "−1").trigger("click");
		await next(wrapper);
		expect(settings(core).mounting?.topEdgeCm).toBe(190);
		expect(step(wrapper)).toBe("sound");
		await buttonByText(wrapper, "Back").trigger("click");
		await settle();
		for (let i = 0; i < 6; i++)
			await buttonByText(wrapper, "−1").trigger("click");
		// So low that the layouts have no room: setup waits for an answer.
		await next(wrapper);
		expect(step(wrapper)).toBe("mounting");
		expect(settings(core).mounting?.topEdgeCm).toBe(190);
		await next(wrapper);
		expect(step(wrapper)).toBe("mounting");
		await buttonByText(wrapper, "Keep the reach zones").trigger("click");
		await settle();
		expect(settings(core).mounting?.topEdgeCm).toBe(130);
		await next(wrapper);
		expect(step(wrapper)).toBe("sound");
		core.stop();
	});

	it("gives way to safe mode", async () => {
		const { wrapper, core } = await mountApp();
		core.system.setSafeMode(() => {});
		core.settings.markNew();
		await settle();
		expect(step(wrapper)).toBeUndefined();
		expect(wrapper.find("[data-safe-mode]").exists()).toBe(true);
		core.stop();
	});

	it("is not shown on a hub in use, and runs again from Settings › System", async () => {
		const { wrapper, core } = await mountApp();
		expect(step(wrapper)).toBeUndefined();
		await openSettings(wrapper, "System");
		await press(wrapper, '[data-settings="setup"]');
		expect(step(wrapper)).toBe("welcome");
		core.stop();
	});

	it("needs the settings PIN again if settings locked meanwhile, and says when it was not given", async () => {
		const { wrapper, core } = await mountApp({ offerSetup: true });
		for (let i = 0; i < 5; i++) await next(wrapper);
		await core.invoke("pin.set", { pin: "1234" }, ui);
		await core.invoke("pin.lock", {}, ui);
		await settle();
		await press(wrapper, "[data-setup-finish]");
		expect(settings(core).setupDone).toBe(false);
		expect(step(wrapper)).toBe("services");
		expect(wrapper.find(".pin__keys").exists()).toBe(true);
		core.stop();
	});

	it("asks what to do with zones set by hand when the height changes (ADR-024)", async () => {
		const { wrapper, core } = await mountApp();
		const hand = {
			mode: "custom",
			stretchBottomPx: 400,
			adultBottomPx: 1300,
		} as const;
		await core.invoke("settings.update", { reachZones: hand }, ui);
		expect(settings(core).reachZones).toEqual(hand);
		const dialog = await openSettings(wrapper, "Display");
		const click = async (text: string) => {
			await buttonByText(dialog as never, text).trigger("click");
			await settle();
		};
		await click("−1");
		await press(wrapper, "[data-mounting-save]");
		expect(settings(core).mounting).toBeNull();
		await click("Keep the reach zones");
		expect(settings(core).reachZones).toEqual({
			...hand,
			canvasHeightPx: 1920,
		});
		expect(settings(core).mounting?.topEdgeCm).toBe(190);
		await click("+1");
		await press(wrapper, "[data-mounting-save]");
		await click("Work them out again");
		expect(settings(core).reachZones).toEqual({ mode: "mounting" });
		expect(settings(core).mounting?.topEdgeCm).toBe(191);
		core.stop();
	});
});
