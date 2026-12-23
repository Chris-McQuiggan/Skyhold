import { describe, expect, it } from "vitest";
import {
	assertSupportedSchema,
	isJsonValue,
	validate,
	type JsonSchema,
} from "../src/schema";

const schema: JsonSchema = {
	type: "object",
	required: ["type"],
	additionalProperties: false,
	properties: {
		type: { type: "string", minLength: 1, maxLength: 5 },
		count: { type: "integer", minimum: 1, maximum: 3 },
		zone: { type: "string", enum: ["adult", "shared"] },
		tags: {
			type: "array",
			items: { type: "string", pattern: "^[a-z]+$" },
			maxItems: 2,
		},
	},
};

describe("validate", () => {
	it("accepts a valid value", () => {
		expect(
			validate(schema, { type: "clock", count: 2, zone: "adult", tags: ["a"] }),
		).toEqual({ ok: true });
	});

	it("reports each problem with a JSON pointer", () => {
		const result = validate(schema, {
			count: 1.5,
			zone: "stretch",
			extra: 1,
			tags: ["A", "b", "c"],
		});
		expect(result.ok).toBe(false);
		const paths = !result.ok ? result.errors.map((e) => e.path).sort() : [];
		expect(paths).toEqual([
			"/count",
			"/extra",
			"/tags",
			"/tags/0",
			"/type",
			"/zone",
		]);
	});

	it("rejects non-finite numbers", () => {
		expect(validate({ type: "number" }, Number.NaN).ok).toBe(false);
	});

	it("handles anyOf and oneOf", () => {
		const s: JsonSchema = { oneOf: [{ type: "string" }, { type: "integer" }] };
		expect(validate(s, "x").ok).toBe(true);
		expect(validate(s, true).ok).toBe(false);
	});
});

describe("assertSupportedSchema", () => {
	it("accepts and ignores a schema's draft and id", () => {
		const named: JsonSchema = {
			$schema: "https://json-schema.org/draft/2020-12/schema",
			$id: "thing.schema.json",
			type: "string",
		};
		expect(() => assertSupportedSchema(named)).not.toThrow();
		expect(validate(named, "a")).toEqual({ ok: true });
		expect(validate(named, 1).ok).toBe(false);
	});

	it("ignores annotations: default, deprecated and x- keywords", () => {
		const annotated: JsonSchema = {
			type: "object",
			properties: {
				a: { type: "integer", default: 3, "x-advanced": true },
				b: { type: "string", deprecated: true, "x-lookup": "stations" },
			},
		};
		expect(() => assertSupportedSchema(annotated)).not.toThrow();
		expect(validate(annotated, { a: 1, b: "x" })).toEqual({ ok: true });
		expect(validate(annotated, { a: "1" }).ok).toBe(false);
	});

	it("refuses keywords it does not implement", () => {
		expect(() =>
			assertSupportedSchema({
				type: "object",
				properties: { a: { format: "email" } as JsonSchema },
			}),
		).toThrow(/format/);
	});
});

describe("isJsonValue", () => {
	it("rejects functions, class instances and NaN", () => {
		expect(isJsonValue({ a: [1, "x", null, { b: true }] })).toBe(true);
		expect(isJsonValue({ f: () => 1 })).toBe(false);
		expect(isJsonValue(new Date())).toBe(false);
		expect(isJsonValue(Number.NaN)).toBe(false);
	});
});

describe("error codes", () => {
	it("name the keyword and what it asked for, so the error can be shown in any language", () => {
		const result = validate(schema, {
			type: "",
			count: 9,
			zone: "kids",
			tags: ["A"],
			extra: 1,
		});
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(
			result.errors.map(({ path, code, params }) => ({ path, code, params })),
		).toEqual(
			expect.arrayContaining([
				{ path: "/type", code: "minLength", params: { limit: 1 } },
				{ path: "/count", code: "maximum", params: { limit: 3 } },
				{
					path: "/zone",
					code: "enum",
					params: { values: ['"adult"', '"shared"'] },
				},
				{ path: "/tags/0", code: "pattern", params: { pattern: "^[a-z]+$" } },
				{ path: "/extra", code: "additionalProperties", params: undefined },
			]),
		);
		const typed = validate({ type: ["string", "null"] }, 1);
		expect(!typed.ok && typed.errors[0]).toMatchObject({
			code: "type",
			params: { types: ["string", "null"] },
		});
	});
});
