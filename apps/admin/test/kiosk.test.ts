import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../src/i18n";
import { KIOSK_EDITABLE, type KioskView } from "@skyhold/system/protocol";
import {
	logicalSize,
	mismatches,
	scaleChoices,
	withOffsets,
} from "../src/kiosk";

const calls: Array<{ name: string; args: unknown }> = [];
let results: Record<string, unknown> = {};
let failures: Record<string, Error> = {};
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
			if (failures[name]) throw failures[name];
			return structuredClone(results[name] ?? {});
		}),
		auth: { reauth: null, username: "", signedOut: false },
	};
});
const api = await import("../src/api");
const { default: KioskPage } = await import("../src/pages/KioskPage.vue");
const { default: KioskNotice } = await import("../src/KioskNotice.vue");

/** A laptop with a render-only GPU, its own panel and a 4K TV on HDMI. */
const VIEW: KioskView = {
	path: "/etc/skyhold/kiosk.env",
	exists: true,
	editable: [...KIOSK_EDITABLE],
	readOnly: ["SKYHOLD_COMMAND"],
	values: {
		WLR_DRM_DEVICES: "/dev/dri/card1",
		SKYHOLD_OUTPUT: "HDMI-A-1",
		SKYHOLD_TRANSFORM: "normal",
		SKYHOLD_EXIT_KEY: "ctrl+shift+Escape",
	},
	cards: [
		{
			device: "/dev/dri/card0",
			driver: "nouveau",
			bootVga: false,
			connectors: [],
		},
		{
			device: "/dev/dri/card1",
			driver: "i915",
			bootVga: true,
			connectors: [
				{ name: "eDP-1", connected: true, modes: ["1920x1080"] },
				{
					name: "HDMI-A-1",
					connected: true,
					modes: ["3840x2160", "1920x1080"],
				},
				{ name: "DP-1", connected: false, modes: [] },
			],
		},
		{
			device: "/dev/dri/card2",
			driver: "amdgpu",
			bootVga: false,
			connectors: [{ name: "DP-2", connected: true, modes: ["2560x1440"] }],
		},
	],
	outputs: [
		{
			name: "HDMI-A-1",
			description: "Samsung QN55Q60",
			active: true,
			modes: ["3840x2160@30Hz", "3840x2160@29.97Hz", "1920x1080@60Hz"],
			current: { mode: "3840x2160@30Hz", scale: 1, transform: "normal" },
		},
	],
	trial: null,
	last: null,
	startWindowMs: 90_000,
	confirmWindowMs: 120_000,
	now: Date.now(),
};

beforeEach(() => {
	calls.length = 0;
	failures = {};
	results = { "kiosk.read": structuredClone(VIEW) };
	try {
		localStorage.clear();
	} catch {
		// No storage in this environment.
	}
});
const sent = (name: string) =>
	calls.filter((c) => c.name === name).at(-1)?.args;
const mountPage = async () => {
	const w = mount(KioskPage, { global: { plugins: [i18n] } });
	await flushPromises();
	return w;
};
const labels = (w: Awaited<ReturnType<typeof mountPage>>, section: string) =>
	w
		.get(`[data-kiosk-${section}]`)
		.findAll("label")
		.map((l) => l.text());

