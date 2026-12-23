/**
 * UI localisation (design 8): vue-i18n with message files at `locales/<bcp47>/<namespace>.json`,
 * en-GB default with a fallback chain. Plural forms are chosen with Intl.PluralRules: a message
 * lists its forms, separated by "|", in the order of the locale's plural categories.
 */

import { createI18n } from "vue-i18n";

export const DEFAULT_LOCALE = "en-GB";

const files = import.meta.glob<Record<string, unknown>>(
	[
		"../locales/*/*.json",
		// Health text, shared with the admin remote and the hub log (ADR-043).
		"../../../packages/core/locales/*/problems.json",
	],
	{ eager: true, import: "default" },
);

function loadMessages(): Record<string, Record<string, unknown>> {
	const messages: Record<string, Record<string, unknown>> = {};
	for (const [path, content] of Object.entries(files)) {
		const match = /locales\/([^/]+)\/([^/]+)\.json$/.exec(path);
		if (!match) continue;
		const [, locale, namespace] = match as unknown as [string, string, string];
		// Keyboard layouts are locale data, not messages (keyboard.ts reads them).
		if (namespace === "keyboard") continue;
		(messages[locale] ??= {})[namespace] = content;
	}
	return messages;
}

const ORDER = ["zero", "one", "two", "few", "many", "other"] as const;

function pluralRule(locale: string) {
	const rules = new Intl.PluralRules(locale);
	const categories = ORDER.filter((c) =>
		rules.resolvedOptions().pluralCategories.includes(c),
	);
	return (choice: number, choicesLength: number) => {
		const index = categories.indexOf(rules.select(choice));
		return Math.min(Math.max(index, 0), choicesLength - 1);
	};
}

export const messages = loadMessages();
export const AVAILABLE_LOCALES = Object.keys(messages).sort();

export function createAppI18n(locale = DEFAULT_LOCALE) {
	return createI18n({
		legacy: false,
		locale,
		fallbackLocale: { "de-AT": ["de-DE"], default: [DEFAULT_LOCALE] },
		messages: messages as never,
		pluralRules: Object.fromEntries(
			AVAILABLE_LOCALES.map((l) => [l, pluralRule(l)]),
		),
		missingWarn: false,
		fallbackWarn: false,
	});
}
