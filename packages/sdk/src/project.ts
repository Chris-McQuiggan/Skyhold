/**
 * Validation and projection of untrusted provider data onto its contract (ADR-041). The spec is
 * the only validator: the core projects every capability state and query result through its
 * spec. Fields the spec does not name are dropped; every value is checked against its spec (type,
 * format, number range, list bound, and any cross-field rule given with `refine`); every string is
 * normalised according to its declared format. A required value that fails refuses the whole
 * value; an optional one (`opt`) is dropped and its path reported. A spec is typed against the
 * data's interface (`Spec<T>`), so a field added to the interface without a spec, or a spec for a
 * field that does not exist, fails to compile.
 *
 * Formats (ADR-041 section 4). Values that may go back to the provider, or that the core and
 * consumers parse, are checked and never altered: a value that fails is refused.
 *
 * - `id`: an opaque id. At most its bound, with no control character.
 * - `cursor`: an opaque paging token, checked as an id.
 * - `ref`: a media ref (`MediaRef`, ADR-019).
 * - `verbatim`: a name the provider takes back as a filter (a genre, a place), checked as an id.
 * - `instant`: an ISO 8601 date-time with `Z` or an offset (`Temporal.Instant`).
 * - `dateTime`: an ISO 8601 date-time, with or without an offset.
 * - `date`: an ISO 8601 calendar date (`2026-11-23`).
 * - `dateOrInstant`: a `date` (all day) or an `instant`.
 * - `yearMonth`: `2026-11`.
 * - `colour`: `#rrggbb`.
 * - `language`: a BCP 47 language tag (`en-GB`, `eng`).
 * - `timeZone`: an IANA time zone name.
 * - Enum values: one of the field's own values (`oneOf`), never a format of their own.
 *
 * Display text is normalised and cut, never refused:
 * - `text`: plain text on one line. NFC; tabs and line breaks become spaces; other control
 *   characters removed; direction controls balanced; cut at its bound.
 * - `lines`: plain text that may hold line breaks and tabs. As `text`, but `\n` and `\t` stay.
 * - `markdown`: limited Markdown (paragraphs, emphasis and lists), normalised as `lines`; the
 *   consumer parses it.
 */
import { isMediaRef } from "./media-ref";

/** Formats whose values are checked and passed on unaltered. */
export type CheckedFormat =
	| "id"
	| "cursor"
	| "ref"
	| "verbatim"
	| "instant"
	| "dateTime"
	| "date"
	| "dateOrInstant"
	| "yearMonth"
	| "colour"
	| "language"
	| "timeZone";
/** Formats for display text, normalised and cut. */
export type DisplayFormat = "text" | "lines" | "markdown";
export type TextFormat = CheckedFormat | DisplayFormat;

/** A string field: its format and its longest length in UTF-16 code units. */
export interface StrSpec {
	readonly $str: TextFormat;
	readonly max: number;
	/** For a checked format: a pattern the whole value must also match. */
	readonly pattern?: RegExp;
}

/** A field holding one of a fixed set of values; the set is typed as exactly the field's own. */
export interface EnumSpec<T extends string = string> {
	readonly $enum: Readonly<Record<T, true>>;
}

/** A field holding any JSON, such as a provider's own attributes: strings normalised as lines. */
export interface JsonSpec {
	readonly $json: true;
}

/** An object used as a map from ids to values. Keys are checked as ids. */
export interface RecordSpec<S> {
	readonly $record: S;
}

/** One of several object shapes, told apart by the string field `key`. */
export interface UnionSpec {
	readonly $union: string;
	readonly variants: Readonly<Record<string, object>>;
}

export const DEFAULT_ID_MAX = 500;
export const DEFAULT_TEXT_MAX = 1000;
export const DEFAULT_LINES_MAX = 20_000;

const checked =
	(format: CheckedFormat, fixedMax?: number) =>
	(max = fixedMax ?? DEFAULT_ID_MAX): StrSpec => ({ $str: format, max });

export const id = checked("id");
export const cursor = checked("cursor");
export const ref = checked("ref", 256);
export const verbatim = checked("verbatim");
export const instant = checked("instant", 64);
export const dateTime = checked("dateTime", 64);
export const date = checked("date", 10);
export const dateOrInstant = checked("dateOrInstant", 64);
export const yearMonth = checked("yearMonth", 7);
export const colour = checked("colour", 7);
export const language = checked("language", 35);
export const timeZone = checked("timeZone", 64);
/** An id that must also match `pattern`, such as a provider's own action names. */
export const matching = (pattern: RegExp, max = DEFAULT_ID_MAX): StrSpec => ({
	$str: "id",
	max,
	pattern,
});

