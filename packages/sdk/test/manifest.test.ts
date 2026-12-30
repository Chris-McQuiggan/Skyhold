import { describe, expect, it } from "vitest";
import {
	apiVersionProblem,
	helloProblems,
	settingsProblems,
	manifestMismatches,
	MANIFEST_SCHEMA,
	type PluginManifest,
	validateManifest,
} from "../src/manifest";
import { SDK_API_MINOR, SDK_API_VERSION } from "../src/protocol";
import { assertSupportedSchema } from "../src/schema";

const API = { major: 1, minor: 0 };
const check = (skyhold: Record<string, unknown>, pluginId?: string) =>
	validateManifest(
		{ version: "1.0.0", skyhold: { apiVersion: API, ...skyhold } },
		pluginId,
	);
const problemsOf = (skyhold: Record<string, unknown>, pluginId?: string) => {
	const r = check(skyhold, pluginId);
	return r.ok ? [] : r.problems;
};

const decl = {
	commandId: "plugin.demo.do",
	args: {
		type: "object",
		additionalProperties: false,
		properties: { item: { type: "string" } },
	},
};
const full: PluginManifest = {
	apiVersion: API,
	provides: ["photos"],
	queries: ["photos.list"],
	commands: ["lists.add", "plugin.demo.do"],
	commandDecls: [decl],
	commandRequests: ["notify.raise", "notify.raise:alarm"],
	media: true,
};

describe("the manifest schema (ADR-035)", () => {
	it("names its draft, and uses only the keywords the validator supports", () => {
		expect(MANIFEST_SCHEMA.$schema).toBe(
			"https://json-schema.org/draft/2020-12/schema",
		);
		expect(() => assertSupportedSchema(MANIFEST_SCHEMA)).not.toThrow();
	});

	it("accepts a full manifest, and returns a copy with the package's version", () => {
		const pkg = { version: "0.2.0", skyhold: full };
		const r = validateManifest(pkg, "demo");
		expect(r).toEqual({ ok: true, manifest: full, version: "0.2.0" });
		if (r.ok) expect(r.manifest).not.toBe(full);
	});

	it("needs the package's version", () => {
		for (const version of [undefined, "", "1.0", "v1.0.0", 1])
			expect(
				validateManifest({ version, skyhold: { apiVersion: API } }),
			).toEqual({
				ok: false,
				problems: ["package.json has no version such as 1.2.3"],
			});
		expect(
			validateManifest({
				version: "1.0.0-beta.1",
				skyhold: { apiVersion: API },
			}).ok,
		).toBe(true);
	});

	it("refuses a plugin for a newer SDK for that, before fields this one does not know", () => {
		expect(
			validateManifest(
				{
					version: "1.0.0",
					skyhold: {
						apiVersion: { major: 1, minor: 6 },
						network: [{ setting: "url" }],
					},
				},
				"demo",
				{ major: 1, minor: 5 },
			),
		).toEqual({
			ok: false,
			incompatible: true,
			problems: ["It needs SDK API 1.6; this hub has 1.5"],
		});
	});

	it("needs an API version, and refuses unknown fields", () => {
		expect(validateManifest({ skyhold: {} }).ok).toBe(false);
		expect(validateManifest({ name: "x" })).toEqual({
			ok: false,
			problems: ["package.json has no skyhold block"],
		});
		expect(problemsOf({ permissions: ["a.test"] })).not.toEqual([]);
	});

	it("refuses unknown capabilities, duplicates and plugin commands as requests", () => {
		expect(problemsOf({ provides: ["no.such"] })).toEqual([
			"skyhold.provides: no.such is not a known capability",
		]);
		expect(problemsOf({ queries: ["photos.list", "photos.list"] })).toEqual([
			"skyhold.queries has duplicates",
		]);
		expect(problemsOf({ commandRequests: ["plugin.other.x"] })).toEqual([
			"skyhold.commandRequests: plugin.other.x is a plugin command, not a core one",
		]);
		expect(problemsOf({ kinds: ["other"] })).not.toEqual([]);
		expect(problemsOf({ memory: { limitMb: 512, warnMb: 400 } })).toEqual([]);
		expect(problemsOf({ memory: { limitMb: 512, warnMb: 512 } })).toEqual([
			"skyhold.memory: warnMb must be below limitMb",
		]);
		expect(problemsOf({ memory: { warnMb: 100 } })).not.toEqual([]);
		// A host permission, not a command (ADR-019).
		expect(problemsOf({ commandRequests: ["media:unbounded"] })).toEqual([]);
		expect(problemsOf({ commandRequests: ["media:other"] })).not.toEqual([]);
	});

	it("checks each own command: its id, its listing in commands and its argument schema", () => {
		expect(
			problemsOf(
				{ commands: ["plugin.demo.do"], commandDecls: [decl] },
				"other",
			),
		).toEqual([
			"skyhold.commandDecls: plugin.demo.do is not plugin.other.<name>",
		]);
		expect(problemsOf({ commandDecls: [decl] }, "demo")).toEqual([
			"skyhold.commandDecls: plugin.demo.do is not in skyhold.commands",
		]);
		expect(
			problemsOf({
				commands: ["plugin.demo.do"],
				commandDecls: [{ ...decl, args: { type: "string" } }],
			}),
		).toEqual([
			"skyhold.commandDecls: plugin.demo.do args must be an object schema",
		]);
		expect(
			problemsOf({
				commands: ["plugin.demo.do"],
				commandDecls: [{ ...decl, args: { type: "object", format: "x" } }],
			})[0],
		).toMatch(/^skyhold\.commandDecls: plugin\.demo\.do args: /);
	});
});

