/**
 * Special themes over the light or dark theme (design 8 theming): which look shows on a day.
 * The admin sets one on now or for a range of days, and any number every year around an
 * occasion: Christmas Day, Easter Sunday (worked out for each year) or a fixed day. Dates are
 * Temporal plain dates in the hub's time zone (ADR-007).
 */
import type { JsonSchema } from "../schema";

/**
 * The looks, seasonal ones first, then ones for any time of year. Each is a block of colours in
 * tokens.css.
 */
export const SPECIAL_THEMES = [
	"christmas",
	"winter",
	"easter",
	"spring",
	"summer",
	"autumn",
	"space",
	"fantasy",
	"medieval",
	"steampunk",
	"cyberpunk",
] as const;
export type SpecialThemeId = (typeof SPECIAL_THEMES)[number];

/**
 * A special theme and the days it shows, in the hub's time zone. Both days are included; a
 * missing `from` starts it now and a missing `to` keeps it on until it is turned off.
 */
export interface SpecialTheme {
	theme: SpecialThemeId;
	/** ISO date, `YYYY-MM-DD`. */
	from?: string;
	/** ISO date, `YYYY-MM-DD`. */
	to?: string;
	/** False for the colours alone, without the look's decorations. Absent means shown. */
	decorations?: boolean;
	/**
	 * True to show over any yearly theme on the same days. Otherwise a yearly theme that is on
	 * shows instead, and this one fills the days between.
	 */
	override?: boolean;
}

/** Occasions worked out for each year. Any other day is written `MM-DD`. */
export const SPECIAL_THEME_OCCASIONS = ["christmas", "easter"] as const;

/** A special theme every year, from `before` days before an occasion to `after` days after it. */
export interface YearlySpecialTheme {
	theme: SpecialThemeId;
	/** `christmas` (25 December), `easter` (Western Easter Sunday) or a day, `MM-DD`. */
	on: string;
	before: number;
	after: number;
	/** False for the colours alone, without the look's decorations. Absent means shown. */
	decorations?: boolean;
}

/** Days either side of an occasion: half a year, so a year's window never meets the next. */
export const YEARLY_DAYS_MAX = 182;
/** How many yearly themes the admin may set. */
export const YEARLY_THEMES_MAX = 24;

export const ISO_DATE = "^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$";
const MONTH_DAY = "(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])";
const OCCASION = `^(${SPECIAL_THEME_OCCASIONS.join("|")}|${MONTH_DAY})$`;

export const SPECIAL_THEME_SCHEMA: JsonSchema = {
	oneOf: [
		{ type: "null" },
		{
			type: "object",
			additionalProperties: false,
			required: ["theme"],
			properties: {
				theme: { type: "string", enum: [...SPECIAL_THEMES] },
				from: { type: "string", pattern: ISO_DATE },
				to: { type: "string", pattern: ISO_DATE },
				decorations: { type: "boolean" },
				override: { type: "boolean" },
			},
		},
	],
};

export const YEARLY_SPECIAL_THEMES_SCHEMA: JsonSchema = {
	type: "array",
	maxItems: YEARLY_THEMES_MAX,
	items: {
		type: "object",
		additionalProperties: false,
		required: ["theme", "on", "before", "after"],
		properties: {
			theme: { type: "string", enum: [...SPECIAL_THEMES] },
			on: { type: "string", pattern: OCCASION },
			before: { type: "integer", minimum: 0, maximum: YEARLY_DAYS_MAX },
			after: { type: "integer", minimum: 0, maximum: YEARLY_DAYS_MAX },
			decorations: { type: "boolean" },
		},
	},
};

/**
 * Western (Gregorian) Easter Sunday, by the anonymous Gregorian algorithm (Meeus, Astronomical
 * Algorithms, chapter 8).
 */
export function easterSunday(year: number): Temporal.PlainDate {
	const a = year % 19;
	const b = Math.floor(year / 100);
	const c = year % 100;
	const d = Math.floor(b / 4);
	const e = b % 4;
	const f = Math.floor((b + 8) / 25);
	const g = Math.floor((b - f + 1) / 3);
	const h = (19 * a + b - d - g + 15) % 30;
	const i = Math.floor(c / 4);
	const k = c % 4;
	const l = (32 + 2 * e + 2 * i - h - k) % 7;
	const m = Math.floor((a + 11 * h + 22 * l) / 451);
	const month = Math.floor((h + l - 7 * m + 114) / 31);
	const day = ((h + l - 7 * m + 114) % 31) + 1;
	return Temporal.PlainDate.from({ year, month, day });
}

