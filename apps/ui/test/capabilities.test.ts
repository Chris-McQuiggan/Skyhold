import { createCore } from "@skyhold/core";
import { describe, expect, it } from "vitest";
import { instanceEntry } from "../src/capabilities";

describe("an instance's own capability entry (ADR-029)", () => {
	it("is found for a capability whose name has a dot, as the core stores it", () => {
		const core = createCore({ logSink: () => {} });
		const state = {
			version: 1,
			owner: "Sam",
			categories: ["audiobook"],
			features: { search: true },
			updatedAt: "2026-11-28T00:00:00Z",
		};
		expect(core.capabilities.update("books-sam", "spoken.library", state)).toBe(
			true,
		);
		const byInstance = core.state.get("plugins.byInstance") ?? {};
		expect(
			instanceEntry(byInstance, "books-sam", "spoken.library")?.data,
		).toEqual(state);
		expect(instanceEntry(byInstance, "books-sam", "video.library")).toBe(
			undefined,
		);
		expect(instanceEntry(byInstance, "nobody", "spoken.library")).toBe(
			undefined,
		);
	});
});