describe("pairing codes", () => {
	const settings = {
		type: "object",
		additionalProperties: false,
		properties: {
			url: { type: "string" },
			fingerprint: { type: "string" },
		},
	};
	const pairing = {
		prefix: "service:",
		settings: ["url", "fingerprint"],
		key: "token",
	};

	it("fill in settings and a key that the plugin has", () => {
		expect(
			problemsOf({
				kinds: ["voice"],
				settings,
				credentials: ["token"],
				pairing,
			}),
		).toEqual([]);
		expect(
			problemsOf({
				settings,
				pairing: { ...pairing, settings: ["url", "url", "room"] },
			}),
		).toEqual([
			"skyhold.pairing.settings has duplicates",
			"skyhold.pairing: room is not one of its settings",
			"skyhold.pairing: token is not one of its credentials",
		]);
	});

	it("begin with a word and a colon, to be told from any other text", () => {
		for (const prefix of ["", ":", "service", "Service:", "https://"])
			expect(
				problemsOf({
					settings,
					credentials: ["token"],
					pairing: { ...pairing, prefix },
				}),
				prefix,
			).not.toEqual([]);
	});
});

describe("settings schemas", () => {
	const settings = {
		type: "object",
		additionalProperties: false,
		properties: {
			url: { type: "string" },
			refreshMinutes: {
				type: "integer",
				minimum: 1,
				maximum: 60,
				default: 15,
				"x-advanced": true,
			},
			station: { type: "string", "x-lookup": "stations" },
		},
	};

	it("accepts an object schema whose defaults match it, and checks settings against it", () => {
		expect(
			problemsOf({ settings, defaultSettings: { refreshMinutes: 30 } }),
		).toEqual([]);
		const r = check({ settings });
		if (!r.ok) throw new Error(r.problems.join());
		expect(
			settingsProblems(r.manifest, { refreshMinutes: 0, other: 1 }),
		).toEqual([
			"settings.refreshMinutes: must be at least 1",
			"settings.other: is not allowed",
		]);
		expect(settingsProblems(r.manifest, {})).toEqual([]);
		expect(settingsProblems({ apiVersion: API }, { any: 1 })).toEqual([]);
	});

	it("needs additionalProperties: false, supported keywords and matching defaults", () => {
		expect(
			problemsOf({ settings: { ...settings, additionalProperties: true } }),
		).toEqual([
			"skyhold.settings must be an object schema with properties and additionalProperties: false",
		]);
		expect(
			problemsOf({
				settings: { ...settings, properties: { a: { format: "uri" } } },
			})[0],
		).toMatch(/^skyhold\.settings: Unsupported JSON Schema keyword "format"/);
		expect(
			problemsOf({
				settings: {
					...settings,
					properties: { a: { type: "integer", default: "x" } },
				},
			}),
		).toEqual(["skyhold.settings.a: its default does not match its schema"]);
		expect(
			problemsOf({ settings, defaultSettings: { refreshMinutes: 99 } }),
		).toEqual(["skyhold.defaultSettings.refreshMinutes: must be at most 60"]);
		expect(
			problemsOf({
				settings: {
					...settings,
					properties: { a: { type: "string", "x-lookup": "Bad Kind" } },
				},
			}),
		).toEqual(["skyhold.settings.a: x-lookup must be a lookup kind"]);
	});

	it("knows what a text is chosen with, and where its choices come from", () => {
		const withOne = (a: object) =>
			problemsOf({
				settings: { ...settings, properties: { a: { type: "string", ...a } } },
			});
		for (const good of [
			{ "x-widget": "icon" },
			{ "x-widget": "app" },
			{ "x-widget": "choice", "x-lookup": "people" },
		])
			expect(withOne(good)).toEqual([]);
		expect(withOne({ "x-widget": "select" })).toEqual([
			"skyhold.settings.a: x-widget must be icon, app, choice",
		]);
		expect(withOne({ "x-widget": "choice" })).toEqual([
			"skyhold.settings.a: x-widget choice needs x-lookup",
		]);
	});

	it("lists further languages, not en-GB, once each", () => {
		expect(problemsOf({ locales: ["de-DE", "fr"] })).toEqual([]);
		expect(problemsOf({ locales: ["en-GB"] })).toEqual([
			"skyhold.locales: en-GB is the manifest's own text",
		]);
		expect(problemsOf({ locales: ["de", "de"] })).toEqual([
			"skyhold.locales has duplicates",
		]);
		expect(problemsOf({ locales: ["german"] })).not.toEqual([]);
	});
});

