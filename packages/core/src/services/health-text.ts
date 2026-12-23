/**
 * Health text (ADR-043). A health item carries messages, each a key with params. People read
 * them in their language: the panel and the admin remote look the key up through vue-i18n in the
 * `problems` namespace (`packages/core/locales/<bcp47>/problems.json`). The log reads the same
 * shipped en-GB file. A language pack never replaces a shipped file: it is kept apart and laid
 * over them for display only, so what is logged stays the same on every hub.
 *
 * A plugin's message also carries the English text it sent, and the plugin's own translations:
 * a key no locale knows, or a plugin's raised error, still shows that text.
 *
 * Setting names, paths, config values and technical detail are params shown as written.
 */
import problemsEnGB from "../../locales/en-GB/problems.json";

export interface HealthMessage {
	/** A key such as `problems.config.problem`. */
	key: string;
	params?: Record<string, HealthParam>;
	/** English, already filled in: shown and logged when no catalogue has the key (a plugin's). */
	text?: string;
	/** Templates by locale, from the plugin that sent the message (its `health.<key>`). */
	translations?: Record<string, string>;
}

/** A value as written, a message of its own, or a list joined in the reader's language. */
export type HealthParam = string | number | HealthMessage | HealthList;

export interface HealthList {
	list: HealthParam[];
	/** `and` (default) or `or`, as `Intl.ListFormat` joins them. */
	join?: "and" | "or";
}

export function message(
	key: string,
	params?: Record<string, HealthParam>,
): HealthMessage {
	return params ? { key, params } : { key };
}

export function list(items: HealthParam[], join?: "and" | "or"): HealthList {
	return join ? { list: items, join } : { list: items };
}

/**
 * Renders a key with its params already turned into text, or undefined when it does not know the
 * key: vue-i18n's `t` behind `te`, or {@link logTemplate}.
 */
export type Translate = (
	key: string,
	named: Record<string, string>,
) => string | undefined;

/** Fills `{name}` placeholders, the only kind health text uses (a test holds every file to it). */
export const fill = (template: string, named: Record<string, string>) =>
	template.replace(/\{(\w+)\}/g, (all, name: string) =>
		name in named ? named[name]! : all,
	);

/**
 * One message as text: nested messages first, then lists, joined for `locale`. A key `translate`
 * does not know falls back to the sender's translation for `locale`, then its English text.
 */
export function healthText(
	m: HealthMessage,
	translate: Translate,
	locale: string,
): string {
	const param = (p: HealthParam): string =>
		typeof p === "string" || typeof p === "number"
			? String(p)
			: "list" in p
				? new Intl.ListFormat(locale, {
						type: p.join === "or" ? "disjunction" : "conjunction",
					}).format(p.list.map(param))
				: healthText(p, translate, locale);
	const named = Object.fromEntries(
		Object.entries(m.params ?? {}).map(([k, v]) => [k, param(v)]),
	);
	const own = m.translations?.[locale];
	return (
		translate(m.key, named) ??
		(own === undefined ? undefined : fill(own, named)) ??
		m.text ??
		m.key
	);
}

/**
 * Templates from one shipped catalogue whose keys start with `root.`, filled in; undefined for a
 * key it does not have.
 */
export function catalogueTemplate(root: string, catalogue: object): Translate {
	return (key, named) => {
		const template = key
			.split(".")
			.slice(1)
			.reduce<unknown>(
				(o, k) => (o as Record<string, unknown> | undefined)?.[k],
				key.startsWith(`${root}.`) ? catalogue : undefined,
			);
		return typeof template === "string" ? fill(template, named) : undefined;
	};
}

/** The log's English template for a key: the shipped en-GB file, never a language pack. */
export const logTemplate: Translate = catalogueTemplate(
	"problems",
	problemsEnGB,
);

/** Messages as one English line, for `reason` and the log. */
export function logText(messages: HealthMessage[]): string {
	return messages.map((m) => healthText(m, logTemplate, "en-GB")).join("; ");
}

/**
 * What a health item says, a line per message in the reader's language; an item reported only
 * in English shows that.
 */
export function healthLines(
	item: { reason?: string; messages?: HealthMessage[] },
	translate: Translate,
	locale: string,
): string[] {
	if (item.messages?.length)
		return item.messages.map((m) => healthText(m, translate, locale));
	return item.reason ? [item.reason] : [];
}

/**
 * An error that says why in the reader's language (`says`) as well as in English (its message,
 * which is what is logged). Any error may carry `says`; one without it shows its English.
 */
export class ExplainedError extends Error {
	constructor(
		readonly says: HealthMessage,
		english: string,
	) {
		super(english);
	}
}

/** The message an error carries for people, if it has one. */
export function saysOf(error: unknown): HealthMessage | undefined {
	const says = (error as { says?: unknown } | null)?.says;
	return says &&
		typeof says === "object" &&
		typeof (says as HealthMessage).key === "string"
		? (says as HealthMessage)
		: undefined;
}
