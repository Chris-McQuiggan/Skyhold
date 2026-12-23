/**
 * In-house validator for the JSON Schema subset Skyhold uses at its edges (design 4.1, 11).
 *
 * Supported keywords: type (string or array), enum, const, properties, required,
 * additionalProperties (boolean or schema), items, minItems, maxItems, minLength, maxLength,
 * pattern, minimum, maximum, anyOf, oneOf. Annotations are ignored: description, title, default,
 * deprecated, $schema and $id (so a published schema can name its draft; there is no $ref to
 * resolve), and any keyword starting `x-` (Skyhold's own, such as the settings form's
 * `x-lookup`). Anything else is rejected when the schema is compiled, so an unsupported keyword
 * never silently passes.
 */

export type JsonType =
	"string" | "number" | "integer" | "boolean" | "object" | "array" | "null";

export interface JsonSchema {
	type?: JsonType | JsonType[];
	enum?: readonly unknown[];
	const?: unknown;
	properties?: Record<string, JsonSchema>;
	required?: readonly string[];
	additionalProperties?: boolean | JsonSchema;
	items?: JsonSchema;
	minItems?: number;
	maxItems?: number;
	minLength?: number;
	maxLength?: number;
	pattern?: string;
	minimum?: number;
	maximum?: number;
	anyOf?: JsonSchema[];
	oneOf?: JsonSchema[];
	description?: string;
	title?: string;
	$schema?: string;
	$id?: string;
	/** Annotation: the value assumed when this one is left out. */
	default?: unknown;
	/** Annotation: no longer used; a value is accepted and ignored. */
	deprecated?: boolean;
	/** Skyhold annotations, ignored by validation. */
	[annotation: `x-${string}`]: unknown;
}

/** The keyword a value failed, for showing the error in the reader's language. */
export type SchemaErrorCode =
	| "type"
	| "const"
	| "enum"
	| "minLength"
	| "maxLength"
	| "pattern"
	| "minimum"
	| "maximum"
	| "minItems"
	| "maxItems"
	| "required"
	| "additionalProperties"
	| "anyOf"
	| "oneOf";

export interface SchemaError {
	/** JSON Pointer to the offending value, "" for the root. */
	path: string;
	/** English, for logs and plugin authors. Show {@link code} and {@link params} to people. */
	message: string;
	code: SchemaErrorCode;
	/**
	 * What the keyword asked for: `types` and `values` (lists, values as JSON), `value` (JSON),
	 * `limit` and `pattern`. Absent for `required`, `additionalProperties`, `anyOf`, `oneOf`.
	 */
	params?: Record<string, string | number | string[]>;
}

export type ValidationResult =
	{ ok: true } | { ok: false; errors: SchemaError[] };

const KNOWN = new Set<string>([
	"type",
	"enum",
	"const",
	"properties",
	"required",
	"additionalProperties",
	"items",
	"minItems",
	"maxItems",
	"minLength",
	"maxLength",
	"pattern",
	"minimum",
	"maximum",
	"anyOf",
	"oneOf",
	"description",
	"title",
	"$schema",
	"$id",
	"default",
	"deprecated",
]);

/** Throws if the schema uses a keyword this validator does not implement. */
export function assertSupportedSchema(schema: JsonSchema, at = "#"): void {
	for (const key of Object.keys(schema)) {
		if (!KNOWN.has(key) && !key.startsWith("x-"))
			throw new Error(`Unsupported JSON Schema keyword "${key}" at ${at}`);
	}
	for (const [name, sub] of Object.entries(schema.properties ?? {}))
		assertSupportedSchema(sub, `${at}/properties/${name}`);
	if (typeof schema.additionalProperties === "object")
		assertSupportedSchema(
			schema.additionalProperties,
			`${at}/additionalProperties`,
		);
	if (schema.items) assertSupportedSchema(schema.items, `${at}/items`);
	schema.anyOf?.forEach((s, i) => assertSupportedSchema(s, `${at}/anyOf/${i}`));
	schema.oneOf?.forEach((s, i) => assertSupportedSchema(s, `${at}/oneOf/${i}`));
}

function typeOf(value: unknown): JsonType | "undefined" | "other" {
	if (value === null) return "null";
	if (Array.isArray(value)) return "array";
	switch (typeof value) {
		case "string":
			return "string";
		case "boolean":
			return "boolean";
		case "number":
			return Number.isFinite(value) ? "number" : "other";
		case "object":
			return "object";
		case "undefined":
			return "undefined";
		default:
			return "other";
	}
}

function matchesType(value: unknown, type: JsonType): boolean {
	const actual = typeOf(value);
	if (type === "integer") return actual === "number" && Number.isInteger(value);
	return actual === type;
}

function deepEqual(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (
		typeof a !== "object" ||
		typeof b !== "object" ||
		a === null ||
		b === null
	)
		return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	const ka = Object.keys(a);
	const kb = Object.keys(b);
	if (ka.length !== kb.length) return false;
	return ka.every((k) =>
		deepEqual(
			(a as Record<string, unknown>)[k],
			(b as Record<string, unknown>)[k],
		),
	);
}