describe("the API version", () => {
	it("runs on this major version with at least the minor it needs", () => {
		const m = (major: number, minor: number): PluginManifest => ({
			apiVersion: { major, minor },
		});
		expect(apiVersionProblem(m(SDK_API_VERSION, 0))).toBeNull();
		expect(apiVersionProblem(m(SDK_API_VERSION, SDK_API_MINOR))).toBeNull();
		expect(apiVersionProblem(m(SDK_API_VERSION, SDK_API_MINOR + 1))).toBe(
			`It needs SDK API ${SDK_API_VERSION}.${SDK_API_MINOR + 1}; this hub has ${SDK_API_VERSION}.${SDK_API_MINOR}`,
		);
		expect(apiVersionProblem(m(2, 0), { major: 1, minor: 9 })).not.toBeNull();
	});
});

describe("hello within the manifest", () => {
	it("accepts claims within it, in any order and with fewer", () => {
		expect(
			helloProblems(full, {
				provides: [],
				commands: ["plugin.demo.do", "lists.add"],
				commandDecls: [
					{
						args: {
							properties: { item: { type: "string" } },
							additionalProperties: false,
							type: "object",
						},
						commandId: "plugin.demo.do",
					},
				],
				media: true,
			}),
		).toEqual([]);
	});

	it("names every claim outside it", () => {
		expect(
			helloProblems(full, {
				provides: ["photos", "presence"],
				queries: ["photos.get"],
				commands: ["entities.call"],
				kinds: ["cast-target"],
				commandDecls: [{ ...decl, requiresLocalConfirmation: false }],
				progress: true,
			}),
		).toEqual([
			"provides not in its manifest: presence",
			"kinds not in its manifest: cast-target",
			"queries not in its manifest: photos.get",
			"commands not in its manifest: entities.call",
			"commandDecls not as in its manifest: plugin.demo.do",
			"progress not in its manifest",
		]);
		expect(helloProblems({ apiVersion: API }, { media: true })).toEqual([
			"media not in its manifest",
		]);
	});

	it("for a plugin's own tests, also names what the manifest declares but the code does not claim", () => {
		expect(
			manifestMismatches(full, {
				provides: ["photos"],
				queries: ["photos.list"],
				commands: ["lists.add", "plugin.demo.do"],
				commandDecls: [decl],
				media: true,
			}),
		).toEqual([]);
		expect(manifestMismatches(full, { provides: [] })).toEqual([
			"provides in the manifest but not claimed: photos",
			"queries in the manifest but not claimed: photos.list",
			"commands in the manifest but not claimed: lists.add, plugin.demo.do",
			"commandDecls in the manifest but not claimed: plugin.demo.do",
			"media in the manifest but not claimed",
		]);
	});
});
