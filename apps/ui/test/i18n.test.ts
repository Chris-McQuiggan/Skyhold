import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AVAILABLE_LOCALES, createAppI18n as create } from "../src/i18n";

// The fully typed i18n instance is too deep for the checker here; tests need only t and te.
const createAppI18n = () =>
	create() as unknown as {
		global: {
			te(key: string, locale: string): boolean;
			t(key: string, plural: number, options: object): string;
		};
	};

const localesDir = join(import.meta.dirname, "../locales");

function keys(value: unknown, prefix = ""): string[] {
	if (Array.isArray(value)) return [prefix];
	if (value && typeof value === "object")
		return Object.entries(value).flatMap(([k, v]) =>
			keys(v, prefix ? `${prefix}.${k}` : k),
		);
	return [prefix];
}

describe("locale files", () => {
	it("ship en-GB and the test locale with identical keys", () => {
		expect(AVAILABLE_LOCALES).toEqual(["de-DE", "en-GB"]);
		for (const ns of readdirSync(join(localesDir, "en-GB"))) {
			const en = keys(
				JSON.parse(readFileSync(join(localesDir, "en-GB", ns), "utf8")),
			).sort();
			const de = keys(
				JSON.parse(readFileSync(join(localesDir, "de-DE", ns), "utf8")),
			).sort();
			expect(de, ns).toEqual(en);
		}
	});

	it("have every key the UI names literally", () => {
		const i18n = createAppI18n();
		const src = join(import.meta.dirname, "../src");
		const missing: string[] = [];
		let found = 0;
		for (const file of readdirSync(src, { recursive: true }) as string[]) {
			if (!/\.(vue|ts)$/.test(file)) continue;
			const text = readFileSync(join(src, file), "utf8");
			for (const [, key] of text.matchAll(
				/\bt\(\s*["']([a-z][\w-]*(?:\.[\w-]+)+)["']/gi,
			)) {
				found++;
				if (!i18n.global.te(key!, "en-GB")) missing.push(`${file}: ${key}`);
			}
		}
		expect(found).toBeGreaterThan(100);
		expect(missing).toEqual([]);
	});

	it("covers every widget type label", async () => {
		const { BUILTIN_WIDGET_TYPES } = await import("@skyhold/core");
		const i18n = createAppI18n();
		for (const locale of AVAILABLE_LOCALES) {
			for (const type of BUILTIN_WIDGET_TYPES)
				expect(
					i18n.global.te(type.labelKey, locale),
					`${locale} ${type.labelKey}`,
				).toBe(true);
		}
	});

	it("chooses plural forms with Intl.PluralRules", () => {
		const i18n = createAppI18n();
		expect(
			i18n.global.t("common.confirm.expires", 1, { named: { seconds: 1 } }),
		).toBe("Asks again in 1 s");
		expect(
			i18n.global.t("common.confirm.expires", 5, { named: { seconds: 5 } }),
		).toBe("Waiting for 5 s");
	});
});
