/**
 * What the panel calls each type of widget, from the panel's own locale files: people ask for an
 * app by the name that it has on the screen (ADR-047).
 */
import deDE from "../../ui/locales/de-DE/widgets.json";
import enGB from "../../ui/locales/en-GB/widgets.json";

const NAMES: Record<string, Record<string, unknown>> = {
	"de-DE": deDE,
	"en-GB": enGB,
};

export function widgetTypeName(
	type: string,
	locale: string,
): string | undefined {
	const names = NAMES[locale];
	const name = names && Object.hasOwn(names, type) ? names[type] : undefined;
	return typeof name === "string" ? name : undefined;
}
