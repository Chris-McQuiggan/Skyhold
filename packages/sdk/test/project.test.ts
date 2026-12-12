import { describe, expect, it } from "vitest";
import { acceptCapabilityData } from "../src/capability-data";
import {
	opt,
	balanceBidi,
	colour,
	cursor,
	date,
	dateOrInstant,
	dateTime,
	EMPTY,
	id,
	instant,
	language,
	oneOf,
	ref,
	timeZone,
	verbatim,
	yearMonth,
	isSafeId,
	json,
	bool,
	check,
	checkNamed,
	count,
	exactly,
	list,
	matching,
	nullable,
	num,
	refine,
	scalar,
	lines,
	markdown,
	normaliseText,
	project,
	record,
	text,
	union,
} from "../src/project";

describe("normaliseText (ADR-041)", () => {
	it("composes, removes control characters and keeps direction marks", () => {
		expect(normaliseText("café", "text", 100)).toBe("café");
		expect(normaliseText("a\u0000b\u0007c\u009bd￾", "text", 100)).toBe("abcd");
		expect(normaliseText("\u202eevil\u202c", "text", 100)).toBe(
			"\u202eevil\u202c",
		);
		expect(normaliseText("\u200fمرحبا\u200e", "text", 100)).toBe(
			"\u200fمرحبا\u200e",
		);
	});

	it("puts single-line text on one line, and keeps breaks in lines and Markdown", () => {
		expect(normaliseText("a\r\nb\tc\rd", "text", 100)).toBe("a b c d");
		expect(normaliseText("a\r\nb\tc\rd", "lines", 100)).toBe("a\nb\tc\nd");
		expect(normaliseText("- a\r\n- b", "markdown", 100)).toBe("- a\n- b");
	});

	it("cuts at the bound without splitting a surrogate pair", () => {
		expect(normaliseText("ab😀", "text", 3)).toBe("ab");
		expect(normaliseText("ab😀", "text", 4)).toBe("ab😀");
	});
});

describe("project (ADR-041)", () => {
	const spec = {
		id: id(10),
		name: opt(text(5)),
		note: opt(lines()),
		body: opt(markdown()),
		count: opt(num()),
		tags: opt(list(text(), 10)),
		extra: opt({ deep: bool }),
	};

	it("keeps only the fields the spec names, at every depth", () => {
		const r = project(spec, {
			id: "a",
			name: "Toast\u0000 and jam",
			count: 3,
			tags: ["x\ny"],
			extra: { deep: true, sneaky: "<script>" },
			unknown: "dropped",
			note: null,
		});
		expect(r).toEqual({
			ok: true,
			value: {
				id: "a",
				name: "Toast",
				count: 3,
				tags: ["x y"],
				extra: { deep: true },
			},
			dropped: ["/note"],
		});
	});

	it("refuses an id that is too long or holds a control character, never altering it", () => {
		expect(project(spec, { id: "x".repeat(11) })).toEqual({
			ok: false,
			error: "/id: longer than 10 characters",
		});
		expect(project(spec, { id: "a\nb" })).toEqual({
			ok: false,
			error: "/id: holds a control character",
		});
		expect(project(spec, { id: "café" })).toEqual({
			ok: true,
			value: { id: "café" },
			dropped: [],
		});
	});

	it("refuses a required value of the wrong shape, and drops an optional one", () => {
		expect(project({ tags: list(text(), 5) }, { tags: "x" }).ok).toBe(false);
		expect(project({ extra: { deep: bool } }, { extra: [] }).ok).toBe(false);
		expect(project({ name: text() }, { name: {} }).ok).toBe(false);
		expect(project({ n: num() }, { n: {} }).ok).toBe(false);
		expect(
			project(spec, { id: "a", tags: "x", extra: [], name: {}, count: {} }),
		).toEqual({
			ok: true,
			value: { id: "a" },
			dropped: ["/name", "/count", "/tags", "/extra"],
		});
	});

	it("handles maps, unions, empty objects and free JSON", () => {
		expect(project(record(text(3)), { k1: "long text", k2: "ok" })).toEqual({
			ok: true,
			value: { k1: "lon", k2: "ok" },
			dropped: [],
		});
		expect(project(record(num()), { ["a\u0000"]: 1 }).ok).toBe(false);
		const shapes = union("kind", {
			p: { kind: id(), text: text() },
			img: { kind: id(), ref: id() },
		});
		expect(project(shapes, { kind: "img", ref: "r", text: "no" })).toEqual({
			ok: true,
			value: { kind: "img", ref: "r" },
			dropped: [],
		});
		expect(project(shapes, { kind: "video" }).ok).toBe(false);
		expect(project(EMPTY, { a: 1 })).toEqual({
			ok: true,
			value: {},
			dropped: [],
		});
		expect(
			project(json, {
				a: ["x\u0000y", 1, Infinity, { b: true }],
				c: undefined,
			}),
		).toEqual({
			ok: true,
			value: { a: ["xy", 1, null, { b: true }] },
			dropped: [],
		});
		let deep: unknown = 1;
		for (let i = 0; i < 20; i++) deep = [deep];
		expect(project(json, deep).ok).toBe(false);
	});

	it("tells safe ids apart", () => {
		expect(isSafeId("sensor.kitchen")).toBe(true);
		expect(isSafeId("a\u0085b")).toBe(false);
		expect(isSafeId("x".repeat(501))).toBe(false);
		expect(isSafeId(3)).toBe(false);
	});
});

