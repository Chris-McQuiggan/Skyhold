import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { logText, type JsonSchema } from "@skyhold/core";
import {
	configProblems,
	fallbackFor,
	HOST_CONFIG_SCHEMA,
	loadHostConfig,
	parseJsonc,
} from "../src/config";
import { durationMs, durationText } from "../src/notification-timeouts";

const file = (content: string) => {
	const path = join(mkdtempSync(join(tmpdir(), "sky-config-")), "config.json");
	writeFileSync(path, content);
	return path;
};

describe("MQTT topics", () => {
	const mqtt = (extra: object) => ({ mqtt: { url: "mqtt://b", ...extra } });

	it("accepts a base topic and a discovery prefix", () => {
		const config = mqtt({ baseTopic: "home/hubs", discoveryPrefix: "ha" });
		expect(configProblems(config)).toEqual([]);
		expect(loadHostConfig(file(JSON.stringify(config)), {}).config).toEqual(
			config,
		);
	});

	it("refuses wildcards and overlapping trees", () => {
		for (const bad of [
			{ baseTopic: "a/#" },
			{ discoveryPrefix: "+" },
			{ baseTopic: "homeassistant" },
			{ baseTopic: "hubs", discoveryPrefix: "hubs/ha" },
		]) {
			expect(configProblems(mqtt(bad))).not.toEqual([]);
			expect(
				loadHostConfig(file(JSON.stringify(mqtt(bad))), {}).problem,
			).toBeDefined();
		}
	});
});

describe("host configuration", () => {
	it("defaults when there is no file", () => {
		expect(loadHostConfig("/nonexistent/config.json", {})).toEqual({
			config: {},
		});
	});

	it("reads MQTT options, with the environment taking precedence", () => {
		const path = file(
			JSON.stringify({
				mqtt: { url: "mqtt://broker:1883", alarmAllowlist: ["homeassistant"] },
			}),
		);
		const { config } = loadHostConfig(path, {
			SKYHOLD_MQTT_URL: "mqtts://other:8883",
		});
		expect(config.mqtt).toEqual({
			url: "mqtts://other:8883",
			alarmAllowlist: ["homeassistant"],
		});
	});

	it("ignores a file that cannot be read as an object, and says every setting uses its default", () => {
		for (const bad of ["{nope", "[1]", "null"]) {
			const loaded = loadHostConfig(file(bad), {});
			expect(loaded.config).toEqual({});
			expect(loaded.problem).toMatch(
				/^config\.jsonc is not (valid JSON or JSONC|a JSON object), so every setting uses its default$/,
			);
		}
	});

	it("ignores a password put in the file, and keeps the rest of the section", () => {
		const withPassword = loadHostConfig(
			file(JSON.stringify({ mqtt: { url: "mqtt://b", password: "x" } })),
			{},
		);
		expect(withPassword.config).toEqual({ mqtt: { url: "mqtt://b" } });
		expect(withPassword.problem).toBe(
			"config.jsonc: mqtt.password is not a known setting: ignored",
		);
	});
});

describe("secrets put where a variable name belongs", () => {
	it("says which field holds a value, without repeating it", () => {
		const secret = "eyJhbGciOiJIUzI1NiJ9.not-a-real-token";
		const path = file(
			JSON.stringify({
				plugins: [
					{
						instanceId: "ha",
						plugin: "home-assistant",
						credentialsFromEnv: { token: secret },
						settingsFromEnv: { url: "http://ha.local:8123" },
					},
				],
			}),
		);
		const { config, problem } = loadHostConfig(path, {});
		expect(config.plugins).toEqual([]);
		expect(problem).toContain(
			"plugins[0] (ha) settingsFromEnv.url holds a value where the name",
		);
		expect(problem).toContain("credentialsFromEnv.token holds a value");
		expect(problem).toContain("plugin instance ha is off until this is fixed");
		expect(problem).toContain("HA_TOKEN");
		expect(problem).not.toContain(secret);
		expect(problem).not.toContain("ha.local");
	});
});

