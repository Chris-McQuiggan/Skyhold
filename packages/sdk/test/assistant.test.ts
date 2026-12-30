import { describe, expect, it } from "vitest";
import {
	acceptCapabilityData,
	checkCapabilityData,
} from "../src/capability-data";
import { ASSISTANT_LIMITS, type AssistantPresence } from "../src/assistant";
import { CAPABILITY_QUERIES } from "../src/queries";

const speaking: AssistantPresence = {
	version: 1,
	state: "speaking",
	character: {
		name: "Bramblewick",
		colour: "#8a5a2b",
		picture: "nod",
		pictures: ["idle", "nod"],
	},
};

describe("assistant.presence", () => {
	it("says what the assistant does, and who it is once somebody answered", () => {
		expect(checkCapabilityData("assistant.presence", speaking)).toBeNull();
		expect(
			checkCapabilityData("assistant.presence", { version: 1, state: "idle" }),
		).toBeNull();
		expect(
			checkCapabilityData("assistant.presence", { ...speaking, state: "sad" }),
		).toMatch(/state/);
	});

	it("says which satellite is the panel's own, that it has none, or nothing of it", () => {
		const idle = { version: 1, state: "idle" };
		for (const said of [{ satellite: "sat-1" }, { satellite: null }, {}])
			expect(
				acceptCapabilityData("assistant.presence", { ...idle, ...said }),
			).toEqual({ ok: true, data: { ...idle, ...said }, dropped: [] });
		// Of one that cannot be used nothing is known, rather than that there is none.
		expect(
			acceptCapabilityData("assistant.presence", { ...idle, satellite: 7 }),
		).toEqual({ ok: true, data: idle, dropped: ["/satellite"] });
	});

	it("goes without whatever of the character cannot be used", () => {
		const { character } = speaking;
		expect(
			acceptCapabilityData("assistant.presence", {
				...speaking,
				character: { colour: "#8a5a2b" },
			}),
		).toEqual({
			ok: true,
			data: { version: 1, state: "speaking" },
			dropped: ["/character"],
		});
		expect(
			acceptCapabilityData("assistant.presence", {
				...speaking,
				character: { ...character, colour: "brown", picture: "a/b" },
			}),
		).toEqual({
			ok: true,
			data: {
				...speaking,
				character: { name: "Bramblewick", pictures: ["idle", "nod"] },
			},
			dropped: ["/character/colour", "/character/picture"],
		});
		expect(
			acceptCapabilityData("assistant.presence", {
				...speaking,
				character: {
					...character,
					pictures: Array.from(
						{ length: ASSISTANT_LIMITS.pictures + 1 },
						(_, i) => `p${i}`,
					),
				},
			}),
		).toMatchObject({ ok: true, dropped: ["/character/pictures"] });
	});

	it("has every picture where the hub serves it", () => {
		const { mapRefs, mapIds } = CAPABILITY_QUERIES["assistant.presence"]!;
		const served = (value: unknown, where = "state") =>
			mapRefs!(where, value, (ref) => `/m/${ref}`);
		expect(served(speaking)).toEqual({
			...speaking,
			character: {
				...speaking.character,
				picture: "/m/nod",
				pictures: ["/m/idle", "/m/nod"],
			},
		});
		const plain = { version: 1, state: "idle", character: { name: "Verity" } };
		expect(served(plain)).toEqual(plain);
		expect(served({ version: 1, state: "idle" })).toEqual({
			version: 1,
			state: "idle",
		});
		expect(served(speaking, "params")).toBe(speaking);
		expect(mapIds("state", "", speaking, (id) => `x${id}`)).toBe(speaking);
	});
});
