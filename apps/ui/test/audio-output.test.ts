import { nullPlatform, type PlatformAdapter } from "@skyhold/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buttonByText, mountApp, openSettings, settle } from "./helpers";

afterEach(() => {
	document.body.innerHTML = "";
});

describe("sound output settings", () => {
	it("shows and changes the master output volume", async () => {
		let level = 45;
		const platform: PlatformAdapter = {
			...nullPlatform,
			audio: {
				listSinks: async () => [
					{ id: "display", name: "Display speakers", isDefault: true },
				],
				setDefault: async () => {},
				clearDefault: async () => {},
				getVolume: async () => level,
				setVolume: async (value) => {
					level = value;
				},
			},
		};
		const { wrapper, core } = await mountApp({ platform });
		const settings = await openSettings(wrapper, "General");
		const slider = settings.get(
			'[data-settings="audio-output"] input[type="range"]',
		);
		expect((slider.element as HTMLInputElement).value).toBe("45");
		// The output is the admin's choice: shown, not offered.
		const section = settings.get('[data-settings="audio-output"]');
		expect(section.text()).toContain("Playing on Display speakers");
		expect(section.findAll("button")).toHaveLength(0);

		await slider.setValue("84");
		await settle();
		expect(level).toBe(84);
		expect(core.state.get("settings.audio").volume).toBe(84);
		core.stop();
	});

	it("has the assistant's voice and microphone where the hub is a satellite (ADR-048)", async () => {
		const { wrapper, core } = await mountApp();
		const settings = await openSettings(wrapper, "General");
		expect(settings.find('[data-volume="assistant"]').exists()).toBe(false);
		core.satellite.attach({
			listen() {},
			stop() {},
			hush() {},
			mute() {},
			apply() {},
		});
		await settle();
		expect(settings.find('[data-volume="assistant"]').exists()).toBe(true);
		await settings.get("[data-satellite-microphone] button").trigger("click");
		await settle();
		expect(core.satellite.getSettings().muted).toBe(true);
	});

	it("lists Master, Media, Alarms and Notifications together, each set on its own (ADR-036)", async () => {
		const { wrapper, core } = await mountApp();
		const settings = await openSettings(wrapper, "General");
		const section = settings.get('[data-settings="audio-output"]');
		const slider = (v: string) =>
			section.get(`[data-volume="${v}"] input[type="range"]`);
		for (const v of ["media", "alarms", "notifications"])
			expect((slider(v).element as HTMLInputElement).value).toBe("100");
		await slider("notifications").setValue("0");
		await settle();
		await slider("alarms").setValue("40");
		await settle();
		expect(core.state.get("settings.audio").volumes).toEqual({
			media: 100,
			alarms: 40,
			notifications: 0,
			assistant: 100,
		});
		core.stop();
	}, 10_000);
});

describe("sound levels while the settings PIN locks settings", () => {
	const ui = { channel: "ui", source: "ui" } as const;
	const PROMPT = '[role="dialog"][aria-label="Enter the settings PIN"]';

	it("shows every level, and asks for the PIN only to change Master, Alarms or Notifications", async () => {
		const { wrapper, core } = await mountApp();
		await core.invoke("pin.set", { pin: "2468" }, ui);
		await core.invoke("pin.lock", {}, ui);
		await settle();
		const settings = await openSettings(wrapper, "General");
		expect(settings.text()).toContain("Unlock settings");
		// The rest of General stays behind the PIN.
		expect(settings.text()).not.toContain("Time zone");
		const section = settings.get('[data-settings="audio-output"]');
		const slider = (v: string) =>
			section.get(`[data-volume="${v}"] input[type="range"]`);
		for (const v of ["media", "alarms", "notifications"])
			expect((slider(v).element as HTMLInputElement).value).toBe("100");
		const volumes = () => core.state.get("settings.audio").volumes;

		await slider("media").setValue("60");
		await settle();
		expect(volumes().media).toBe(60);
		expect(wrapper.find(PROMPT).exists()).toBe(false);

		await slider("notifications").setValue("0");
		await settle();
		expect(volumes().notifications).toBe(100);
		expect(wrapper.find(PROMPT).exists()).toBe(true);

		// The level asked for stays shown while the PIN is asked for, past the slider's own hold.
		await new Promise((r) => setTimeout(r, 2_200));
		await settle();
		expect((slider("notifications").element as HTMLInputElement).value).toBe(
			"0",
		);
		const pad = () => wrapper.get(PROMPT);
		for (const d of ["2", "4", "6", "8"])
			await buttonByText(pad() as never, d).trigger("click");
		await pad().get('button[aria-label="OK"]').trigger("click");
		await vi.waitFor(() => expect(volumes().notifications).toBe(0));
		await settle();
		expect((slider("notifications").element as HTMLInputElement).value).toBe(
			"0",
		);
		await core.invoke("pin.lock", {}, ui);
		await settle();

		// Other tabs still show only Unlock settings.
		const display = settings
			.findAll('[role="tab"]')
			.find((b) => b.text().startsWith("Display"))!;
		await display.trigger("click");
		await settle();
		expect(settings.text()).not.toContain("High contrast");
		expect(settings.find('[data-settings="audio-output"]').exists()).toBe(
			false,
		);
		core.stop();
	}, 10_000);
});