describe("acceptCapabilityData", () => {
	it("checks, then projects", () => {
		const T = "2026-12-12T08:00:00Z";
		expect(
			acceptCapabilityData("presence", {
				occupied: true,
				since: T,
				who: "Sam",
			}),
		).toEqual({ ok: true, data: { occupied: true, since: T }, dropped: [] });
		expect(
			acceptCapabilityData("travel.time", {
				destinations: [
					{ name: "Work\u0000\n", minutes: 5, updatedAt: T, colour: "red" },
				],
			}),
		).toEqual({
			ok: true,
			data: { destinations: [{ name: "Work ", minutes: 5, updatedAt: T }] },
			dropped: [],
		});
		expect(acceptCapabilityData("presence", { occupied: true })).toEqual({
			ok: false,
			problem: "/since: missing",
		});
		expect(
			acceptCapabilityData("presence", {
				occupied: true,
				since: "2026-12-12\u0000",
			}),
		).toEqual({ ok: false, problem: "/since: holds a control character" });
	});
});

describe("balanceBidi (ADR-041)", () => {
	it("closes what is left open, innermost first", () => {
		expect(balanceBidi("\u202egnirts")).toBe("\u202egnirts\u202c");
		expect(balanceBidi("\u2067a\u202bb")).toBe("\u2067a\u202bb\u202c\u2069");
	});

	it("drops closers without an opener, so the string cannot close the page's own", () => {
		expect(balanceBidi("a\u202cb\u2069c")).toBe("abc");
		expect(balanceBidi("\u2066a\u202c\u2069")).toBe("\u2066a\u2069");
	});

	it("lets a PDI close the embeddings inside its isolate", () => {
		expect(balanceBidi("\u2068a\u202eb\u2069c")).toBe("\u2068a\u202eb\u2069c");
	});

	it("limits nesting and leaves ordinary text alone", () => {
		const deep = balanceBidi("\u202b".repeat(40));
		expect(deep).toBe("\u202b".repeat(16) + "\u202c".repeat(16));
		expect(balanceBidi("plain")).toBe("plain");
	});

	it("balances after cutting, so a cut never leaves an override open", () => {
		expect(normaliseText("ab\u202ecdef", "text", 4)).toBe("ab\u202ec\u202c");
	});
});

