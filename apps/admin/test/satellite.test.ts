import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../src/i18n";

const calls: Array<{ name: string; args: unknown }> = [];
let info: Record<string, unknown> = {};
vi.mock("../src/api", () => ({
	op: vi.fn(async (name: string, args?: unknown) => {
		calls.push({ name, args });
		return name === "satellite.key" ? { key: "KEY=" } : structuredClone(info);
	}),
	auth: { reauth: null, username: "", signedOut: false },
	ApiError: class ApiError extends Error {},
}));

const { default: SatellitePage } =
	await import("../src/pages/SatellitePage.vue");

const none = {
	release: null,
	previous: null,
	name: null,
	running: false,
	connected: false,
	microphoneOn: false,
	working: null,
	problem: null,
	tested: "2.2.1",
	latest: null,
	newer: null,
	checkedAt: null,
	microphone: null,
	echoCancel: true,
	volume: 100,
	microphones: [],
};
const one = {
	...none,
	release: "2.2.1",
	name: "Kitchen",
	running: true,
	connected: true,
	microphoneOn: true,
	microphones: [{ id: "desk", name: "Desk microphone" }],
};

beforeEach(() => {
	vi.useFakeTimers();
	calls.length = 0;
	info = none;
});
afterEach(() => vi.useRealTimers());

async function open() {
	const w = mount(SatellitePage, { global: { plugins: [i18n] } });
	await flushPromises();
	return w;
}
const last = () => calls.at(-1);

describe("the voice satellite's page", () => {
	it("installs the tested release under a name, and follows it", async () => {
		const w = await open();
		const form = w.get("[data-satellite-install]");
		expect(form.text()).toContain("listens for the wake word all the time");
		await form.get("input").setValue(" Kitchen ");
		info = { ...none, working: "installing" };
		await form.trigger("submit");
		await flushPromises();
		expect(last()).toEqual({
			name: "satellite.install",
			args: { release: "2.2.1", name: "Kitchen" },
		});
		expect(w.get("[data-working]").text()).toContain("a few minutes");
		info = { ...one, connected: false };
		await vi.advanceTimersByTimeAsync(2_000);
		await flushPromises();
		expect(w.find("[data-working]").exists()).toBe(false);
		expect(w.get("[data-connect]").text()).toContain("Home Assistant");
		info = one;
		await vi.advanceTimersByTimeAsync(2_000);
		await flushPromises();
		expect(w.get("[data-satellite-status]").text()).toContain(
			"Home Assistant is connected",
		);
		// Nothing more to wait for.
		const asked = calls.length;
		await vi.advanceTimersByTimeAsync(10_000);
		expect(calls).toHaveLength(asked);
		w.unmount();
	});

	it("shows the key only when asked", async () => {
		info = one;
		const w = await open();
		expect(w.text()).not.toContain("KEY=");
		await w.get("[data-show-key]").trigger("click");
		await flushPromises();
		expect(w.get("[data-key]").text()).toBe("KEY=");
		w.unmount();
	});

	it("changes the settings one by one", async () => {
		info = one;
		const w = await open();
		await w.get("[data-microphone]").setValue("desk");
		await flushPromises();
		expect(last()?.args).toEqual({ microphone: "desk" });
		await w.get("[data-echo]").setValue(false);
		await flushPromises();
		expect(last()?.args).toEqual({ echoCancel: false });
		await w.get("[data-volume]").setValue("40");
		await w.get("[data-volume]").trigger("change");
		await flushPromises();
		expect(last()).toEqual({ name: "satellite.update", args: { volume: 40 } });
		w.unmount();
	});

	it("offers a newer release, and says that it is untested", async () => {
		info = { ...one, newer: "2.3.0", latest: "2.3.0", checkedAt: 1 };
		const w = await open();
		expect(w.get("[data-untested]").text()).toContain("tested with 2.2.1");
		await w.get("[data-update]").trigger("click");
		await flushPromises();
		expect(last()?.args).toEqual({ release: "2.3.0" });
		w.unmount();
	});

	it("says why it did not work, and removes only when that is confirmed", async () => {
		info = { ...one, problem: { key: "problems.satellite.installFailed" } };
		const w = await open();
		expect(w.get("[data-problem]").text()).toContain("could not be installed");
		await w.get("[data-remove]").trigger("click");
		expect(calls.map((c) => c.name)).not.toContain("satellite.remove");
		info = none;
		await w.get("[data-remove-confirm]").trigger("click");
		await flushPromises();
		expect(last()?.name).toBe("satellite.remove");
		expect(w.find("[data-satellite-install]").exists()).toBe(true);
		w.unmount();
	});

	it("says when the hub has no microphone", async () => {
		info = one;
		expect((await open()).find("[data-no-microphone]").exists()).toBe(false);
		info = { ...one, microphones: [] };
		expect((await open()).find("[data-no-microphone]").exists()).toBe(true);
	});
});
