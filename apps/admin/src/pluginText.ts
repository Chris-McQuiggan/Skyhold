/**
 * A plugin's own text in the admin remote's language (ADR-035). The manifest holds the en-GB
 * text; each further language is a vue-i18n JSON message file, `locales/<tag>/plugin.json`,
 * which the hub sends by language tag. The exact tag is tried, then its language alone.
 */
export type PluginMessages = Record<string, Record<string, unknown>>;

/** The plugin's messages for this locale, or none. */
export function messagesFor(
	all: PluginMessages | undefined,
	locale: string,
): Record<string, unknown> {
	for (const tag of [locale, locale.split("-")[0]!])
		if (all?.[tag]) return all[tag];
	return {};
}

/** The message at `path` (such as `help.text`), else the manifest's own text. */
export function pluginText(
	messages: Record<string, unknown>,
	path: string,
	fallback: string,
): string;
export function pluginText(
	messages: Record<string, unknown>,
	path: string,
	fallback?: string,
): string | undefined;
export function pluginText(
	messages: Record<string, unknown>,
	path: string,
	fallback?: string,
): string | undefined {
	let at: unknown = messages;
	for (const key of path.split("."))
		at =
			at && typeof at === "object"
				? (at as Record<string, unknown>)[key]
				: undefined;
	return typeof at === "string" && at ? at : fallback;
}