describe("checked formats (ADR-041)", () => {
	const ok = (spec: unknown, v: string) => project(spec, v).ok;

	it("checks dates and times with Temporal", () => {
		expect(ok(instant(), "2026-12-12T08:00:00Z")).toBe(true);
		expect(ok(instant(), "2026-12-12T08:00:00.123456+00:00")).toBe(true);
		expect(ok(instant(), "2023-05-01T00:00:00.0000000Z")).toBe(true);
		expect(ok(instant(), "2026-12-12T08:00:00")).toBe(false);
		expect(ok(instant(), "2026-02-30T08:00:00Z")).toBe(false);
		expect(ok(instant(), "x")).toBe(false);
		expect(ok(dateTime(), "2024-08-17T14:32:00")).toBe(true);
		expect(ok(dateTime(), "2024-08-17T14:32:00+01:00")).toBe(true);
		expect(ok(dateTime(), "2024-08-17")).toBe(false);
		expect(ok(date(), "2026-11-23")).toBe(true);
		expect(ok(date(), "2026-11-23T00:00:00Z")).toBe(false);
		expect(ok(date(), "2026-13-01")).toBe(false);
		expect(ok(dateOrInstant(), "2026-11-23")).toBe(true);
		expect(ok(dateOrInstant(), "2026-11-23T10:00:00+01:00")).toBe(true);
		expect(ok(dateOrInstant(), "soon")).toBe(false);
		expect(ok(yearMonth(), "2026-11")).toBe(true);
		expect(ok(yearMonth(), "2026-11-01")).toBe(false);
	});

	it("checks refs, colours, languages and time zones", () => {
		expect(ok(ref(), "a1:small")).toBe(true);
		expect(ok(ref(), "https://evil.example/x")).toBe(false);
		expect(ok(colour(), "#0098D4")).toBe(true);
		expect(ok(colour(), "red")).toBe(false);
		expect(ok(language(), "en-GB")).toBe(true);
		expect(ok(language(), "eng")).toBe(true);
		expect(ok(language(), "en GB")).toBe(false);
		expect(ok(timeZone(), "Europe/London")).toBe(true);
		expect(ok(timeZone(), "Mars/Olympus")).toBe(false);
	});

	it("keeps ids, cursors and verbatim names exactly, and refuses empty ids", () => {
		expect(project(verbatim(), "Île-de-France")).toEqual({
			ok: true,
			value: "Île-de-France",
			dropped: [],
		});
		expect(ok(cursor(), "page:2")).toBe(true);
		expect(ok(id(), "")).toBe(false);
		expect(ok(cursor(), "")).toBe(false);
	});

	it("accepts only an enum's own values", () => {
		const state = oneOf({ playing: true, paused: true });
		expect(ok(state, "paused")).toBe(true);
		expect(ok(state, "stopped")).toBe(false);
		expect(ok(state, "toString")).toBe(false);
		expect(project(oneOf(["a", "b"] as const), "b").ok).toBe(true);
	});
});

describe("optional fields (ADR-041)", () => {
	const spec = {
		id: id(),
		since: opt(instant()),
		language: opt(language()),
		tags: opt(list(id(), 10)),
		place: opt({ city: opt(verbatim()), code: id() }),
		tracks: list({ index: num(), language: opt(language()) }, 10),
	};

	it("drops an optional value that fails, and says where", () => {
		expect(
			project(spec, {
				id: "a",
				since: "soon",
				language: "en GB",
				tags: ["ok", ""],
				place: { city: "Leeds", code: "" },
				tracks: [
					{ index: 0, language: "eng" },
					{ index: 1, language: "not a tag" },
				],
			}),
		).toEqual({
			ok: true,
			value: {
				id: "a",
				tracks: [{ index: 0, language: "eng" }, { index: 1 }],
			},
			dropped: ["/since", "/language", "/tags", "/place", "/tracks/1/language"],
		});
	});

	it("keeps a good optional value, and lists what was dropped inside it", () => {
		expect(
			project(spec, {
				id: "a",
				place: { city: "x".repeat(501), code: "LS1" },
				tracks: [],
			}),
		).toEqual({
			ok: true,
			value: { id: "a", place: { code: "LS1" }, tracks: [] },
			dropped: ["/place/city"],
		});
	});

	it("still refuses the whole value when a required one fails", () => {
		expect(project(spec, { id: "", tracks: [] })).toEqual({
			ok: false,
			error: "/id: not a valid id",
		});
		expect(project(spec, { id: "a", tracks: [{ index: {} }] }).ok).toBe(false);
	});
});

