import { describe, expect, it } from "vitest";
import { parseVersion, versionAtLeast } from "../src/version";

describe("server versions", () => {
	it("reads the numbers a version starts with", () => {
		expect(parseVersion("2.37.1")).toEqual([2, 37, 1]);
		expect(parseVersion(" v3.31.0-beta\n")).toEqual([3, 31, 0]);
		expect(parseVersion("12.4")).toEqual([12, 4]);
		expect(parseVersion("nightly")).toBeNull();
		expect(parseVersion(undefined)).toBeNull();
	});

	it("compares part by part, a missing part counting as 0", () => {
		expect(versionAtLeast([2, 37, 1], [2, 37, 1])).toBe(true);
		expect(versionAtLeast([2, 38], [2, 37, 1])).toBe(true);
		expect(versionAtLeast([3], [2, 37, 1])).toBe(true);
		expect(versionAtLeast([2, 37, 0], [2, 37, 1])).toBe(false);
		expect(versionAtLeast([12, 4, 0], [12, 4])).toBe(true);
		expect(versionAtLeast([12, 3, 9], [12, 4])).toBe(false);
	});
});
