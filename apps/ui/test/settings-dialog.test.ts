import { afterEach, describe, expect, it } from "vitest";
import {
	buttonByText,
	fakeState,
	mountApp,
	openSettings,
	settle,
} from "./helpers";

afterEach(() => {
	document.body.innerHTML = "";
});

const ui = { channel: "ui", source: "ui" } as const;
const tabLabels = (dialog: { findAll(s: string): Array<{ text(): string }> }) =>
	dialog.findAll('[role="tab"]').map((t) => t.text());

describe("settings dialog", () => {
	it("is a separate dialog with tabs, opened from one row in Apps", async () => {
		const { wrapper, core } = await mountApp();
		await wrapper.get('[data-dock="apps"]').trigger("click");
		await settle();
		const apps = wrapper.get('[role="dialog"][aria-label="Apps"]');
		// Apps holds no settings controls of its own any more.
		expect(apps.find(".sounds").exists()).toBe(false);
		expect(apps.find('[role="tablist"]').exists()).toBe(false);
		const settings = await openSettings(wrapper);
		expect(tabLabels(settings).slice(0, 7)).toEqual([
			"General",
			"Display",
			"Dock",
			"Media",
			"Security",
			"System",
			"Status",
		]);
		expect(settings.get('[role="tabpanel"]').attributes("aria-label")).toBe(
			"General",
		);
		await buttonByText(settings as never, "Display").trigger("click");
		await settle();
		expect(settings.text()).toContain("High contrast");
		expect(settings.find(".sounds").exists()).toBe(false);
		// Glance elements' settings live on the elements, in edit mode (ADR-025).
		expect(settings.text()).not.toContain("Calendar");
		// Closing settings goes back to Apps.
		await buttonByText(settings as never, "Close").trigger("click");
		await settle();
		expect(
			wrapper.find('[role="dialog"][aria-label="Settings"]').exists(),
		).toBe(false);
		expect(wrapper.find('[role="dialog"][aria-label="Apps"]').exists()).toBe(
			true,
		);
		core.stop();
	});

	it("shows the admin remote only under System › Advanced, read-only (ADR-031)", async () => {
		const { wrapper, core } = await mountApp();
		core.host.setCredentials({ mode: "encrypted", provider: "systemd" });
		core.host.setAdminRemote({
			state: "on",
			urls: ["https://kitchen.local:8443"],
			fingerprint: "AA:BB",
		});
		await settle();
		const settings = await openSettings(wrapper);
		expect(settings.text()).not.toContain("kitchen.local");
		await buttonByText(settings as never, "System").trigger("click");
		await settle();
		expect(settings.text()).toContain("Stored encrypted (systemd credential)");
		expect(settings.text()).not.toContain("kitchen.local");
		await buttonByText(settings as never, "Advanced").trigger("click");
		await settle();
		const section = settings.get("[data-admin-remote]");
		expect(section.text()).toContain("https://kitchen.local:8443");
		expect(section.text()).toContain("AA:BB");
		expect(section.findAll("input")).toHaveLength(0);
		expect(section.findAll("button")).toHaveLength(0);
		core.host.setAdminRemote({ state: "off", reason: "no-password", urls: [] });
		await settle();
		expect(section.text()).toContain("Off: no initial password in secrets.env");
		core.stop();
	});

	it("shows problems on the Settings row and opens on Status, even while locked", async () => {
		const { wrapper, core } = await mountApp();
		core.health.report("plugin:demo", "plugin", "down", "Cannot reach it");
		await core.invoke("pin.set", { pin: "2468" }, ui);
		await core.invoke("pin.lock", {}, ui);
		await settle();
		await wrapper.get('[data-dock="apps"]').trigger("click");
		await settle();
		expect(wrapper.get('[data-apps="settings"]').text()).toContain(
			"1 thing needs attention",
		);
		await wrapper.get('[data-apps="settings"]').trigger("click");
		await settle();
		const settings = wrapper.get('[role="dialog"][aria-label="Settings"]');
		expect(settings.get('[role="tabpanel"]').attributes("aria-label")).toBe(
			"Status",
		);
		expect(settings.text()).toContain("Cannot reach it");
		expect(settings.text()).toContain("Try again");
		core.stop();
	});

	it("keeps admin-only health information off the panel", async () => {
		const { wrapper, core } = await mountApp();
		core.health.report(
			"plugin:books-admin",
			"plugin",
			"degraded",
			"The Audiobookshelf key acts as an administrator",
			"admin",
		);
		await settle();
		expect(core.state.get("health.items")["plugin:books-admin"]).toMatchObject({
			visibility: "admin",
		});
		await wrapper.get('[data-dock="apps"]').trigger("click");
		await settle();
		expect(wrapper.get('[data-apps="settings"]').text()).not.toContain(
			"needs attention",
		);
		await wrapper.get('[data-apps="settings"]').trigger("click");
		await settle();
		const settings = wrapper.get('[role="dialog"][aria-label="Settings"]');
		await buttonByText(settings as never, "Status").trigger("click");
		await settle();
		expect(settings.text()).not.toContain("Audiobookshelf key");
		expect(settings.text()).toContain("Everything is working");
		core.stop();
	});
});

