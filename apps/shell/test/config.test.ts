import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { configProblems, loadHostConfig, parseJsonc } from "../src/config";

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

	it("ignores an invalid file and says why, and refuses passwords in it", () => {
		expect(loadHostConfig(file("{nope"), {}).problem).toMatch(/not valid JSON/);
		const withPassword = loadHostConfig(
			file(JSON.stringify({ mqtt: { url: "mqtt://b", password: "x" } })),
			{},
		);
		expect(withPassword.config).toEqual({});
		expect(withPassword.problem).toMatch(/password is not allowed/);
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
		expect(config.plugins).toBeUndefined();
		expect(problem).toContain(
			"plugins[0].credentialsFromEnv.token holds a value",
		);
		expect(problem).toContain("plugins[0].settingsFromEnv.url holds a value");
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
		expect(loadHostConfig(path, {}).problem).toMatch(/^config\.jsonc ignored/);
	});
});
