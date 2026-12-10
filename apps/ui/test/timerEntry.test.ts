import { describe, expect, it } from "vitest";
import { formatEntry, parseEntry } from "../src/overlay/timerEntry";

describe("microwave-style timer entry", () => {
	it("fills from the right", () => {
		expect(formatEntry("")).toBe("00:00");
		expect(formatEntry("130")).toBe("01:30");
		expect(parseEntry("130").ms).toBe(90_000);
		expect(parseEntry("90").ms).toBe(90_000);
		expect(formatEntry("10000")).toBe("1:00:00");
		expect(parseEntry("10000").ms).toBe(3_600_000);
	});
});