describe("checks the spec carries (ADR-041)", () => {
	it("checks numbers: finite, whole, and within their range", () => {
		const n = num({ min: 1, max: 5 });
		expect(project(n, 3).ok).toBe(true);
		expect(check(n, 0)).toBe("the value: out of range");
		expect(check(n, 6)).toBe("the value: out of range");
		expect(check(n, Number.NaN)).toBe("the value: expected a number");
		expect(check(n, "3")).toBe("the value: expected a number");
		expect(check(count(), 1.5)).toBe("the value: expected a whole number");
		expect(check(count(), -1)).toBe("the value: out of range");
		expect(check(num({ greaterThan: 0 }), 0)).toBe("the value: out of range");
		expect(check(num({ greaterThan: 0 }), 0.1)).toBeNull();
	});

	it("checks booleans, exact values and mixed primitives", () => {
		expect(check(bool, "true")).toBe("the value: expected true or false");
		expect(check(exactly(1), 2)).toBe("the value: must be 1");
		expect(check(exactly(1), 1)).toBeNull();
		expect(project(scalar(3), "abcdef")).toEqual({
			ok: true,
			value: "abc",
			dropped: [],
		});
		expect(check(scalar(), {})).toBe(
			"the value: expected text, a number or true or false",
		);
	});

	it("bounds every list", () => {
		expect(check(list(num(), 2), [1, 2])).toBeNull();
		expect(check(list(num(), 2), [1, 2, 3])).toBe(
			"the value: more than 2 entries",
		);
	});

	it("refuses a missing required field, and null where the type has none", () => {
		expect(check({ a: num(), b: opt(num()) }, {})).toBe("/a: missing");
		expect(check({ a: num() }, { a: null })).toBe("/a: must not be null");
		expect(project({ a: opt(num()) }, { a: null })).toEqual({
			ok: true,
			value: {},
			dropped: ["/a"],
		});
		expect(check(nullable(num()), null)).toBeNull();
		expect(check(record(nullable(scalar())), { a: null, b: 1 })).toBeNull();
	});

	it("checks an id against a pattern", () => {
		expect(check(matching(/^[a-z]+$/), "light")).toBeNull();
		expect(check(matching(/^[a-z]+$/), "Light")).toBe(
			"the value: not a valid id",
		);
	});

	it("runs cross-field rules: a message refuses, drop removes an optional field", () => {
		interface Pair {
			start: number;
			end: number;
			label?: string;
		}
		const pair = refine<Pair>(
			{ start: num(), end: num(), label: opt(text()) },
			(p, drop) => {
				if (p.label === "drop me") drop("/label");
				return p.end >= p.start ? null : "ends before it starts";
			},
		);
		expect(check({ p: pair }, { p: { start: 2, end: 1 } })).toBe(
			"/p: ends before it starts",
		);
		expect(
			project({ p: pair }, { p: { start: 1, end: 2, label: "drop me" } }),
		).toEqual({
			ok: true,
			value: { p: { start: 1, end: 2 } },
			dropped: ["/p/label"],
		});
		// A rule on an optional value that refuses drops that value.
		expect(project({ p: opt(pair) }, { p: { start: 2, end: 1 } })).toEqual({
			ok: true,
			value: {},
			dropped: ["/p"],
		});
	});

	it("checks a named result, and refuses a name without a spec", () => {
		const specs = { "a.get": { n: num() } };
		expect(checkNamed(specs, "a.get", { n: 1 }, "unknown")).toBeNull();
		expect(checkNamed(specs, "a.list", { n: 1 }, "unknown")).toBe("unknown");
		expect(checkNamed(specs, "toString", {}, "unknown")).toBe("unknown");
	});
});