describe("JSONC host configuration", () => {
	it("allows comments and trailing commas, and keeps // inside strings", () => {
		expect(
			parseJsonc(`{
				// a line comment
				"url": "http://hub/a//b", /* a block
				comment */ "list": [1, 2,],
				"text": "a, ] and /* not a comment */",
			}`),
		).toEqual({
			url: "http://hub/a//b",
			list: [1, 2],
			text: "a, ] and /* not a comment */",
		});
	});

	it("keeps escaped quotes inside strings", () => {
		expect(parseJsonc(`{ "q": "say \\"hi\\" // still text" }`)).toEqual({
			q: 'say "hi" // still text',
		});
	});

	it("rejects an unterminated block comment and other invalid input", () => {
		expect(() => parseJsonc("{ /* open ")).toThrow();
		expect(() => parseJsonc("{ nope }")).toThrow();
	});

	it("names the file in its problems", () => {
		const dir = mkdtempSync(join(tmpdir(), "sky-config-"));
		const path = join(dir, "config.jsonc");
		writeFileSync(path, "{ // comment\n nope }");
		expect(loadHostConfig(path, {}).problem).toMatch(
			/^config\.jsonc is not valid JSON/,
		);
	});
});

describe("a config with mistakes still applies what it can", () => {
	const load = (config: object, env: NodeJS.ProcessEnv = {}) =>
		loadHostConfig(file(JSON.stringify(config)), env);
	const immich = {
		instanceId: "immich",
		plugin: "immich",
		settingsFromEnv: { url: "IMMICH_URL" },
		credentialsFromEnv: { apiKey: "IMMICH_API_KEY" },
	};

	it("turns the admin remote off for an invalid admin section, and starts the plugins", () => {
		const secret = "hunter2-not-real";
		const { config, problem } = load({
			admin: { enabled: true, initialPasswordFromEnv: secret },
			plugins: [immich],
		});
		expect(config.plugins).toEqual([immich]);
		expect(config.admin).toEqual({ enabled: false });
		expect(problem).toBe(
			"config.jsonc: admin.initialPasswordFromEnv holds a value where the name of an environment variable belongs (for example SKYHOLD_ADMIN_PASSWORD); put the value in that variable: the admin remote is off until this is fixed",
		);
		expect(problem).not.toContain(secret);
	});

	it("keeps the admin remote off for any admin mistake, never falling back to its defaults", () => {
		for (const admin of [
			"on",
			{ enabled: "no" },
			{ enabled: false, port: 80 },
			{ proxy: { trusted: ["not-an-address"], publicOrigin: "https://hub" } },
			{ allowFrom: ["8.8.8.0/24"] },
		]) {
			const { config, problem } = load({ admin, webViews: 2 });
			expect(config).toEqual({ admin: { enabled: false }, webViews: 2 });
			expect(problem).toMatch(/the admin remote is off until this is fixed$/);
		}
	});

	it("falls back a setting at a time, saying what it uses instead", () => {
		const { config, problem } = load({
			webViews: "four",
			bogus: true,
			displayPower: { dimBrightness: 500, offAfterMinutes: 10 },
			notifications: { timeouts: { info: "9x", notice: "2m" } },
			wifi: { ssid: "Guest", security: "wep" },
			plugins: [immich],
		});
		expect(config).toEqual({
			displayPower: { offAfterMinutes: 10 },
			notifications: { timeouts: { notice: "2m" } },
			wifi: { ssid: "Guest" },
			plugins: [immich],
		});
		for (const part of [
			"webViews must be a whole number: using 3",
			"bogus is not a known setting: ignored",
			"displayPower.dimBrightness must be at most 99: using 30",
			"notifications.timeouts.info is not one of the allowed kinds of value: using 5s",
			'wifi.security must be one of "wpa" or "open": using wpa',
		])
			expect(problem).toContain(part);
	});

	it("drops a section with a bad required setting, and the environment still applies", () => {
		const bad = { mqtt: { url: "http://broker", username: "hub" } };
		expect(load(bad).config).toEqual({});
		expect(load(bad).problem).toBe(
			"config.jsonc: mqtt.url must match ^(mqtts?|wss?)://: MQTT is off until this is fixed",
		);
		expect(load(bad, { SKYHOLD_MQTT_URL: "mqtt://b" }).config).toEqual({
			mqtt: { url: "mqtt://b" },
		});
		expect(load({ wifi: { security: "open" } }).problem).toMatch(
			/^config\.jsonc: wifi\.ssid is missing: the guest Wi-Fi code is off until this is fixed$/,
		);
	});

	it("resets settings checked together, keeping the rest of their section", () => {
		const { config, problem } = load({
			mqtt: { url: "mqtt://b", baseTopic: "hubs", discoveryPrefix: "hubs/ha" },
			notifications: { timeouts: { info: "48h" } },
		});
		expect(config).toEqual({ mqtt: { url: "mqtt://b" }, notifications: {} });
		expect(problem).toContain(
			"mqtt has a base topic and a discovery prefix that are the same or one inside the other: using skyhold and homeassistant",
		);
		expect(problem).toContain(
			"notifications.timeouts is longer than 24 hours for info: using info 5s, notice 5m, alarm 10m and interrupt 10m",
		);
	});

	it("starts every plugin instance except the broken ones", () => {
		const { config, problem } = load({
			plugins: [
				immich,
				{ instanceId: "mealie", plugin: "mealie", enabled: "yes" },
				{ ...immich },
				{ instanceId: "Bad Id", plugin: "x" },
			],
		});
		expect(config.plugins).toEqual([immich]);
		expect(problem).toContain(
			"plugins[1] (mealie) enabled must be true or false: plugin instance mealie is off until this is fixed",
		);
		expect(problem).toContain(
			"plugins[2] (immich) reuses the instance id immich: plugin instance immich is off until this is fixed",
		);
		// An invalid instance id is not repeated as its label.
		expect(problem).toContain("plugins[3] instanceId must match");
		expect(load({ plugins: {} }).problem).toBe(
			"config.jsonc: plugins is not a list: every plugin instance is off until this is fixed",
		);
	});

	it("builds each fallback from the defaults and the section's state", () => {
		const f = (path: string) => logText([fallbackFor(path.split("."))]);
		// A value: `using <default>`, as config.jsonc would write it.
		expect(f("webViews")).toBe("using 3");
		expect(f("experimental")).toBe("using false");
		expect(f("displayPower.activity")).toBe("using presence and touch");
		expect(f("displayPower.wakeGuardSeconds")).toBe("using 2.5");
		expect(f("mqtt.alarmAllowlist")).toBe("using none");
		expect(f("updates.quietHour")).toBe("using none");
		expect(f("notifications.timeouts")).toBe(
			"using info 5s, notice 5m, alarm 10m and interrupt 10m",
		);
		// A section: off when it cannot run without what failed, otherwise on its defaults.
		expect(f("mqtt")).toBe("MQTT is off until this is fixed");
		expect(f("wifi")).toBe("the guest Wi-Fi code is off until this is fixed");
		expect(f("displayPower")).toBe("display power is on its defaults");
		// The few behaviours that are not one value.
		expect(f("displayPower.offAfterMinutes")).toBe(
			"using 5 minutes with a presence detector and 20 minutes with touch alone",
		);
		expect(f("displayPower.dimAfterMinutes")).toBe(
			"using 4 minutes with a presence detector and 19 minutes with touch alone",
		);
		expect(f("bogus")).toBe("ignored");
	});

	it("writes durations in the largest whole unit", () => {
		expect(durationText(5_000)).toBe("5s");
		expect(durationText(90_000)).toBe("90s");
		expect(durationText(600_000)).toBe("10m");
		expect(durationText(2 * 3_600_000)).toBe("2h");
		expect(durationText(null)).toBe("false");
		expect(durationMs(durationText(600_000))).toBe(600_000);
	});

	it("has a real fallback for every setting outside admin and plugins", () => {
		const paths: string[][] = [];
		const walk = (s: JsonSchema, at: string[]) => {
			for (const [k, v] of Object.entries(
				(s.properties ?? {}) as Record<string, JsonSchema>,
			)) {
				if (!at.length && (k === "admin" || k === "plugins")) continue;
				paths.push([...at, k]);
				walk(v, [...at, k]);
			}
		};
		walk(HOST_CONFIG_SCHEMA, []);
		expect(paths.length).toBeGreaterThan(30);
		// Every name and value a fallback prints is in the locale file.
		expect(
			paths.filter((p) => logText([fallbackFor(p)]).includes("problems.")),
		).toEqual([]);
		expect(
			paths
				.filter((p) =>
					["fallback.default", "fallback.ignored"]
						.map((k) => `problems.config.${k}`)
						.includes(fallbackFor(p).key),
				)
				.map((p) => p.join(".")),
		).toEqual([]);
	});
});
