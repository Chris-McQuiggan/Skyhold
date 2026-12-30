/**
 * What people may call each type of widget, from the panel's own locale files: they ask for an app by
 * the name that it has on the screen, or by another word for it, such as "audiobooks" (ADR-047).
 */
import deDE from "../../ui/locales/de-DE/widgets.json";
import enGB from "../../ui/locales/en-GB/widgets.json";

const TEXTS: Record<string, Record<string, unknown>> = {
	"de-DE": deDE,
	"en-GB": enGB,
};

const of = (texts: unknown, key: string): unknown =>
	texts && Object.hasOwn(texts, key)
		? (texts as Record<string, unknown>)[key]
		: undefined;

/** The names of a type in a language: the one on the screen first. None when it has no text there. */
export function widgetTypeNames(type: string, locale: string): string[] {
	const name = of(TEXTS[locale], type);
	if (typeof name !== "string") return [];
	const others = of(of(TEXTS[locale], "alsoCalled"), type);
	return [name, ...((others as string[] | undefined) ?? [])];
}