/**
 * One of a fixed set of values. Give the values as an object (`oneOf({ a: true, b: true })`) so
 * the compiler checks the set against the field's type, or as the field's own list of values.
 */
export function oneOf<const T extends string>(
	values: Readonly<Record<T, true>> | readonly T[],
): EnumSpec<T> {
	return {
		$enum: Array.isArray(values)
			? (Object.fromEntries(values.map((v) => [v, true])) as Record<T, true>)
			: (values as Readonly<Record<T, true>>),
	};
}
export const text = (max = DEFAULT_TEXT_MAX): StrSpec => ({
	$str: "text",
	max,
});
export const lines = (max = DEFAULT_LINES_MAX): StrSpec => ({
	$str: "lines",
	max,
});
export const markdown = (max = DEFAULT_LINES_MAX): StrSpec => ({
	$str: "markdown",
	max,
});
export const json: JsonSpec = { $json: true };
export const record = <S>(values: S): RecordSpec<S> => ({ $record: values });
export const union = (
	key: string,
	variants: Readonly<Record<string, object>>,
): UnionSpec => ({ $union: key, variants });

/** An object that must be empty (`Record<string, never>`): every field is dropped. */
export type EmptySpec = Readonly<Record<string, never>>;
export const EMPTY: EmptySpec = {};

/** The range of a number: `min` and `max` inclusive, `greaterThan` exclusive. */
export interface NumRange {
	readonly min?: number;
	readonly max?: number;
	readonly greaterThan?: number;
	readonly int?: boolean;
}
/** A finite number, optionally a whole number within a range. */
export interface NumSpec {
	readonly $num: NumRange;
}
export const num = (range: NumRange = {}): NumSpec => ({ $num: range });
/** A whole number of at least 0, such as a count or a position. */
export const count = (max?: number): NumSpec =>
	num({ min: 0, int: true, ...(max === undefined ? {} : { max }) });

/** `true` or `false`. */
export interface BoolSpec {
	readonly $bool: true;
}
export const bool: BoolSpec = { $bool: true };

/** Exactly one value, such as a schema version. */
export interface ConstSpec<T> {
	readonly $const: T;
}
export const exactly = <const T extends number>(value: T): ConstSpec<T> => ({
	$const: value,
});

/** A primitive that may be text, a number or a boolean; text is normalised as `text`. */
export interface ScalarSpec {
	readonly $scalar: number;
}
export const scalar = (max = DEFAULT_TEXT_MAX): ScalarSpec => ({
	$scalar: max,
});

/** A list of at most `max` values (ADR-041: every list is bounded). */
export interface ListSpec<S> {
	readonly $list: S;
	readonly max: number;
}
export const list = <S>(of: S, max: number): ListSpec<S> => ({
	$list: of,
	max,
});

/** A field whose type allows `null`. */
export interface NullableSpec<S> {
	readonly $nullable: S;
}
export const nullable = <S>(spec: S): NullableSpec<S> => ({ $nullable: spec });

/**
 * A rule across fields, run on the projected value. `drop(path)` removes an optional field at
 * `path` (relative, such as `/items/3/group`) and reports it; a returned message refuses.
 */
export type Refinement<T> = (
	value: T,
	drop: (path: string) => void,
) => string | null;
export interface RefinedSpec<S> {
	readonly $refine: S;
	readonly check: Refinement<never>;
}
/** Add a cross-field rule to a spec; give the value's type, as in `refine<ShoppingList>(…)`. */
export const refine = <T>(
	spec: BaseSpec<T>,
	check: Refinement<T>,
): RefinedSpec<BaseSpec<T>> => ({
	$refine: spec,
	check,
});

type IsUnion<T, U = T> = T extends unknown
	? [U] extends [T]
		? false
		: true
	: never;

type BaseSpec<T> = unknown extends T
	? JsonSpec
	: [T] extends [string]
		? string extends T
			? StrSpec
			: EnumSpec<T>
		: [T] extends [boolean]
			? BoolSpec
			: [T] extends [number]
				? number extends T
					? NumSpec
					: ConstSpec<T>
				: [T] extends [readonly (infer U)[]]
					? ListSpec<Spec<U>>
					: [T] extends [object]
						? string extends keyof T
							? [T[keyof T]] extends [never]
								? EmptySpec
								: RecordSpec<Spec<T[keyof T]>>
							: true extends IsUnion<T>
								? UnionSpec
								: ObjectSpec<T>
						: // A mixed primitive such as `string | number`.
							ScalarSpec;

