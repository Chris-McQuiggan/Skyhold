import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_NOTIFICATION_POLICY } from "@skyhold/core";
import { describe, expect, it } from "vitest";
import { configProblems, loadHostConfig } from "../src/config";
import {
	alarmRingPolicyFrom,
	durationMs,
	keepInterruptsFrom,
	notificationTimeoutsFrom,
} from "../src/notification-timeouts";

const load = (section: unknown) => {
	const dir = mkdtempSync(join(tmpdir(), "sky-notifications-"));
	const file = join(dir, "config.json");
	writeFileSync(file, JSON.stringify({ notifications: section }));
	return loadHostConfig(file, {});
};

describe("notification timeouts (ADR-038)", () => {
	it("defaults to the core's policy", () => {
		expect(notificationTimeoutsFrom(undefined)).toEqual(
			DEFAULT_NOTIFICATION_POLICY.defaultTimeoutMs,
		);
		expect(notificationTimeoutsFrom({})).toEqual({
			info: 5_000,
			notice: 300_000,
			alarm: 600_000,
			interrupt: 600_000,
		});
	});

	it("reads each timeout in the unit it names", () => {
		expect(durationMs("30s")).toBe(30_000);
		expect(durationMs("10m")).toBe(600_000);
		expect(durationMs("2h")).toBe(7_200_000);
		expect(durationMs("10")).toBeNull();
		expect(
			notificationTimeoutsFrom({
				timeouts: { info: "8s", notice: "2m", alarm: "20m", interrupt: "1h" },
			}),
		).toEqual({
			info: 8_000,
			notice: 120_000,
			alarm: 1_200_000,
			interrupt: 3_600_000,
		});
	});

	it("saves and uses timeouts in any order, and false as never", () => {
		const section = {
			timeouts: { notice: "20m", interrupt: "3m", alarm: false },
		};
		expect(configProblems({ notifications: section })).toEqual([]);
		const { config, problem } = load(section);
		expect(problem).toBeUndefined();
		expect(notificationTimeoutsFrom(config.notifications)).toEqual({
			info: 5_000,
			notice: 1_200_000,
			alarm: null,
			interrupt: 180_000,
		});
	});

	it("takes up to 24 hours in any unit, and no more", () => {
		const ok = { timeouts: { info: "86400s", notice: "1440m", alarm: "24h" } };
		expect(load(ok).problem).toBeUndefined();
		expect(configProblems({ notifications: ok })).toEqual([]);
		const over = { timeouts: { info: "86401s", alarm: "25h" } };
		expect(load(over).problem).toMatch(
			/notifications.timeouts is longer than 24 hours for info and alarm/,
		);
		expect(configProblems({ notifications: over })).toEqual([
			"notifications.timeouts is longer than 24 hours for info and alarm",
		]);
	});

	it("ignores a file with timeouts it cannot read", () => {
		const bad = (timeouts: unknown) => load({ timeouts }).problem;
		expect(bad({ info: "0s" })).toMatch(/notifications/);
		expect(bad({ info: 30 })).toMatch(/notifications/);
		expect(bad({ notice: "5 minutes" })).toMatch(/notifications/);
		expect(bad({ notice: "5d" })).toMatch(/notifications/);
		expect(bad({ alarm: true })).toMatch(/notifications/);
		expect(bad({ doorbell: "1m" })).toMatch(/notifications/);
	});
});

describe("alarms and the notification center (ADR-044)", () => {
	it("rings until dismissed, and keeps interrupts, by default", () => {
		expect(alarmRingPolicyFrom(undefined).ringForMs).toBeNull();
		expect(alarmRingPolicyFrom({ alarms: { ringFor: "2m" } })).toEqual({
			ringForMs: 120_000,
			ringAgainAfterMs: 300_000,
		});
		expect(
			alarmRingPolicyFrom({
				alarms: { ringFor: "30s", ringAgainAfter: false },
			}),
		).toEqual({ ringForMs: 30_000, ringAgainAfterMs: null });
		expect(keepInterruptsFrom(undefined)).toBe(true);
		expect(keepInterruptsFrom({ center: { interrupts: false } })).toBe(false);
	});

	it("refuses times over 24 hours, and on load drops only that one", () => {
		const section = { alarms: { ringFor: "25h", ringAgainAfter: "10m" } };
		expect(configProblems({ notifications: section })).toEqual([
			"notifications.alarms.ringFor is longer than 24 hours",
		]);
		const { config, problem } = load(section);
		expect(problem).toMatch(/notifications.alarms.ringFor is longer/);
		expect(config.notifications?.alarms).toEqual({ ringAgainAfter: "10m" });
	});
});
