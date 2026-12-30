import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	createCore,
	settingsProblems,
	validateManifest,
	type PluginManifest,
} from "@skyhold/core";
import { parseJsonc, type HostConfig } from "../src/config";
import { describe, expect, it } from "vitest";
import {
	helloClaims,
	manifestMismatches,
	type PluginDefinition,
} from "../../../packages/sdk/src/index";
import {
	connectionUrlProblems,
	declarationsOf,
	readManifests,
} from "../src/plugin-manifest";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
/** The bundled code plugins: each parses its settings in `src/settings.ts`. */
const CODE_PLUGINS = [
	"home-assistant",
	"mealie",
	"immich",
	"jellyfin",
	"audiobookshelf",
	"music-assistant",
	"dlna",
	"uk-transit",
	"seneschal",
];
/** What a plugin cannot do without, which its pairing or a person gives it. */
const REQUIRED_SETTINGS: Record<string, Record<string, unknown>> = {
	dlna: {},
	seneschal: {
		url: "wss://seneschal.example:8765",
		fingerprint: Array(32).fill("A1").join(":"),
	},
};
const settingsParser = async (id: string) =>
	(
		(await import(
			pathToFileURL(join(root, "plugins", id, "src/settings.ts")).href
		)) as { parseSettings: (raw: Record<string, unknown>) => unknown }
	).parseSettings;
/** What a voice assistant may do here once an administrator grants it (ADR-047). */
const VOICE_COMMANDS = [
	"widget.open",
	"widget.close",
	"results.open",
	"recipe.step",
	"recipe.read",
	"layout.apply",
	"media.play",
	"media.pause",
	"media.stop",
	"media.next",
	"media.previous",
	"media.mute",
	"audio.volume",
	"timer.suggestion.accept",
	"timer.dismiss",
	"notify.silence",
];
/** Each code plugin's definition, made as its entry point makes it. */
const DEFINITIONS: Record<string, string> = {
	"home-assistant": "createHomeAssistantPlugin",
	mealie: "createMealiePlugin",
	immich: "createImmichPlugin",
	jellyfin: "createJellyfinPlugin",
	audiobookshelf: "createAudiobookshelfPlugin",
	"music-assistant": "createMusicAssistantPlugin",
	dlna: "createDlnaPlugin",
	"uk-transit": "createUkTransitPlugin",
	seneschal: "createSeneschalPlugin",
};
const manifestOf = (id: string): PluginManifest => {
	const r = validateManifest(
		JSON.parse(readFileSync(join(root, "plugins", id, "package.json"), "utf8")),
		id,
	);
	if (!r.ok) throw new Error(`${id}: ${r.problems.join("; ")}`);
	return r.manifest;
};
const parse = (skyhold: Record<string, unknown>) =>
	validateManifest({
		version: "1.0.0",
		skyhold: { apiVersion: { major: 1, minor: 0 }, ...skyhold },
	});
const manifest = (skyhold: Record<string, unknown>): PluginManifest => {
	const r = parse(skyhold);
	if (!r.ok) throw new Error(r.problems.join("; "));
	return r.manifest;
};

/**
 * Settings that use every setting each plugin's schema declares, valid for its parser: the schema
 * must accept them, and must declare nothing else (ADR-035).
 */