describe("reach zones editor", () => {
	const custom = { mode: "custom", stretchBottomPx: 480, adultBottomPx: 1350 };
	async function open() {
		const { wrapper, core } = await mountApp();
		await core.invoke("settings.update", { reachZones: custom }, ui);
		const settings = await openSettings(wrapper, "Display");
		const press = async (label: string, index = 0) => {
			const buttons = settings
				.get(".zones")
				.findAll("button")
				.filter((b) => b.text() === label);
			await buttons[index]!.trigger("click");
			await settle();
		};
		const shown = () =>
			settings.findAll(".zones__value").map((v) => parseInt(v.text()));
		return { core, press, shown };
	}

	it("keeps unsaved boundaries while the rest of the hub changes", async () => {
		const { core, press, shown } = await open();
		await press("Down", 0);
		await press("Up", 1);
		expect(shown()).toEqual([490, 1340]);
		await core.invoke("timer.start", { durationMs: 60_000 }, ui);
		fakeState(core, "media.session", { active: true });
		await settle();
		expect(shown()).toEqual([490, 1340]);
		await press("Apply");
		expect(core.state.get("settings.core.reachZones")).toMatchObject({
			stretchBottomPx: 490,
			adultBottomPx: 1340,
		});
		core.stop();
	});

	it("follows zones that really change, and drops unsaved ones with the mode", async () => {
		const { core, press, shown } = await open();
		await press("Down", 0);
		await core.invoke(
			"settings.update",
			{ reachZones: { ...custom, adultBottomPx: 1300 } },
			ui,
		);
		await settle();
		expect(shown()).toEqual([480, 1300]);
		// The mounting zones equal these, so only the mode changes.
		await core.invoke(
			"settings.update",
			{ reachZones: { ...custom, stretchBottomPx: 320 } },
			ui,
		);
		await settle();
		await press("Down", 0);
		await press("From mounting height");
		await press("Custom");
		expect(shown()).toEqual([320, 1350]);
		core.stop();
	});

	it("applies the boundaries it shows when it turns on scrolling", async () => {
		const { core, press, shown } = await open();
		// 480 to 930 fits the adult bands only if they scroll.
		for (let i = 0; i < 42; i++) await press("Up", 1);
		expect(shown()).toEqual([480, 930]);
		await press("Apply");
		await press("Turn on scrolling there and apply");
		expect(core.state.get("settings.core.reachZones")).toMatchObject({
			adultBottomPx: 930,
		});
		core.stop();
	});
});

describe("Settings › Media", () => {
	it("sets how far a skip goes", async () => {
		const { wrapper, core } = await mountApp();
		const settings = await openSettings(wrapper, "Media");
		await settings
			.get('[data-settings="skip-forward"] [data-choice="45"]')
			.trigger("click");
		await settle();
		expect(core.settings.get()).toMatchObject({
			skipBackSec: 10,
			skipForwardSec: 45,
		});
		core.stop();
	});
});

describe("the dock with a book playing", () => {
	it("skips within it by the lengths set, where music changes track", async () => {
		const { mount } = await import("@vue/test-utils");
		const { BridgeClient, createCore, createPortPair } =
			await import("@skyhold/core");
		const { CLIENT } = await import("../src/bridge/useCore");
		const { createAppI18n } = await import("../src/i18n");
		const DockNowPlaying = (await import("../src/dock/DockNowPlaying.vue"))
			.default;
		const core = createCore({ logSink: () => {} });
		core.start();
		core.settings.update({ skipBackSec: 15, skipForwardSec: 60 });
		const sent: unknown[] = [];
		core.mediaControl.hubPlayer = async (c, a) => void sent.push([c, a]);
		const [server, port] = createPortPair();
		core.connect(server, "ui");
		const hub = (spoken: boolean, positionSec: number) => ({
			h: { desired: "playing" } as never,
			item: {
				id: "a/b",
				title: "Book",
				kind: "book" as const,
				spoken,
				rate: 1,
				durationSec: 100,
			},
			positionSec,
		});
		const w = mount(DockNowPlaying, {
			props: { hub: hub(true, 50) },
			global: {
				plugins: [createAppI18n()],
				provide: { [CLIENT as symbol]: new BridgeClient(port) },
			},
		});
		await settle();
		const skip = (d: string) => w.find(`[data-dock-skip="${d}"]`);
		expect(skip("back").attributes("aria-label")).toContain("15");
		await skip("back").trigger("click");
		await skip("forward").trigger("click");
		await w.setProps({ hub: hub(true, 5) });
		await skip("back").trigger("click");
		await settle();
		const to = (seconds: number) => [
			"media.seek",
			{ player: "hub", seconds, relative: expect.any(Number) },
		];
		// Kept within the book.
		expect(sent).toEqual([to(35), to(100), to(0)]);
		await w.setProps({ hub: hub(false, 50) });
		expect(skip("back").exists()).toBe(false);
		expect(w.find('[aria-label="Next"]').exists()).toBe(true);
		core.stop();
	});
});