type SpecOf<T> = BaseSpec<T> | RefinedSpec<BaseSpec<T>>;

/** An optional field (`?` in the interface): dropped, not refused, when its value fails. */
export interface OptionalSpec<S> {
	readonly $optional: S;
}

/** Wrap the spec of an optional field. */
export const opt = <S>(spec: S): OptionalSpec<S> => ({ $optional: spec });

type OptionalKeys<T> = {
	[K in keyof T]-?: object extends Pick<T, K> ? K : never;
}[keyof T];

/**
 * Every field of `T` with the spec for its value; an optional field's spec is wrapped in `opt`,
 * and a required field's is not.
 */
export type ObjectSpec<T> = {
	readonly [K in keyof T]-?: K extends OptionalKeys<T>
		? OptionalSpec<Spec<Exclude<T[K], undefined>>>
		: Spec<T[K]>;
};

/** The spec for a value of type `T`; a type that allows `null` needs `nullable`. */
export type Spec<T> = null extends T
	? NullableSpec<SpecOf<Exclude<T, null>>>
	: SpecOf<T>;

/** A spec for each query's result in a query map such as `PhotosQueries`. */
export type ResultSpecs<Q extends { [K in keyof Q]: { result: unknown } }> = {
	readonly [K in keyof Q]: Spec<Q[K]["result"]>;
};

/** The projected value and the paths of optional fields dropped because their values failed. */
export type Projection =
	| { ok: true; value: unknown; dropped: string[] }
	| { ok: false; error: string };

// C0 and C1 control characters and DEL, except tab, line feed and carriage return; and the
// noncharacters U+FFFE and U+FFFF. Direction marks and controls are kept; `balanceBidi` confines
// the controls to the string (ADR-041).
const CONTROLS =
	// eslint-disable-next-line no-control-regex
	/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffe\uffff]/g;
// eslint-disable-next-line no-control-regex
const ANY_CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** Cut at `max` UTF-16 units without splitting a surrogate pair. */
function cut(s: string, max: number): string {
	if (s.length <= max) return s;
	const code = s.charCodeAt(max - 1);
	return s.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

const EMBEDDINGS = new Set(["\u202a", "\u202b", "\u202d", "\u202e"]);
const ISOLATES = new Set(["\u2066", "\u2067", "\u2068"]);
const PDF = "\u202c";
const PDI = "\u2069";
/** Deeper nesting is never needed for real text; extra openers are dropped. */
const MAX_BIDI_DEPTH = 16;

/**
 * Confine explicit direction controls to the string, so that wherever it is shown, even inside a
 * translated sentence, it cannot reorder the text around it (ADR-041). Closers without an opener
 * are dropped; openers left open are closed at the end, innermost first; nesting is limited to 16.
 * Direction marks (LRM, RLM, ALM) need no balancing and are kept.
 */
export function balanceBidi(s: string): string {
	if (!/[\u202a-\u202e\u2066-\u2069]/.test(s)) return s;
	const open: string[] = [];
	let out = "";
	for (const ch of s) {
		if (EMBEDDINGS.has(ch) || ISOLATES.has(ch)) {
			if (open.length >= MAX_BIDI_DEPTH) continue;
			open.push(ISOLATES.has(ch) ? PDI : PDF);
		} else if (ch === PDF) {
			if (open.at(-1) !== PDF) continue;
			open.pop();
		} else if (ch === PDI) {
			// A PDI closes the innermost isolate and every embedding opened inside it.
			const at = open.lastIndexOf(PDI);
			if (at < 0) continue;
			open.length = at;
		}
		out += ch;
	}
	return out + open.reverse().join("");
}

/**
 * Normalise one string for a display format. Cut at `max`, then balanced, so the result may run
 * up to 16 closers past `max`.
 */
export function normaliseText(
	value: string,
	format: Exclude<TextFormat, "id">,
	max: number,
): string {
	let s = value.normalize("NFC").replace(/\r\n?/g, "\n").replace(CONTROLS, "");
	if (format === "text") s = s.replace(/[\t\n]/g, " ");
	return balanceBidi(cut(s, max));
}

/** An id that may be passed on unaltered: at most `max` long, with no control character. */
export const isSafeId = (
	value: unknown,
	max = DEFAULT_ID_MAX,
): value is string =>
	typeof value === "string" && value.length <= max && !ANY_CONTROL.test(value);

const isDisplayFormat = (f: TextFormat): f is DisplayFormat =>
	f === "text" || f === "lines" || f === "markdown";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?/;
const OFFSET = /(Z|[+-]\d{2}:?\d{2})$/i;

/** Whether `parse` accepts `value` without throwing. */
function parses(parse: () => unknown): boolean {
	try {
		parse();
		return true;
	} catch {
		return false;
	}
}

const isInstant = (v: string) =>
	DATE_TIME.test(v) && OFFSET.test(v) && parses(() => Temporal.Instant.from(v));
const isDate = (v: string) =>
	DATE.test(v) && parses(() => Temporal.PlainDate.from(v));

/** The check for each checked format (control characters and length are checked first). */
const FORMAT_CHECKS: Readonly<Record<CheckedFormat, (v: string) => boolean>> = {
	id: (v) => v.length > 0,
	cursor: (v) => v.length > 0,
	ref: isMediaRef,
	verbatim: () => true,
	instant: isInstant,
	dateTime: (v) =>
		isInstant(v) ||
		(DATE_TIME.test(v) &&
			!OFFSET.test(v) &&
			parses(() => Temporal.PlainDateTime.from(v))),
	date: isDate,
	dateOrInstant: (v) => isDate(v) || isInstant(v),
	yearMonth: (v) =>
		/^\d{4}-\d{2}$/.test(v) && parses(() => Temporal.PlainYearMonth.from(v)),
	colour: (v) => /^#[0-9a-f]{6}$/i.test(v),
	language: (v) =>
		/^[a-z]{2,8}(-[a-z0-9]{1,8})*$/i.test(v) &&
		parses(() => Intl.getCanonicalLocales(v)),
	timeZone: (v) =>
		/^[A-Za-z0-9_+\-/:]+$/.test(v) &&
		parses(() => new Intl.DateTimeFormat("en", { timeZone: v })),
};

class Refused extends Error {}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
	!!v && typeof v === "object" && !Array.isArray(v);

const MAX_JSON_DEPTH = 16;

function projectJson(value: unknown, depth: number, at: string): unknown {
	if (depth > MAX_JSON_DEPTH) throw new Refused(`${at}: nested too deeply`);
	if (typeof value === "string")
		return normaliseText(value, "lines", DEFAULT_LINES_MAX);
	if (value === null || typeof value === "boolean") return value;
	if (typeof value === "number") return Number.isFinite(value) ? value : null;
	if (Array.isArray(value))
		return value.map((v, i) => projectJson(v, depth + 1, `${at}/${i}`));
	if (isPlainObject(value)) {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value)) {
			checkId(k, DEFAULT_ID_MAX, `${at} key`);
			if (v !== undefined) out[k] = projectJson(v, depth + 1, `${at}/${k}`);
		}
		return out;
	}
	return undefined;
}