const FULL_SETTINGS: Record<string, Record<string, unknown>> = {
	"home-assistant": {
		url: "http://ha.test:8123",
		weather: "weather.home",
		calendars: [
			"calendar.family",
			{ entity: "calendar.school", name: "School" },
		],
		todo: [{ entity: "todo.shopping", name: "Shopping" }, "todo.chores"],
		presence: ["binary_sensor.kitchen_motion"],
		travel: [
			{
				name: "Work",
				entity: "sensor.to_work",
				usualEntity: "sensor.to_work_usual",
			},
		],
		transit: [
			"sensor.london_underground_victoria",
			{
				entity: "sensor.bus_29",
				name: "29",
				colour: "#ce312d",
				source: "generic",
				states: { "On time": "good", Late: "minor-delays" },
			},
		],
		entities: {
			include: ["switch", "light.porch"],
			exclude: ["light.attic"],
			access: { lock: "confirm", "light.porch": "allowed" },
			pin: ["lock"],
		},
		cameras: ["camera.drive"],
		doorbells: [
			{
				entity: "event.doorbell",
				key: "front-door",
				title: "Front door",
				cameras: ["camera.door"],
			},
		],
		calendarDays: 30,
		calendarPastDays: 7,
	},
	mealie: {
		url: "http://mealie.test",
		recipesFrom: "household",
		lists: ["Weekly shop"],
		textDurations: false,
		imageCacheMb: 100,
		refreshMinutes: 30,
	},
	immich: {
		url: "http://immich.test",
		withPartners: true,
		sharedAlbums: false,
		imageCacheMb: 800,
		refreshMinutes: 120,
	},
	jellyfin: {
		url: "http://jellyfin.test",
		presentation: "kids",
		channels: ["abc-123"],
		search: true,
		music: false,
		maxBitrateMbps: 20,
		maxHeight: 720,
		audioLanguage: "en",
		subtitleLanguage: "en-GB",
		imageCacheMb: 500,
		queryTimeoutSec: 6,
		backgroundTimeoutSec: 120,
		deviceId: "0123456789abcdef",
		deviceName: "Kitchen hub",
	},
	audiobookshelf: {
		url: "http://abs.test",
		widgetName: "Stories",
		child: true,
		defaultRate: 1.25,
		coverCacheMb: 300,
		refreshMinutes: 30,
		queryTimeoutSec: 5,
		deviceName: "Kitchen hub",
	},
	"music-assistant": {
		url: "http://ma.test",
		allowedPlayers: ["media_player.kitchen"],
		hubPlayer: "media_player.hub",
		roomPlayer: "media_player.kitchen",
		maxVolume: { "media_player.kitchen": 60 },
		artCacheMb: 100,
	},
	dlna: {
		name: "Kitchen hub",
		askNewSenders: true,
		videoCasts: "ask",
		senderSubnets: ["192.168.2.0/24"],
		onlyAddresses: ["192.168.1.20"],
		interfaces: ["eth0"],
		port: 49500,
		announceSeconds: 900,
	},
	"uk-transit": {
		lines: [
			"victoria",
			{ id: "nr:SW", name: "South Western", colour: "#24398c" },
		],
		allCompanies: true,
		boards: [
			{
				id: "home",
				name: "Home",
				station: "nr:WAT",
				platforms: ["1", 2],
				callingAt: "WOK",
				unknownPlatform: "show",
				walkMinutes: 10,
			},
			{
				id: "tube",
				station: "tfl:940GZZLUVIC",
				direction: "northbound",
				lines: ["victoria"],
			},
		],
		railBoardUrl:
			"https://api1.raildata.org.uk/1010-live-departure-board/LDBWS",
		serviceIndicatorUrl:
			"https://api1.raildata.org.uk/1010-service-indicators/serviceindicators.xml",
		incidentsUrl:
			"https://api1.raildata.org.uk/1010-knowledgebase-incidents/incidents",
		stationsUrl:
			"https://api1.raildata.org.uk/1010-knowledgebase-stations/stations",
	},
	seneschal: {
		...REQUIRED_SETTINGS.seneschal,
		people: [{ app: "web-youtube-sam", person: "3f2c" }],
	},
};

