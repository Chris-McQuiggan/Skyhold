import { describe, expect, it } from "vitest";
import { checkCapabilityData } from "../src/capability-data";

describe("transit.status", () => {
	const line = {
		id: "sensor.victoria",
		name: "Victoria",
		status: "good",
		updatedAt: "2026-11-23T07:00:00Z",
	};

	it("accepts lines with a known status", () => {
		expect(checkCapabilityData("transit.status", { lines: [line] })).toBeNull();
		expect(checkCapabilityData("transit.status", { lines: [] })).toBeNull();
	});

	it("rejects unknown statuses, missing fields and too many lines", () => {
		expect(
			checkCapabilityData("transit.status", {
				lines: [{ ...line, status: "Good Service" }],
			}),
		).not.toBeNull();
		expect(
			checkCapabilityData("transit.status", { lines: [{ name: "x" }] }),
		).not.toBeNull();
		expect(
			checkCapabilityData("transit.status", {
				lines: Array.from({ length: 101 }, () => line),
			}),
		).not.toBeNull();
	});
});
