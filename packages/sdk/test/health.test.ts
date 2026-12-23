import { describe, expect, it } from "vitest";
import {
	HEALTH_KEY,
	MAX_HEALTH_REASONS,
	healthReason,
	hubReasons,
	toHealthReasons,
} from "../src/health";
import { PluginError } from "../src/runtime";

describe("health reasons (ADR-043)", () => {
	it("take text alone, a raised error, a reason or several", () => {
		expect(toHealthReasons("Just English")).toEqual({
			text: "Just English",
			reasons: [],
		});
		expect(toHealthReasons(new Error("socket closed"))).toEqual({
			text: "socket closed",
			reasons: [],
		});
		const own = hubReasons.unavailable("Mealie");
		expect(
			toHealthReasons(new PluginError("unavailable", "fetch failed", own)),
		).toEqual({ text: "Mealie unavailable", reasons: [own] });
		const many = Array.from({ length: 6 }, (_, i) =>
			healthReason(`r${i}`, `Reason ${i}`),
		);
		const r = toHealthReasons(many);
		expect(r.reasons).toHaveLength(MAX_HEALTH_REASONS);
		expect(r.text).toBe("Reason 0; Reason 1; Reason 2; Reason 3");
	});

	it("name the hub's shared reasons with keys a host accepts", () => {
		for (const r of [
			hubReasons.unavailable("S"),
			hubReasons.reconnecting("S"),
			hubReasons.rejected("S", "accessToken"),
			hubReasons.missing("apiToken"),
			hubReasons.unsupportedVersion("S", "1.0", "2.0"),
			hubReasons.settings("url must be a URL"),
		])
			expect(r.key).toMatch(HEALTH_KEY);
		expect(hubReasons.rejected("Immich", "apiKey").text).toBe(
			"Immich rejected the API key",
		);
	});
});