function checkId(value: string, max: number, at: string): void {
	if (value.length > max)
		throw new Refused(`${at}: longer than ${max} characters`);
	if (ANY_CONTROL.test(value))
		throw new Refused(`${at}: holds a control character`);
}

const where = (at: string) => at || "the value";

function walk(
	spec: unknown,
	value: unknown,
	at: string,
	dropped: string[],
): unknown {
	if (!isPlainObject(spec)) throw new Error(`invalid spec at ${where(at)}`);
	if ("$nullable" in spec)
		return value === null ? null : walk(spec.$nullable, value, at, dropped);
	if ("$refine" in spec) {
		const r = spec as unknown as RefinedSpec<unknown>;
		const projected = walk(r.$refine, value, at, dropped);
		const problem = (r.check as Refinement<unknown>)(projected, (path) => {
			removeAt(projected, path);
			dropped.push(at + path);
		});
		if (problem) throw new Refused(`${where(at)}: ${problem}`);
		return projected;
	}
	if ("$json" in spec) return projectJson(value, 0, where(at));
	if (value === null) throw new Refused(`${where(at)}: must not be null`);
	if ("$num" in spec) {
		const { min, max, greaterThan, int } = (spec as unknown as NumSpec).$num;
		if (typeof value !== "number" || !Number.isFinite(value))
			throw new Refused(`${where(at)}: expected a number`);
		if (int && !Number.isInteger(value))
			throw new Refused(`${where(at)}: expected a whole number`);
		if (
			(min !== undefined && value < min) ||
			(max !== undefined && value > max) ||
			(greaterThan !== undefined && value <= greaterThan)
		)
			throw new Refused(`${where(at)}: out of range`);
		return value;
	}
	if ("$bool" in spec) {
		if (typeof value !== "boolean")
			throw new Refused(`${where(at)}: expected true or false`);
		return value;
	}
	if ("$const" in spec) {
		if (value !== spec.$const)
			throw new Refused(`${where(at)}: must be ${String(spec.$const)}`);
		return value;
	}
	if ("$scalar" in spec) {
		if (typeof value === "string")
			return normaliseText(
				value,
				"text",
				(spec as unknown as ScalarSpec).$scalar,
			);
		if (
			typeof value === "boolean" ||
			(typeof value === "number" && Number.isFinite(value))
		)
			return value;
		throw new Refused(`${where(at)}: expected text, a number or true or false`);
	}
	if ("$list" in spec) {
		const l = spec as unknown as ListSpec<unknown>;
		if (!Array.isArray(value))
			throw new Refused(`${where(at)}: expected a list`);
		if (value.length > l.max)
			throw new Refused(`${where(at)}: more than ${l.max} entries`);
		return value.map((v, i) => walk(l.$list, v, `${at}/${i}`, dropped));
	}
	if ("$str" in spec) {
		const s = spec as unknown as StrSpec;
		if (typeof value !== "string")
			throw new Refused(`${where(at)}: expected text`);
		if (isDisplayFormat(s.$str)) return normaliseText(value, s.$str, s.max);
		checkId(value, s.max, where(at));
		if (!FORMAT_CHECKS[s.$str](value) || (s.pattern && !s.pattern.test(value)))
			throw new Refused(`${where(at)}: not a valid ${s.$str}`);
		return value;
	}
	if ("$enum" in spec) {
		const allowed = (spec as unknown as EnumSpec).$enum;
		if (typeof value !== "string" || !Object.hasOwn(allowed, value))
			throw new Refused(`${where(at)}: not one of the allowed values`);
		return value;
	}
	if (!isPlainObject(value))
		throw new Refused(`${where(at)}: expected an object`);
	if ("$record" in spec) {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value)) {
			checkId(k, DEFAULT_ID_MAX, `${where(at)} key`);
			if (v !== undefined)
				out[k] = walk(spec.$record, v, `${at}/${k}`, dropped);
		}
		return out;
	}
	if ("$union" in spec) {
		const u = spec as unknown as UnionSpec;
		const tag = value[u.$union];
		const variant =
			typeof tag === "string" && Object.hasOwn(u.variants, tag)
				? u.variants[tag]
				: undefined;
		if (!variant) throw new Refused(`${where(at)}: unknown ${u.$union}`);
		return walk(variant, value, at, dropped);
	}
	const out: Record<string, unknown> = {};
	for (const [k, fieldSpec] of Object.entries(spec)) {
		const path = `${at}/${k}`;
		const v = Object.hasOwn(value, k) ? value[k] : undefined;
		const optional = isPlainObject(fieldSpec) && "$optional" in fieldSpec;
		if (v === undefined) {
			if (optional) continue;
			throw new Refused(`${path}: missing`);
		}
		if (optional) {
			// An optional value that fails is dropped with everything in it, not the whole object.
			const inner: string[] = [];
			try {
				out[k] = walk(fieldSpec.$optional, v, path, inner);
				dropped.push(...inner);
			} catch (e) {
				if (!(e instanceof Refused)) throw e;
				dropped.push(path);
			}
		} else out[k] = walk(fieldSpec, v, path, dropped);
	}
	return out;
}