describe("the choices offered (ADR-032)", () => {
	it("offers only GPUs with outputs and connected outputs of the chosen GPU", async () => {
		const w = await mountPage();
		const gpus = labels(w, "gpu");
		expect(gpus.some((l) => l.includes("/dev/dri/card1"))).toBe(true);
		expect(gpus.some((l) => l.includes("/dev/dri/card0"))).toBe(false);
		expect(w.get("[data-kiosk-gpu]").text()).toContain(
			"no display outputs: /dev/dri/card0",
		);
		const outputs = labels(w, "output");
		expect(
			outputs.some((l) => l.includes("HDMI-A-1") && l.includes("Samsung")),
		).toBe(true);
		expect(
			outputs.some((l) => l.includes("eDP-1") && l.includes("laptop screen")),
		).toBe(true);
		expect(outputs.some((l) => l.startsWith("DP-1"))).toBe(false);
		expect(outputs.some((l) => l.includes("DP-2"))).toBe(false);
	});

	it("lists sway's modes for the output, and four rotations", async () => {
		const w = await mountPage();
		const modes = w
			.get("[data-kiosk-mode] select")
			.findAll("option")
			.map((o) => o.text());
		expect(modes).toEqual([
			"The display's preferred mode (recommended)",
			"3840 × 2160 at 30 Hz",
			"3840 × 2160 at 29.97 Hz",
			"1920 × 1080 at 60 Hz",
		]);
		expect(w.findAll('[data-kiosk-rotation] input[type="radio"]')).toHaveLength(
			4,
		);
	});

	it("says what a scale leaves for the layout, and hides scales that leave too little", async () => {
		const w = await mountPage();
		const scales = labels(w, "scale");
		expect(scales[0]).toContain("1×");
		expect(scales[0]).toContain("3840 × 2160 for the layout");
		expect(scales.some((l) => l.startsWith("3×"))).toBe(true);
		expect(scaleChoices({ w: 1920, h: 1080 }, "normal", null)).toEqual([
			"1",
			"1.25",
			"1.5",
			"1.75",
			"2",
		]);
		expect(scaleChoices({ w: 1920, h: 1080 }, "normal", "2.5")).toContain(
			"2.5",
		);
		expect(logicalSize({ w: 3840, h: 2160 }, "90", "2")).toEqual({
			w: 1080,
			h: 1920,
		});
	});
});

describe("saving and testing", () => {
	it("moves to another GPU's output with a loud warning, and sends only the changes", async () => {
		results["kiosk.apply"] = {
			startedAt: 1,
			phase: "starting",
			deadline: Date.now() + 90_000,
			changes: [],
		};
		const w = await mountPage();
		expect(w.find("[data-gpu-warning]").exists()).toBe(false);
		await w
			.get('[data-kiosk-gpu] input[value="/dev/dri/card2"]')
			.setValue(true);
		expect(w.get("[data-gpu-warning]").text()).toContain(
			"asks for your password",
		);
		expect(w.get("[data-kiosk-gpu]").text()).toContain(
			"The output is now DP-2",
		);
		const save = w.get("[data-kiosk-save-button]");
		expect(save.classes()).toContain("danger");
		await w.get("form").trigger("submit");
		await flushPromises();
		expect(sent("kiosk.apply")).toEqual({
			set: { WLR_DRM_DEVICES: "/dev/dri/card2", SKYHOLD_OUTPUT: "DP-2" },
		});
		expect(w.get("[data-kiosk-trial]").text()).toContain(
			"Testing new kiosk settings",
		);
	});

	it("warns before taking the maintenance key away, and writes None as empty", async () => {
		results["kiosk.apply"] = {
			startedAt: 1,
			phase: "starting",
			deadline: Date.now() + 90_000,
			changes: [],
		};
		const w = await mountPage();
		await w.get('[data-kiosk-exit-key] input[value=""]').setValue(true);
		expect(w.get("[data-exit-key-warning]").text()).toContain(
			"set a key here again at any time",
		);
		await w.get("form").trigger("submit");
		await flushPromises();
		expect(sent("kiosk.apply")).toEqual({ set: { SKYHOLD_EXIT_KEY: "" } });
	});

	it("sets a rotation and a touch offset as kiosk.env takes them", async () => {
		const w = await mountPage();
		await w.get('[data-kiosk-rotation] input[value="90"]').setValue(true);
		await w.get('[data-kiosk-touch] input[type="checkbox"]').setValue(true);
		const [x, y] = w.findAll('[data-kiosk-touch] input[type="number"]');
		await x!.setValue(1.5);
		await y!.setValue(-2);
		expect(w.get('[data-change="SKYHOLD_TRANSFORM"]').text()).toContain(
			"Portrait (90°)",
		);
		await w.get("form").trigger("submit");
		await flushPromises();
		expect(sent("kiosk.apply")).toEqual({
			set: {
				SKYHOLD_TRANSFORM: "90",
				SKYHOLD_TOUCH_CALIBRATION: "1 0 0.015 0 1 -0.02",
			},
		});
		expect(withOffsets("1.1 0 0 0 0.9 0", 0.01, 0)).toBe("1.1 0 0.01 0 0.9 0");
	});

	it("says when kiosk settings cannot be changed on this hub", async () => {
		failures["kiosk.read"] = new api.ApiError(501, "not-available", "no");
		const w = await mountPage();
		expect(w.text()).toContain("only be changed on the appliance");
	});
});

