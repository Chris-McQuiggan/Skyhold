import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_IDLE_POLICY } from "@skyhold/core";
import { describe, expect, it } from "vitest";
import { loadHostConfig } from "../src/config";
import { idlePolicyFrom } from "../src/display-power";

const load = (section: unknown) => {
	const dir = mkdtempSync(join(tmpdir(), "sky-display-power-"));
	const file = join(dir, "config.json");
	writeFileSync(file, JSON.stringify({ displayPower: section }));
	return loadHostConfig(file, {});
};

describe("displayPower (design 4.7)", () => {
	it("defaults to the core's policy", () => {
		expect(idlePolicyFrom(undefined)).toEqual(DEFAULT_IDLE_POLICY);
		expect(idlePolicyFrom({})).toEqual(DEFAULT_IDLE_POLICY);
	});

	it("maps minutes, false and the activity sources", () => {
		expect(
			idlePolicyFrom({
				offAfterMinutes: 8,
				activity: ["presence"],
				dimAfterMinutes: false,
				dimBrightness: 10,
			}),
		).toMatchObject({
			sleepAfterMs: 8 * 60_000,
			presenceSleepAfterMs: 8 * 60_000,
			activity: ["presence"],
			dimAfterMs: null,
			dimBrightnessPct: 10,
		});
		expect(idlePolicyFrom({ offAfterMinutes: false })).toMatchObject({
			sleepAfterMs: null,
			presenceSleepAfterMs: null,
			dimAfterMs: "auto",
		});
	});

	it("accepts a valid section and rejects bad values", () => {
		expect(
			load({ offAfterMinutes: 5, activity: ["touch"], dimAfterMinutes: 4 })
				.problem,
		).toBeUndefined();
		expect(load({ offAfterMinutes: false }).problem).toBeUndefined();
		for (const bad of [
			{ offAfterMinutes: 0 },
			{ offAfterMinutes: true },
			{ activity: [] },
			{ activity: ["motion"] },
			{ dimBrightness: 100 },
			{ sleep: 5 },
		])
			expect(load(bad).problem, JSON.stringify(bad)).toBeDefined();
	});
});
