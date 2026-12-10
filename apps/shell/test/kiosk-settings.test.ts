import { afterEach, describe, expect, it } from "vitest";
import {
	HelperCallError,
	type HelperClient,
} from "../src/system/helper-client";
import {
	kioskSettings,
	observe,
	parseSwayOutputs,
} from "../src/system/kiosk-settings";
import { harness, type Harness } from "./admin-helpers";

const SWAY = JSON.stringify([
	{
		name: "HDMI-A-1",
		make: "Samsung Electric Company",
		model: "QN55Q60",
		active: true,
		scale: 2,
		transform: "90",
		current_mode: { width: 3840, height: 2160, refresh: 30000 },
		modes: [
			{ width: 3840, height: 2160, refresh: 30000 },
			{ width: 3840, height: 2160, refresh: 29970 },
			{ width: 1920, height: 1080, refresh: 59940 },
			{ width: 1920, height: 1080, refresh: 59940 },
		],
	},
	{
		name: "eDP-1",
		make: "Unknown",
		model: "0x1234",
		active: false,
		modes: [{ width: 1920, height: 1080, refresh: 60000 }],
	},
]);

describe("sway's outputs", () => {
	it("lists modes in the form sway's output command takes", () => {
		const [tv, panel] = parseSwayOutputs(SWAY);
		expect(tv).toEqual({
			name: "HDMI-A-1",
			description: "Samsung Electric Company QN55Q60",
			active: true,
			modes: ["3840x2160@30Hz", "3840x2160@29.97Hz", "1920x1080@59.94Hz"],
			current: { mode: "3840x2160@30Hz", scale: 2, transform: "90" },
		});
		expect(panel).toMatchObject({ description: "0x1234", current: null });
	});

	it("reports what the configured output shows, for the helper", () => {
		const outputs = parseSwayOutputs(SWAY);
		expect(observe(outputs, "HDMI-A-1")).toEqual({
			output: "HDMI-A-1",
			found: true,
			active: true,
			mode: "3840x2160@30Hz",
			scale: 2,
			transform: "90",
		});
		expect(observe(outputs, "DP-3")).toEqual({
			output: "DP-3",
			found: false,
			active: false,
			mode: null,
			scale: null,
			transform: null,
		});
	});

	it("tells the helper it started, with sway's view of the output", async () => {
		const calls: Array<[string, unknown]> = [];
		const helper: HelperClient = {
			path: "/run/test",
			call: async (op, args) => {
				calls.push([op, args]);
				return {} as never;
			},
		};
		await kioskSettings(helper, {
			env: { SKYHOLD_OUTPUT: "HDMI-A-1" },
			read: async () => SWAY,
		}).reportStarted();
		expect(calls).toEqual([
			[
				"kiosk.report",
				{
					observed: expect.objectContaining({
						output: "HDMI-A-1",
						active: true,
					}),
				},
			],
		]);
	});
});

describe("kiosk settings from the admin remote (ADR-032)", () => {
	let h: Harness;
	afterEach(() => h?.cleanup());
	const trial = {
		startedAt: 1,
		phase: "starting",
		deadline: 2,
		changes: [
			{ key: "WLR_DRM_DEVICES", from: "/dev/dri/card1", to: "/dev/dri/card0" },
		],
	};

	it("is not available without the helper", async () => {
		h = await harness();
		const s = await h.ready();
		expect(await h.op(s, "kiosk.read")).toMatchObject({
			status: 501,
			code: "not-available",
		});
	});

	it("asks for the password again for a GPU change only, and audits the change", async () => {
		h = await harness();
		const applied: unknown[] = [];
		h.services.kiosk = {
			read: async () => ({}) as never,
			apply: async (set) => {
				applied.push(set);
				return trial as never;
			},
			confirm: async () => ({}) as never,
			revert: async () => ({}) as never,
		};
		const s = await h.ready();
		h.clock.t += 5 * 60_000 + 1;
		expect(
			await h.op(s, "kiosk.apply", { set: { SKYHOLD_TRANSFORM: "90" } }),
		).toMatchObject({ ok: true });
		expect(
			await h.op(s, "kiosk.apply", {
				set: { WLR_DRM_DEVICES: "/dev/dri/card0" },
			}),
		).toMatchObject({ status: 403, code: "reauth-required" });
		expect(
			await h.op(s, "kiosk.apply", { set: { SKYHOLD_COMMAND: "/bin/sh" } }),
		).toMatchObject({ ok: false, status: 400 });
		expect(applied).toEqual([{ SKYHOLD_TRANSFORM: "90" }]);
		expect(JSON.stringify(h.host.audit.list())).toContain(
			"WLR_DRM_DEVICES /dev/dri/card1 -> /dev/dri/card0",
		);
	});

	it("passes on the helper's refusal with its reasons", async () => {
		h = await harness();
		h.services.kiosk = {
			read: async () => ({}) as never,
			apply: async () => {
				throw new HelperCallError(
					"invalid-settings",
					"Kiosk settings not valid: DP-1 has no display connected",
				);
			},
			confirm: async () => ({}) as never,
			revert: async () => ({}) as never,
		};
		const s = await h.ready();
		expect(
			await h.op(s, "kiosk.apply", { set: { SKYHOLD_OUTPUT: "DP-1" } }),
		).toMatchObject({
			ok: false,
			code: "invalid-settings",
			message: "Kiosk settings not valid: DP-1 has no display connected",
		});
	});
});