describe("settings schemas (ADR-035)", () => {
	it.each(Object.keys(FULL_SETTINGS))(
		"%s: accepts settings that use every setting, as its parser does",
		async (id) => {
			const manifest = manifestOf(id);
			const settings = FULL_SETTINGS[id]!;
			expect(Object.keys(manifest.settings?.properties ?? {}).sort()).toEqual(
				Object.keys(settings).sort(),
			);
			expect(settingsProblems(manifest, settings)).toEqual([]);
			const parseSettings = await settingsParser(id);
			expect(() => parseSettings(settings)).not.toThrow();
		},
	);

	it("refuses settings a plugin does not know, or with the wrong shape", () => {
		const mealie = manifestOf("mealie");
		expect(
			settingsProblems(mealie, { url: "http://m.test", list: [] }),
		).toEqual(["settings.list: is not allowed"]);
		expect(settingsProblems(mealie, { refreshMinutes: 0 })).toEqual([
			"settings.refreshMinutes: must be at least 1",
		]);
		expect(settingsProblems(undefined, { anything: 1 })).toEqual([]);
	});

	it("accepts the example configuration's settings", () => {
		const config = parseJsonc(
			readFileSync(
				join(root, "apps/shell/deploy/config.example.jsonc"),
				"utf8",
			),
		) as HostConfig;
		for (const p of config.plugins ?? [])
			expect(
				settingsProblems(manifestOf(p.plugin), p.settings),
				p.instanceId,
			).toEqual([]);
	});
});