/** Remove the field at a relative path such as `/items/3/group` from a projected value. */
function removeAt(value: unknown, path: string): void {
	const keys = path.split("/").slice(1);
	const last = keys.pop();
	let node: unknown = value;
	for (const k of keys) node = (node as Record<string, unknown>)?.[k];
	if (last !== undefined && isPlainObject(node)) delete node[last];
}

/** The problem with a named query's result against its spec, or null; `unknown` for any other name. */
export function checkNamed(
	specs: object,
	name: string,
	value: unknown,
	unknown: string,
): string | null {
	return Object.hasOwn(specs, name)
		? check((specs as Record<string, unknown>)[name], value)
		: unknown;
}

/** The problem with `value` against `spec`, or null: a check that never alters anything. */
export function check(spec: unknown, value: unknown): string | null {
	const projected = project(spec, value);
	return projected.ok ? null : projected.error;
}

/**
 * Check and project `value` through `spec`: only the fields the spec names, every value checked,
 * every string normalised for its format. An optional field whose value fails is dropped and its
 * path listed in `dropped`; a required one that fails, or is missing, refuses the whole value.
 */
export function project(spec: unknown, value: unknown): Projection {
	try {
		const dropped: string[] = [];
		const projected = walk(spec, value, "", dropped);
		return { ok: true, value: projected, dropped };
	} catch (e) {
		if (e instanceof Refused)
			return { ok: false, error: e.message || "refused" };
		throw e;
	}
}