const escapePointer = (s: string) => s.replace(/~/g, "~0").replace(/\//g, "~1");

function check(
	schema: JsonSchema,
	value: unknown,
	path: string,
	errors: SchemaError[],
): void {
	if (schema.type !== undefined) {
		const types = Array.isArray(schema.type) ? schema.type : [schema.type];
		if (!types.some((t) => matchesType(value, t))) {
			errors.push({
				path,
				message: `must be ${types.join(" or ")}`,
				code: "type",
				params: { types },
			});
			return;
		}
	}
	if (schema.const !== undefined && !deepEqual(schema.const, value))
		errors.push({
			path,
			message: `must equal ${JSON.stringify(schema.const)}`,
			code: "const",
			params: { value: JSON.stringify(schema.const) },
		});
	if (schema.enum && !schema.enum.some((e) => deepEqual(e, value)))
		errors.push({
			path,
			message: `must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(", ")}`,
			code: "enum",
			params: { values: schema.enum.map((e) => JSON.stringify(e)) },
		});

	if (typeof value === "string") {
		const length = [...value].length;
		if (schema.minLength !== undefined && length < schema.minLength)
			errors.push({
				path,
				message: `must have at least ${schema.minLength} characters`,
				code: "minLength",
				params: { limit: schema.minLength },
			});
		if (schema.maxLength !== undefined && length > schema.maxLength)
			errors.push({
				path,
				message: `must have at most ${schema.maxLength} characters`,
				code: "maxLength",
				params: { limit: schema.maxLength },
			});
		if (
			schema.pattern !== undefined &&
			!new RegExp(schema.pattern, "u").test(value)
		)
			errors.push({
				path,
				message: `must match ${schema.pattern}`,
				code: "pattern",
				params: { pattern: schema.pattern },
			});
	}
	if (typeof value === "number") {
		if (schema.minimum !== undefined && value < schema.minimum)
			errors.push({
				path,
				message: `must be at least ${schema.minimum}`,
				code: "minimum",
				params: { limit: schema.minimum },
			});
		if (schema.maximum !== undefined && value > schema.maximum)
			errors.push({
				path,
				message: `must be at most ${schema.maximum}`,
				code: "maximum",
				params: { limit: schema.maximum },
			});
	}
	if (Array.isArray(value)) {
		if (schema.minItems !== undefined && value.length < schema.minItems)
			errors.push({
				path,
				message: `must have at least ${schema.minItems} items`,
				code: "minItems",
				params: { limit: schema.minItems },
			});
		if (schema.maxItems !== undefined && value.length > schema.maxItems)
			errors.push({
				path,
				message: `must have at most ${schema.maxItems} items`,
				code: "maxItems",
				params: { limit: schema.maxItems },
			});
		if (schema.items)
			value.forEach((item, i) =>
				check(schema.items!, item, `${path}/${i}`, errors),
			);
	}
	if (typeOf(value) === "object") {
		const obj = value as Record<string, unknown>;
		for (const key of schema.required ?? []) {
			if (!(key in obj) || obj[key] === undefined)
				errors.push({
					path: `${path}/${escapePointer(key)}`,
					message: "is required",
					code: "required",
				});
		}
		for (const [key, child] of Object.entries(obj)) {
			if (child === undefined) continue;
			const sub = schema.properties?.[key];
			const childPath = `${path}/${escapePointer(key)}`;
			if (sub) check(sub, child, childPath, errors);
			else if (schema.additionalProperties === false)
				errors.push({
					path: childPath,
					message: "is not allowed",
					code: "additionalProperties",
				});
			else if (typeof schema.additionalProperties === "object")
				check(schema.additionalProperties, child, childPath, errors);
		}
	}
	if (schema.anyOf && !schema.anyOf.some((s) => validate(s, value).ok))
		errors.push({
			path,
			message: "must match at least one allowed shape",
			code: "anyOf",
		});
	if (
		schema.oneOf &&
		schema.oneOf.filter((s) => validate(s, value).ok).length !== 1
	)
		errors.push({
			path,
			message: "must match exactly one allowed shape",
			code: "oneOf",
		});
}

export function validate(schema: JsonSchema, value: unknown): ValidationResult {
	const errors: SchemaError[] = [];
	check(schema, value, "", errors);
	return errors.length ? { ok: false, errors } : { ok: true };
}

/** True if the value survives a JSON round trip unchanged in shape (no functions, cycles, NaN). */
export function isJsonValue(value: unknown, depth = 0): boolean {
	if (depth > 64) return false;
	const t = typeOf(value);
	if (t === "array")
		return (value as unknown[]).every((v) => isJsonValue(v, depth + 1));
	if (t === "object") {
		const proto = Object.getPrototypeOf(value);
		if (proto !== Object.prototype && proto !== null) return false;
		return Object.values(value as object).every(
			(v) => v === undefined || isJsonValue(v, depth + 1),
		);
	}
	return t === "string" || t === "number" || t === "boolean" || t === "null";
}
