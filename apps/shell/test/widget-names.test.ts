import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BUILTIN_WIDGET_TYPES } from "@skyhold/core";
import { describe, expect, it } from "vitest";
import { widgetTypeName } from "../src/widget-names";

const locales = join(import.meta.dirname, "../../ui/locales");

describe("what the panel calls each type of widget", () => {
	it.each(readdirSync(locales))(
		"is what its %s says, for every app that opens by its type",
		(locale) => {
			const shown = JSON.parse(
				readFileSync(join(locales, locale, "widgets.json"), "utf8"),
			) as Record<string, unknown>;
			const types = BUILTIN_WIDGET_TYPES.filter((t) => t.launchable).map(
				(t) => t.type,
			);
			expect(types).toContain("agenda");
			for (const type of types) {
				expect(widgetTypeName(type, locale), type).toBeTruthy();
				expect(widgetTypeName(type, locale), type).toBe(shown[type]);
			}
		},
	);

	it("is nothing for a language or a type that the panel does not have", () => {
		expect(widgetTypeName("agenda", "fr-FR")).toBeUndefined();
		expect(widgetTypeName("constructor", "en-GB")).toBeUndefined();
		// A group of texts, not a name.
		expect(widgetTypeName("recipe", "en-GB")).toBeUndefined();
	});
});
