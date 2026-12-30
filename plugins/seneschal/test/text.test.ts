import { describe, expect, it } from "vitest";
import deDE from "../locales/de-DE/plugin.json";
import enGB from "../locales/en-GB/plugin.json";
import { OWN_REPLIES, reason } from "../src/text";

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

	it("gives its own replies as whole sentences, with the facts that their answers have", () => {
		for (const { key, facts, lines } of OWN_REPLIES) {
			expect(key).toMatch(/^skyhold\.[a-z_]+$/);
			expect(placeholders(lines.en), key).toEqual(Object.keys(facts));
		}
		expect(OWN_REPLIES.find(({ key }) => key === "skyhold.choose")).toEqual({
			key: "skyhold.choose",
			facts: { app: "text" },
			lines: {
				en: "{app} is open. Please choose on the screen.",
				de: "{app} ist geöffnet. Bitte auf dem Bildschirm auswählen.",
			},
		});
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