/** The occasion's day in a year. A day the year lacks (29 February) falls back to the last. */
export function occasionDate(on: string, year: number): Temporal.PlainDate {
	if (on === "easter") return easterSunday(year);
	const [month, day] =
		on === "christmas" ? [12, 25] : on.split("-").map(Number);
	return Temporal.PlainDate.from(
		{ year, month: month!, day: day! },
		{ overflow: "constrain" },
	);
}

/**
 * The yearly theme's days that include `today` (an ISO date), or else the next ones: ISO dates,
 * both included.
 */
export function yearlyWindow(
	rule: YearlySpecialTheme,
	today: string,
): { from: string; to: string } {
	const day = Temporal.PlainDate.from(today);
	// The window around last year's occasion may still be on; next year's may be the next.
	for (let year = day.year - 1; ; year++) {
		const at = occasionDate(rule.on, year);
		const to = at.add({ days: rule.after });
		if (Temporal.PlainDate.compare(to, day) >= 0)
			return {
				from: at.subtract({ days: rule.before }).toString(),
				to: to.toString(),
			};
	}
}

export interface ShowingSpecialTheme {
	theme: SpecialThemeId;
	decorations: boolean;
	/** Which set it: the yearly theme's place in the list, or null for the one-off. */
	yearlyIndex: number | null;
}

/**
 * The special theme showing on `today` (an ISO date in the hub's time zone), or null. The one-off
 * shows over the yearly themes only when it overrides them; otherwise a yearly theme that is on
 * shows, and the one-off fills the days between. Of the yearly themes on that day, the one with
 * the fewest days shows (Christmas within winter), then the first listed.
 */
export function activeSpecialTheme(
	settings: {
		specialTheme: SpecialTheme | null | undefined;
		specialThemeYearly?: readonly YearlySpecialTheme[] | undefined;
	},
	today: string,
): ShowingSpecialTheme | null {
	const once = settings.specialTheme;
	const oneOff: ShowingSpecialTheme | null =
		once && !(once.from && today < once.from) && !(once.to && today > once.to)
			? {
					theme: once.theme,
					decorations: once.decorations !== false,
					yearlyIndex: null,
				}
			: null;
	if (oneOff && once?.override) return oneOff;
	let best: { rule: YearlySpecialTheme; days: number; index: number } | null =
		null;
	for (const [index, rule] of (settings.specialThemeYearly ?? []).entries()) {
		if (yearlyWindow(rule, today).from > today) continue;
		const days = rule.before + rule.after;
		if (!best || days < best.days) best = { rule, days, index };
	}
	if (best)
		return {
			theme: best.rule.theme,
			decorations: best.rule.decorations !== false,
			yearlyIndex: best.index,
		};
	return oneOff;
}

const isTheme = (v: unknown): v is SpecialThemeId =>
	SPECIAL_THEMES.includes(v as SpecialThemeId);

/** A saved special theme, kept only if its look is known, and only its well-formed dates. */
export function specialThemeOf(value: unknown): SpecialTheme | null {
	if (!value || typeof value !== "object") return null;
	const v = value as Record<string, unknown>;
	if (!isTheme(v.theme)) return null;
	const date = (d: unknown) =>
		typeof d === "string" && new RegExp(ISO_DATE).test(d) ? d : undefined;
	const from = date(v.from);
	const to = date(v.to);
	return {
		theme: v.theme,
		...(from ? { from } : {}),
		...(to ? { to } : {}),
		...(typeof v.decorations === "boolean"
			? { decorations: v.decorations }
			: {}),
		...(typeof v.override === "boolean" ? { override: v.override } : {}),
	};
}

/** Saved yearly themes, keeping only well-formed ones with a known look. */
export function yearlySpecialThemesOf(value: unknown): YearlySpecialTheme[] {
	if (!Array.isArray(value)) return [];
	const days = (n: unknown) =>
		Number.isInteger(n) &&
		(n as number) >= 0 &&
		(n as number) <= YEARLY_DAYS_MAX;
	return value
		.filter(
			(v): v is Record<string, unknown> =>
				!!v &&
				typeof v === "object" &&
				isTheme(v.theme) &&
				typeof v.on === "string" &&
				new RegExp(OCCASION).test(v.on) &&
				days(v.before) &&
				days(v.after),
		)
		.slice(0, YEARLY_THEMES_MAX)
		.map((v) => ({
			theme: v.theme as SpecialThemeId,
			on: v.on as string,
			before: v.before as number,
			after: v.after as number,
			...(typeof v.decorations === "boolean"
				? { decorations: v.decorations }
				: {}),
		}));
}