describe("bundled plugin manifests", () => {
	it.each([...Object.keys(DEFINITIONS), "youtube"])(
		"%s: its manifest is valid",
		(id) => {
			expect(() => manifestOf(id)).not.toThrow();
		},
	);

	it.each(Object.keys(DEFINITIONS))(
		"%s: its manifest declares exactly what its hello claims (ADR-035)",
		async (id) => {
			const module = (await import(
				pathToFileURL(join(root, "plugins", id, "src/plugin.ts")).href
			)) as Record<string, () => PluginDefinition>;
			const definition = module[DEFINITIONS[id]!]!();
			expect(
				manifestMismatches(manifestOf(id), helloClaims(definition)),
			).toEqual([]);
			const pkg = JSON.parse(
				readFileSync(join(root, "plugins", id, "package.json"), "utf8"),
			) as { version: string };
			expect(definition.version).toBe(pkg.version);
		},
	);

	it.each(CODE_PLUGINS)(
		"%s: its default settings are what it assumes when they are left out",
		async (id) => {
			const manifest = manifestOf(id);
			expect(manifest.credentials).toBeDefined();
			expect(manifest.defaultSettings).toBeDefined();
			const parseSettings = await settingsParser(id);
			const needed = REQUIRED_SETTINGS[id] ?? { url: "http://service.test" };
			expect(parseSettings({ ...needed, ...manifest.defaultSettings })).toEqual(
				parseSettings(needed),
			);
		},
	);

	it("lists a declarative plugin's declarations, and which offer a mobile site", () => {
		const decl = (key: string, name: string, more = {}) => ({
			key,
			name,
			startUrl: "https://a.test/",
			scope: { kind: "domain", host: "a.test" },
			...more,
		});
		expect(
			declarationsOf(
				manifest({
					webWidgets: [
						decl("site", "Site", { mobileSite: true }),
						decl("kids", "Kids"),
					],
				}),
			),
		).toEqual([
			{ key: "site", name: "Site", mobileSite: true },
			{ key: "kids", name: "Kids" },
		]);
		expect(declarationsOf(undefined)).toEqual([]);
		expect(parse({ webWidgets: [decl("Bad Key", "x")] }).ok).toBe(false);
	});

	it("says what each bundled plugin adds, and where each one with a key gets it", () => {
		for (const id of [...CODE_PLUGINS, "youtube"]) {
			const m = manifestOf(id);
			expect(m.purpose, id).toBeTruthy();
			if (m.credentials?.length) expect(m.help?.text, id).toBeTruthy();
			if (m.help?.url) expect(m.help.url, id).toMatch(/^https:\/\//);
		}
		expect(manifest({ purpose: "x", help: { text: "Ask" } })).toMatchObject({
			purpose: "x",
			help: { text: "Ask" },
		});
		expect(
			parse({ help: { text: "Ask", url: "javascript:alert(1)" } }).ok,
		).toBe(false);
	});

	it("requests the grants each plugin's code needs, and no others", () => {
		// Requests are not part of hello, so the claims test cannot see them: a plugin that calls
		// `ctx.invoke` (or needs a host permission) must request it here.
		const requests = Object.fromEntries(
			[...Object.keys(DEFINITIONS), "youtube"].map((id) => [
				id,
				manifestOf(id).commandRequests ?? [],
			]),
		);
		expect(requests).toEqual({
			// The doorbell raises an interrupt (docs/plugins/home-assistant.md).
			"home-assistant": ["notify.raise:interrupt"],
			mealie: [],
			immich: [],
			// Transcodes and live TV are unbounded media (ADR-019).
			jellyfin: ["media:unbounded"],
			audiobookshelf: [],
			"music-assistant": [],
			dlna: [],
			"uk-transit": [],
			// What people may ask for by voice (ADR-047): each is off until it is granted.
			seneschal: VOICE_COMMANDS,
			youtube: [],
		});
	});

	it("requests for voice exactly what the core opens to it (ADR-047)", () => {
		const table = createCore({ logSink: () => {} }).commands.exposureTable();
		const open = Object.keys(table).filter((id) =>
			table[id]!.includes("voice"),
		);
		expect([...VOICE_COMMANDS].sort()).toEqual(open.sort());
	});

	it("has plain words for what an administrator allows a voice assistant", () => {
		const path = join(root, "apps/admin/locales/en-GB/admin.json");
		const { config } = JSON.parse(readFileSync(path, "utf8")) as {
			config: { grantWords: Record<string, string> };
		};
		for (const id of VOICE_COMMANDS)
			expect(config.grantWords[id.replaceAll(".", "-")], id).toBeTruthy();
	});

	it("declares the hosts each plugin contacts (ADR-035)", () => {
		const network = Object.fromEntries(
			Object.keys(DEFINITIONS).map((id) => [id, manifestOf(id).network]),
		);
		expect(network).toEqual({
			"home-assistant": [{ setting: "url" }],
			mealie: [{ setting: "url" }],
			immich: [{ setting: "url" }],
			jellyfin: [{ setting: "url" }],
			audiobookshelf: [{ setting: "url" }],
			"music-assistant": [{ setting: "url" }],
			// Discovers and answers devices on the LAN, and plays whatever URL a sender gives it.
			dlna: ["lan", "*"],
			"uk-transit": ["api.tfl.gov.uk", "api1.raildata.org.uk"],
			seneschal: [{ setting: "url" }],
		});
	});

	it.each(Object.keys(DEFINITIONS))(
		"%s: reaches the network only through the SDK's checked helpers (ADR-035)",
		(id) => {
			const dir = join(root, "plugins", id, "src");
			const raw: string[] = [];
			for (const file of readdirSync(dir, { recursive: true }) as string[]) {
				if (!file.endsWith(".ts")) continue;
				const code = readFileSync(join(dir, file), "utf8")
					// Comments may mention the raw APIs.
					.replace(/\/\*[\s\S]*?\*\//g, "")
					.replace(/(^|[^:])\/\/.*$/gm, "$1");
				const checks: Array<[RegExp, string]> = [
					[/(?<![\w.])fetch\(/, "fetch("],
					[
						/(?:\?\?|[=(,])\s*fetch\s*[,)]|(?:\?\?|=)\s*fetch;/,
						"fetch as a default",
					],
					[/new WebSocket\(/, "new WebSocket("],
					[/from "node:https?"/, "node:http or node:https"],
					[/from "node:net"/, "node:net"],
					[/from "node:tls"/, "node:tls"],
					[/from "node:dgram"/, "node:dgram"],
				];
				for (const [pattern, what] of checks)
					if (pattern.test(code)) raw.push(`${file}: ${what}`);
			}
			// DLNA serves its own HTTP (an incoming server, type imports) and checks addresses with
			// node:net, and SSDP needs UDP multicast, which only `lan` allows.
			const allowed: Record<string, string[]> = {
				dlna: [
					"access.ts: node:net",
					"fetcher.ts: node:http or node:https",
					"fetcher.ts: node:net",
					"http.ts: node:http or node:https",
					"plugin.ts: node:http or node:https",
					"ssdp.ts: node:dgram",
				],
			};
			expect(raw.sort()).toEqual(allowed[id] ?? []);
			if (raw.some((r) => r.endsWith("node:dgram")))
				expect(manifestOf(id).network).toContain("lan");
		},
	);

	it("declares the memory each code plugin expects to need (ADR-035)", () => {
		// Starting figures with headroom; the hourly peaks in the hub's log are for tuning them.
		expect(
			Object.fromEntries(
				Object.keys(DEFINITIONS).map((id) => [id, manifestOf(id).memory]),
			),
		).toEqual({
			"home-assistant": { limitMb: 512 },
			mealie: { limitMb: 512 },
			immich: { limitMb: 1024 },
			jellyfin: { limitMb: 1024 },
			audiobookshelf: { limitMb: 1024 },
			"music-assistant": { limitMb: 1024 },
			dlna: { limitMb: 1024 },
			"uk-transit": { limitMb: 768 },
			seneschal: { limitMb: 512 },
		});
	});

	it("marks Jellyfin experimental, and no other bundled plugin", () => {
		expect(manifestOf("jellyfin").experimental).toBe(true);
		for (const id of CODE_PLUGINS.filter((x) => x !== "jellyfin"))
			expect(manifestOf(id).experimental).toBeUndefined();
		expect(manifestOf("youtube").experimental).toBeUndefined();
		expect(parse({ experimental: "yes" }).ok).toBe(false);
	});

	it("matches UK Transit's URLs to their keys, each with the Rail Data Marketplace origin", () => {
		const m = manifestOf("uk-transit");
		expect(m.connections?.map((c) => [c.id, c.key, c.url, c.origin])).toEqual([
			["rail-board", "railKey", "railBoardUrl", "https://api1.raildata.org.uk"],
			[
				"service-indicator",
				"serviceIndicatorKey",
				"serviceIndicatorUrl",
				"https://api1.raildata.org.uk",
			],
			[
				"incidents",
				"incidentsKey",
				"incidentsUrl",
				"https://api1.raildata.org.uk",
			],
			[
				"stations",
				"stationsKey",
				"stationsUrl",
				"https://api1.raildata.org.uk",
			],
			["tfl", "tflKey", undefined, undefined],
		]);
		// Each connection's key is one the plugin reads, and each says what it adds and where its
		// key comes from.
		for (const c of m.connections!) {
			expect(m.credentials).toContain(c.key);
			expect(c.purpose).toBeTruthy();
			expect(c.help?.url).toMatch(/^https:\/\//);
		}
	});

	it("refuses a connection list with any malformed or repeated entry", () => {
		const ok = {
			id: "a",
			name: "A",
			key: "aKey",
			url: "aUrl",
			origin: "https://a.test",
		};
		const valid = (connections: unknown) => parse({ connections }).ok;
		expect(valid([ok])).toBe(true);
		expect(valid([{ ...ok, origin: "http://a.test" }])).toBe(false);
		expect(valid([{ ...ok, origin: "https://a.test/path" }])).toBe(false);
		expect(valid([{ ...ok, origin: undefined }])).toBe(false);
		expect(valid([ok, { ...ok, id: "b", url: "bUrl" }])).toBe(false);
		expect(valid([])).toBe(false);
		const help = { url: "https://a.test/keys", text: "Sign up" };
		expect(valid([{ ...ok, purpose: "Boards", help }])).toBe(true);
		expect(valid([{ ...ok, help: { ...help, url: "http://a.test" } }])).toBe(
			false,
		);
	});

	it("refuses a connection URL with another origin or a user name", () => {
		const m = manifest({
			connections: [
				{
					id: "a",
					name: "A",
					key: "k",
					url: "aUrl",
					origin: "https://a.test",
				},
			],
		});
		expect(connectionUrlProblems(m, {})).toEqual([]);
		expect(connectionUrlProblems(m, { aUrl: "https://a.test/v1" })).toEqual([]);
		for (const aUrl of [
			"https://b.test/v1",
			"https://a.test.b.test/",
			"http://a.test/",
			"https://u:p@a.test/",
			"not a url",
			42,
		])
			expect(connectionUrlProblems(m, { aUrl })).toHaveLength(1);
		expect(connectionUrlProblems(undefined, { aUrl: "x" })).toEqual([]);
	});

	it("refuses a missing or malformed block, a bad key name and a URL in the defaults", () => {
		expect(validateManifest({})).toEqual({
			ok: false,
			problems: ["package.json has no skyhold block"],
		});
		expect(validateManifest({ skyhold: "x" }).ok).toBe(false);
		// The API version is required.
		expect(
			validateManifest({ version: "1.0.0", skyhold: { credentials: [] } }).ok,
		).toBe(false);
		expect(parse({ credentials: ["ok", "1bad"] }).ok).toBe(false);
		expect(parse({ defaultSettings: [] }).ok).toBe(false);
		expect(parse({ defaultSettings: { url: "http://x" } })).toEqual({
			ok: false,
			problems: ["skyhold.defaultSettings must not hold a url"],
		});
		// An unknown field is refused, so a misspelt one is not silently ignored.
		expect(parse({ provide: ["photos"] }).ok).toBe(false);
	});

	it("reads each plugin's package.json beside its entry, and says why one cannot be read", () => {
		const files: Record<string, string> = {
			"/p/a/package.json": JSON.stringify({
				version: "1.0.0",
				skyhold: {
					apiVersion: { major: 1, minor: 0 },
					credentials: ["token"],
					defaultSettings: { n: 1 },
				},
			}),
		};
		const read = (p: string) => {
			const f = files[p];
			if (f === undefined) throw new Error("ENOENT");
			return f;
		};
		const out = readManifests(
			{ a: "/p/a/dist/plugin.mjs", b: "/p/b/dist/plugin.mjs" },
			read,
		);
		expect(out.a).toEqual({
			ok: true,
			manifest: {
				apiVersion: { major: 1, minor: 0 },
				credentials: ["token"],
				defaultSettings: { n: 1 },
			},
			version: "1.0.0",
		});
		expect(out.b).toEqual({
			ok: false,
			problems: ["package.json could not be read: ENOENT"],
		});
	});

	it("reads each listed language's messages beside the manifest, and refuses one missing", () => {
		const pkg = (locales: string[]) =>
			JSON.stringify({
				version: "1.0.0",
				skyhold: { apiVersion: { major: 1, minor: 0 }, locales },
			});
		const files: Record<string, string> = {
			"/p/a/package.json": pkg(["de-DE"]),
			"/p/a/locales/de-DE/plugin.json": JSON.stringify({ purpose: "Rezepte" }),
			"/p/b/package.json": pkg(["fr"]),
			"/p/c/package.json": pkg([]),
		};
		const read = (p: string) => {
			const f = files[p];
			if (f === undefined) throw new Error("ENOENT");
			return f;
		};
		const out = readManifests(
			{
				a: "/p/a/dist/plugin.mjs",
				b: "/p/b/dist/plugin.mjs",
				c: "/p/c/dist/plugin.mjs",
			},
			read,
		);
		expect(out.a).toMatchObject({
			ok: true,
			messages: { "de-DE": { purpose: "Rezepte" } },
		});
		expect(out.b).toEqual({
			ok: false,
			problems: ["locales/fr/plugin.json could not be read: ENOENT"],
		});
		expect(out.c).toMatchObject({ ok: true });
		expect(out.c).not.toHaveProperty("messages");
	});

	it.each([...Object.keys(DEFINITIONS), "youtube"])(
		"%s: lists exactly the languages it has message files for",
		(id) => {
			const dir = join(root, "plugins", id, "locales");
			// A plugin with words that its manifest has no place for keeps their English here too.
			const files = (existsSync(dir) ? readdirSync(dir) : [])
				.filter((locale) => locale !== "en-GB")
				.sort();
			expect(files).toEqual([...(manifestOf(id).locales ?? [])].sort());
		},
	);
});
