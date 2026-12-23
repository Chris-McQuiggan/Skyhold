import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	logTemplate,
	logText,
	healthLines,
	healthText,
	list,
	message,
	type Translate,
} from "../src/services/health-text";
import { HealthModel } from "../src/services/health";
import { StateTree } from "../src/state";

const localesDir = join(import.meta.dirname, "../locales");
const read = (locale: string) =>
	JSON.parse(
		readFileSync(join(localesDir, locale, "problems.json"), "utf8"),
	) as Record<string, unknown>;

function entries(value: unknown, prefix = ""): Array<[string, string]> {
	if (value && typeof value === "object")
		return Object.entries(value).flatMap(([k, v]) =>
			entries(v, prefix ? `${prefix}.${k}` : k),
		);
	return [[prefix, String(value)]];
}

/** A stand-in for vue-i18n's `t` over one locale file. */
const translateWith =
	(file: Record<string, unknown>): Translate =>
	(key, named) => {
		const template = entries(file).find(([k]) => `problems.${k}` === key)?.[1];
		return (template ?? key).replace(/\{(\w+)\}/g, (_, n: string) => named[n]!);
	};

describe("health text locale files (ADR-043)", () => {
	it("have the same keys and placeholders in every locale", () => {
		const en = new Map(entries(read("en-GB")));
		const names = (s: string) =>
			[...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
		for (const locale of readdirSync(localesDir)) {
			const other = new Map(entries(read(locale)));
			expect([...other.keys()].sort(), locale).toEqual([...en.keys()].sort());
			for (const [key, text] of other)
				expect(names(text), `${locale} ${key}`).toEqual(names(en.get(key)!));
		}
	});

	it("name every keyword the schema validator reports, and every JSON type", () => {
		for (const code of [
			"type",
			"const",
			"enum",
			"minLength",
			"maxLength",
			"pattern",
			"minimum",
			"maximum",
			"minItems",
			"maxItems",
			"required",
			"additionalProperties",
			"anyOf",
			"oneOf",
			"types.string",
			"types.number",
			"types.integer",
			"types.boolean",
			"types.object",
			"types.array",
			"types.null",
		])
			expect(logTemplate(`problems.schema.${code}`, {})).not.toMatch(
				/^problems\./,
			);
	});

	it("use only named placeholders, which the English renderer fills in", () => {
		for (const locale of readdirSync(localesDir))
			for (const [key, text] of entries(read(locale)))
				// vue-i18n reads | as plurals and @ as a link; neither is rendered for the log.
				expect(text, `${locale} ${key}`).not.toMatch(/[|@$%]|\{'/);
	});
});

describe("health text", () => {
	const problem = message("problems.config.problem", {
		setting: "wifi.security",
		why: message("problems.schema.enum", {
			values: list(['"wpa"', '"open"'], "or"),
		}),
		fallback: message("problems.config.fallback.using", {
			value: list([
				message("problems.config.value.pair", { name: "info", value: "5s" }),
				message("problems.config.value.pair", { name: "notice", value: "5m" }),
			]),
		}),
	});

	it("renders English from the en-GB file, joining lists", () => {
		expect(logText([problem])).toBe(
			'wifi.security must be one of "wpa" or "open": using info 5s and notice 5m',
		);
		expect(logTemplate("problems.no.such.key", {})).toBeUndefined();
	});

	it("renders another language with its own list words", () => {
		expect(healthText(problem, translateWith(read("de-DE")), "de-DE")).toBe(
			'wifi.security muss einer dieser Werte sein: "wpa" oder "open": stattdessen gilt info 5s und notice 5m',
		);
	});

	it("shows a reason given only in English as it is", () => {
		const t = translateWith(read("de-DE"));
		expect(
			healthLines({ reason: "Immich rejected the key" }, t, "de-DE"),
		).toEqual(["Immich rejected the key"]);
		expect(healthLines({}, t, "de-DE")).toEqual([]);
	});

	it("keeps the English reason beside the messages in the health model", () => {
		const state = new StateTree();
		const health = new HealthModel(state, () => 1);
		health.report("core", "core", "degraded", [message("problems.core.slow")]);
		expect(state.get("health.items")).toEqual({
			core: {
				id: "core",
				kind: "core",
				status: "degraded",
				visibility: "display",
				since: 1,
				reason: "Running slowly",
				messages: [{ key: "problems.core.slow" }],
			},
		});
	});
});

describe("the log's text (ADR-043)", () => {
	it("is the shipped en-GB file, with log-safe templates", () => {
		for (const [key, text] of entries(read("en-GB"))) {
			expect(logTemplate(`problems.${key}`, {}), key).toBe(
				text.replace(/\{\w+\}/g, (m) => m),
			);
			expect(text, key).not.toMatch(/[|@$%]|\{'/);
		}
	});

	it("logs from the shipped file whatever a language pack says", () => {
		const custom: Translate = () => "Ein Sprachpaket";
		const m = message("problems.core.slow");
		expect(healthText(m, custom, "en-GB")).toBe("Ein Sprachpaket");
		expect(logText([m])).toBe("Running slowly");
	});
});

describe("a key nobody knows", () => {
	const unknown: Translate = () => undefined;
	const sent = {
		key: "plugins.immich.health.albumGone",
		params: { album: "Holidays" },
		text: "The album Holidays is gone",
		translations: { "de-DE": "Das Album {album} gibt es nicht mehr" },
	};

	it("shows the sender's translation, then its English text, then the key", () => {
		expect(healthText(sent, unknown, "de-DE")).toBe(
			"Das Album Holidays gibt es nicht mehr",
		);
		expect(healthText(sent, unknown, "fr-FR")).toBe(
			"The album Holidays is gone",
		);
		expect(logText([sent])).toBe("The album Holidays is gone");
		expect(healthText({ key: "problems.nope" }, unknown, "en-GB")).toBe(
			"problems.nope",
		);
	});

	it("still takes a language pack's text for it first", () => {
		const pack: Translate = (key, named) =>
			key === sent.key ? `Album ${named.album} fehlt` : undefined;
		expect(healthText(sent, pack, "de-DE")).toBe("Album Holidays fehlt");
	});
});
