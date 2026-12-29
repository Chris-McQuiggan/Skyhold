import { describe, expect, it } from "vitest";
import deDE from "../locales/de-DE/plugin.json";
import enGB from "../locales/en-GB/plugin.json";
import { declared, ownKey, reason, type OwnReply } from "../src/text";

type Lines = Record<string, string>;
const placeholders = (line: string) =>
	[...line.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("the plugin's own words", () => {
	it.each([
		["health", enGB.health, deDE.health],
		["replies", enGB.replies, deDE.replies],
	] as Array<[string, Lines, Lines]>)(
		"has every line of its %s in both languages, with the same values",
		(_, english, german) => {
			expect(Object.keys(german)).toEqual(Object.keys(english));
			for (const [key, line] of Object.entries(english)) {
				expect(german[key], key).toBeTruthy();
				expect(placeholders(german[key]!), key).toEqual(placeholders(line));
			}
		},
	);

	it("declares the facts that a reply's lines use", () => {
		for (const reply of Object.keys(enGB.replies) as OwnReply[]) {
			const { key, facts = {}, lines } = declared(reply);
			expect(key).toBe(ownKey(reply));
			expect(Object.keys(facts).sort(), reply).toEqual(placeholders(lines.en!));
		}
	});

	it("gives the hub a reason that it can show in its own language", () => {
		expect(reason("updateSkyhold", { theirs: "0.3", ours: "0.2" })).toEqual({
			key: "updateSkyhold",
			text: "Seneschal needs version 0.3 of the connection between them, and this panel has 0.2: update Skyhold",
			params: { theirs: "0.3", ours: "0.2" },
		});
		for (const line of Object.values(enGB.health))
			expect(line.length).toBeLessThanOrEqual(200);
		for (const line of Object.values(deDE.health))
			expect(line.length).toBeLessThanOrEqual(300);
	});
});