describe("a change being tested, and one that was undone", () => {
	const observed = {
		output: "HDMI-A-1",
		found: true,
		active: true,
		mode: "1920x1080@60Hz",
		scale: 1,
		transform: "90",
		at: Date.now(),
	};
	const changes = [
		{ key: "SKYHOLD_TRANSFORM", from: "normal", to: "90" },
		{ key: "SKYHOLD_MODE", from: null, to: "3840x2160@30Hz" },
	];

	it("shows what the hub saw, what differs, and keeps the change", async () => {
		(results["kiosk.read"] as KioskView).trial = {
			startedAt: Date.now() - 20_000,
			phase: "waiting",
			deadline: Date.now() + 100_000,
			changes,
			observed,
		};
		const w = await mountPage();
		const trial = w.get("[data-kiosk-trial]").text();
		expect(trial).toContain(
			"It shows HDMI-A-1 at 1920 × 1080 at 60 Hz, Portrait (90°)",
		);
		expect(trial).toContain(
			"It runs at 1920 × 1080 at 60 Hz, not 3840 × 2160 at 30 Hz",
		);
		expect(trial).toMatch(/\(1:[34][0-9]\)/);
		await w.get("[data-kiosk-keep]").trigger("click");
		await flushPromises();
		expect(calls.map((c) => c.name)).toContain("kiosk.confirm");
	});

	it("explains an undone change: why, what, and the kiosk's last log lines", async () => {
		(results["kiosk.read"] as KioskView).last = {
			result: "reverted",
			reason: "not-started",
			at: Date.now(),
			startedAt: Date.now() - 91_000,
			changes: [{ key: "SKYHOLD_MODE", from: null, to: "3840x2160@30Hz" }],
			journal: ["[ERROR] sway: Could not set mode"],
		};
		const w = await mountPage();
		const last = w.get("[data-kiosk-last]").text();
		expect(last).toContain("did not start within 90 seconds");
		expect(last).toContain("Mode: 3840 × 2160 at 30 Hz → Preferred mode");
		expect(last).toContain("never reported back");
		expect(last).toContain("[ERROR] sway: Could not set mode");
	});

	it("names the change on other pages until the undone one has been read", async () => {
		(results["kiosk.read"] as KioskView).last = {
			result: "reverted",
			reason: "not-confirmed",
			at: 123,
			startedAt: 1,
			changes,
		};
		const notice = mount(KioskNotice, {
			props: { hidden: false },
			global: { plugins: [i18n] },
		});
		await flushPromises();
		expect(notice.get("[data-kiosk-notice]").text()).toContain(
			"Your last kiosk change was undone",
		);
		await notice.get("button").trigger("click");
		expect(notice.find("[data-kiosk-notice]").exists()).toBe(false);
	});

	it("compares what was asked with what sway shows", () => {
		expect(
			mismatches(changes, { ...observed, mode: "3840x2160@29.97Hz" }, {}),
		).toEqual([
			{
				key: "mode",
				params: { wanted: "3840x2160@30Hz", got: "3840x2160@29.97Hz" },
			},
		]);
		expect(mismatches(changes, { ...observed, found: false }, {})).toEqual([
			{ key: "notFound", params: { name: "HDMI-A-1" } },
		]);
	});
});
