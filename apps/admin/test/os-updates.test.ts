import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../src/i18n";

const calls: Array<{ name: string; args: unknown }> = [];
let results: Record<string, unknown> = {};
vi.mock("../src/api", () => ({
	op: vi.fn(async (name: string, args?: unknown) => {
		calls.push({ name, args });
		return structuredClone(results[name] ?? {});
	}),
	auth: { reauth: null, username: "", signedOut: false },
	logout: vi.fn(async () => {}),
	reauth: vi.fn(async () => null),
	events: vi.fn(() => () => {}),
	download: vi.fn(async () => {}),
	ApiError: class ApiError extends Error {},
}));

const { default: OsUpdates } = await import("../src/pages/OsUpdates.vue");

const status = (more: Record<string, unknown> = {}) => ({
	supported: true,
	automatic: true,
	lastSuccessAt: Date.UTC(2026, 11, 8, 6),
	lastRun: { at: Date.UTC(2026, 11, 8, 6), ok: true },
	listsUpdatedAt: Date.UTC(2026, 11, 8, 5),
	pending: { total: 2, security: 1, packages: ["libssl3t64", "base-files"] },
	reboot: { required: true, reasons: ["kernel", "libc6"] },
	bootedAt: Date.UTC(2026, 11, 1),
	canReboot: true,
	...more,
});

beforeEach(() => {
	calls.length = 0;
	results = { "osUpdates.read": status() };
});

async function open() {
	const w = mount(OsUpdates, { global: { plugins: [i18n] } });
	await flushPromises();
	return w;
}

describe("operating system updates on the Updates page", () => {
	it("says a reboot is needed and why, and reboots", async () => {
		const w = await open();
		const banner = w.get("[data-reboot-required]");
		expect(banner.text()).toContain("the kernel, libc6");
		await w.get("[data-reboot]").trigger("click");
		await flushPromises();
		expect(calls.map((c) => c.name)).toContain("system.reboot");
		expect(w.text()).toContain("Rebooting");
		expect(w.find('[data-automatic="on"]').exists()).toBe(true);
		expect(w.get("[data-pending] summary").text()).toBe(
			"2 updates waiting, 1 of them security updates",
		);
		expect(w.get("[data-pending]").text()).toContain("libssl3t64, base-files");
		w.unmount();
	});

	it("says how to reboot on the host without the helper", async () => {
		results["osUpdates.read"] = status({ canReboot: false });
		const w = await open();
		expect(w.find("[data-reboot]").exists()).toBe(false);
		expect(w.get("[data-reboot-required]").text()).toContain("sudo reboot");
		w.unmount();
	});

	it("shows nothing waiting, no reboot, and automatic updates off or failing", async () => {
		results["osUpdates.read"] = status({
			automatic: false,
			lastRun: { at: Date.UTC(2026, 11, 8, 6), ok: false },
			pending: { total: 0, security: 0, packages: [] },
			reboot: { required: false, reasons: [] },
		});
		const w = await open();
		expect(w.find("[data-reboot-required]").exists()).toBe(false);
		expect(w.find("[data-no-reboot]").exists()).toBe(true);
		expect(w.get('[data-automatic="off"]').text()).toContain(
			"install unattended-upgrades",
		);
		expect(w.get("[data-last-failed]").text()).toContain("apt-daily-upgrade");
		expect(w.find('[data-pending="0"]').exists()).toBe(true);
		await w.get("[data-os-refresh]").trigger("click");
		await flushPromises();
		expect(calls.filter((c) => c.name === "osUpdates.read")).toHaveLength(2);
		w.unmount();
	});

	it("says so on a host without apt", async () => {
		results["osUpdates.read"] = status({
			supported: false,
			automatic: null,
			pending: null,
			reboot: { required: false, reasons: [] },
		});
		const w = await open();
		expect(w.text()).toContain("no apt");
		expect(w.find("[data-pending]").exists()).toBe(false);
		w.unmount();
	});
});
