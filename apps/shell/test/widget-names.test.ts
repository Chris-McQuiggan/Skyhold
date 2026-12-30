import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BUILTIN_WIDGET_TYPES } from "@skyhold/core";
import { describe, expect, it } from "vitest";
import { widgetTypeNames } from "../src/widget-names";

const locales = join(import.meta.dirname, "../../ui/locales");
const apps = BUILTIN_WIDGET_TYPES.filter((t) => t.launchable).map(
	(t) => t.type,
);

describe("what people may call each type of widget", () => {
	it.each(readdirSync(locales))(
		"is what its %s says, then other words for it, for every app that opens by its type",
		(locale) => {
			const shown = JSON.parse(
				readFileSync(join(locales, locale, "widgets.json"), "utf8"),
			) as Record<string, unknown> & { alsoCalled: Record<string, string[]> };
			expect(apps).toContain("agenda");
			for (const type of apps) {
				const [name, ...others] = widgetTypeNames(type, locale);
				expect(name, type).toBeTruthy();
				expect(name, type).toBe(shown[type]);
				expect(others, type).toEqual(shown.alsoCalled[type] ?? []);
			}
			// Each of them opens one app.
			expect(apps).toEqual(
				expect.arrayContaining(Object.keys(shown.alsoCalled)),
			);
			const all = apps
				.flatMap((type) => widgetTypeNames(type, locale))
				.map((name) => name.toLocaleLowerCase(locale));
			expect(all).toHaveLength(new Set(all).size);
		},
	);

	it("has words for what an app holds, not only its name", () => {
		expect(widgetTypeNames("listen", "en-GB")).toEqual(
			expect.arrayContaining(["Listen", "audiobooks", "podcasts"]),
		);
		expect(widgetTypeNames("listen", "de-DE")).toEqual(
			expect.arrayContaining(["Hören", "Hörbücher"]),
		);
	});

	it("is nothing for a language or a type that the panel does not have", () => {
		expect(widgetTypeNames("agenda", "fr-FR")).toEqual([]);
		expect(widgetTypeNames("constructor", "en-GB")).toEqual([]);
		// A group of texts, not a name.
		expect(widgetTypeNames("recipe", "en-GB")).toEqual([]);
	});
});
