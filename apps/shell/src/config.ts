/**
 * Host configuration: `config.jsonc` in the app data directory, for settings
 * that are not edited on the display (design 7). JSONC is JSON with `//` and block comments and
 * trailing commas, so the file can document itself. It never holds credentials: secrets come from
 * the credential store (ADR-014) or the environment (ADR-028). Environment variables override
 * the file. A missing file means defaults; an invalid file is reported and ignored, never fatal.
 */
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
	topicProblem,
	TOPIC_PREFIX_PATTERN,
	validate,
	type JsonSchema,
} from "@skyhold/core";
import { ADMIN_SCHEMA, adminProblems } from "./admin/config";
import type { HostConfig } from "./config-types";
import { DISPLAY_POWER_SCHEMA } from "./display-power";
import {
	NOTIFICATIONS_SCHEMA,
	notificationTimeoutsProblem,
} from "./notification-timeouts";

export type { HostConfig };

export const DEFAULT_UPDATE_REPOSITORY = "Chris-McQuiggan/Skyhold";

export const HOST_CONFIG_SCHEMA: JsonSchema = {
	type: "object",
	additionalProperties: false,
	properties: {
		instanceId: { type: "string", pattern: "^[A-Za-z0-9_-]{1,64}$" },
		experimental: { type: "boolean" },
		pluginMemoryWarnPercent: { type: "integer", minimum: 10, maximum: 100 },
		admin: ADMIN_SCHEMA,
		updates: {
			type: "object",
			additionalProperties: false,
			properties: {
				repository: {
					type: "string",
					pattern: "^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$",
				},
				check: { type: "boolean" },
				quietHour: {
					anyOf: [
						{ type: "null" },
						{ type: "integer", minimum: 0, maximum: 23 },
					],
				},
			},
		},
		displayPower: DISPLAY_POWER_SCHEMA,
		notifications: NOTIFICATIONS_SCHEMA,
		wifi: {
			type: "object",
			additionalProperties: false,
			required: ["ssid"],
			properties: {
				ssid: { type: "string", minLength: 1, maxLength: 32 },
				security: { type: "string", enum: ["wpa", "open"] },
				hidden: { type: "boolean" },
			},
		},
		credentials: {
			type: "object",
			additionalProperties: false,
			properties: { allowPlaintext: { type: "boolean" } },
		},
		webViews: { type: "integer", minimum: 1, maximum: 8 },
		mqtt: {
			type: "object",
			additionalProperties: false,
			required: ["url"],
			properties: {
				url: { type: "string", pattern: "^(mqtts?|wss?)://" },
				username: { type: "string", maxLength: 128 },
				alarmAllowlist: {
					type: "array",
					maxItems: 32,
					items: { type: "string", pattern: "^[A-Za-z0-9_.-]{1,64}$" },
				},
				allowUnidentifiedAlarms: { type: "boolean" },
				homeAssistantDiscovery: { type: "boolean" },
				baseTopic: { type: "string", pattern: TOPIC_PREFIX_PATTERN },
				discoveryPrefix: { type: "string", pattern: TOPIC_PREFIX_PATTERN },
			},
		},
		plugins: {
			type: "array",
			maxItems: 32,
			items: {
				type: "object",
				additionalProperties: false,
				required: ["instanceId", "plugin"],
				properties: {
					instanceId: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,63}$" },
					plugin: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,63}$" },
					settings: { type: "object" },
					settingsFromEnv: {
						type: "object",
						additionalProperties: {
							type: "string",
							pattern: "^[A-Z][A-Z0-9_]{0,63}$",
						},
					},
					credentialsFromEnv: {
						type: "object",
						additionalProperties: {
							type: "string",
							pattern: "^[A-Z][A-Z0-9_]{0,63}$",
						},
					},
					grants: {
						type: "array",
						maxItems: 16,
						items: { type: "string", maxLength: 128 },
					},
					enabled: { type: "boolean" },
					restricted: { type: "boolean" },
					level: { type: "integer", minimum: 25, maximum: 200 },
					memory: {
						type: "object",
						additionalProperties: false,
						properties: {
							limitMb: { type: "integer", minimum: 32, maximum: 65536 },
							warnMb: { type: "integer", minimum: 16, maximum: 65536 },
						},
					},
				},
			},
		},
	},
};

/** The config file in a data directory. */
export function hostConfigPath(dir: string): string {
	return join(dir, "config.jsonc");
}

/**
 * Parses JSONC: JSON plus `//` and block comments and trailing commas. Comments are only
 * recognised outside strings, so a URL such as "http://hub" is kept. Throws like `JSON.parse` on
 * anything else that is not JSON.
 */
export function parseJsonc(text: string): unknown {
	let out = "";
	let i = 0;
	while (i < text.length) {
		const c = text[i];
		if (c === '"') {
			const end = stringEnd(text, i);
			out += text.slice(i, end);
			i = end;
		} else if (c === "/" && text[i + 1] === "/") {
			while (i < text.length && text[i] !== "\n") i++;
		} else if (c === "/" && text[i + 1] === "*") {
			const end = text.indexOf("*/", i + 2);
			if (end < 0) throw new SyntaxError("unterminated block comment");
			// Keep line breaks so JSON.parse positions stay roughly right.
			out += text.slice(i, end + 2).replace(/[^\n]/g, " ");
			i = end + 2;
		} else {
			out += c;
			i++;
		}
	}
	return JSON.parse(dropTrailingCommas(out));
}

/** Where the string literal starting at `i` ends (just past its closing quote), honouring escapes. */
function stringEnd(text: string, i: number): number {
	let j = i + 1;
	while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
	return j + 1;
}

/** Drops a comma followed only by whitespace before `}` or `]`, outside strings. */
function dropTrailingCommas(text: string): string {
	let out = "";
	let i = 0;
	while (i < text.length) {
		const c = text[i];
		if (c === '"') {
			const end = stringEnd(text, i);
			out += text.slice(i, end);
			i = end;
			continue;
		}
		if (c === ",") {
			let j = i + 1;
			while (j < text.length && /\s/.test(text[j]!)) j++;
			if (text[j] === "}" || text[j] === "]") {
				i++;
				continue;
			}
		}
		out += c;
		i++;
	}
	return out;
}

export interface LoadedConfig {
	config: HostConfig;
	/** A problem to report in the health model; the config is then defaults plus environment. */
	problem?: string;
}

export function loadHostConfig(
	path: string,
	env: NodeJS.ProcessEnv = process.env,
): LoadedConfig {
	let config: HostConfig = {};
	let problem: string | undefined;
	const name = basename(path);
	if (existsSync(path)) {
		try {
			const parsed: unknown = parseJsonc(readFileSync(path, "utf8"));
			const misplaced = misplacedSecrets(parsed);
			if (misplaced.length) {
				return {
					config: envOverrides({}, env),
					problem: `${name} ignored: ${misplaced.join("; ")}. Put the name of an environment variable there (for example HA_TOKEN), and the value in that variable.`,
				};
			}
			const result = validate(HOST_CONFIG_SCHEMA, parsed);
			const topics =
				result.ok &&
				(mqttProblem(parsed as HostConfig) ??
					notificationTimeoutsProblem((parsed as HostConfig).notifications));
			if (topics) problem = `${name} ignored: ${topics}`;
			else if (result.ok) config = parsed as HostConfig;
			else
				problem = `${name} ignored: ${result.errors.map((e) => `${e.path || "/"} ${e.message}`).join("; ")}`;
		} catch {
			problem = `${name} ignored: it is not valid JSON or JSONC`;
		}
	}
	config = envOverrides(config, env);
	return problem ? { config, problem } : { config };
}

/** Environment variables override the file (SKYHOLD_INSTANCE_ID, SKYHOLD_MQTT_URL, …). */
export function envOverrides(
	config: HostConfig,
	env: NodeJS.ProcessEnv,
): HostConfig {
	if (env.SKYHOLD_INSTANCE_ID) config.instanceId = env.SKYHOLD_INSTANCE_ID;
	if (env.SKYHOLD_MQTT_URL)
		config.mqtt = { ...config.mqtt, url: env.SKYHOLD_MQTT_URL };
	if (env.SKYHOLD_MQTT_USERNAME && config.mqtt)
		config.mqtt.username = env.SKYHOLD_MQTT_USERNAME;
	return config;
}

/**
 * `settingsFromEnv` and `credentialsFromEnv` hold variable names. If a value there does not look
 * like one, it is probably the secret itself: report where, never what.
 */
function misplacedSecrets(parsed: unknown): string[] {
	const out: string[] = [];
	const plugins = (parsed as { plugins?: unknown })?.plugins;
	if (!Array.isArray(plugins)) return out;
	plugins.forEach((p, i) => {
		for (const field of ["settingsFromEnv", "credentialsFromEnv"] as const) {
			const map = (p as Record<string, unknown>)?.[field];
			if (!map || typeof map !== "object") continue;
			for (const [name, value] of Object.entries(map)) {
				if (typeof value !== "string" || !/^[A-Z][A-Z0-9_]{0,63}$/.test(value))
					out.push(
						`plugins[${i}].${field}.${name} holds a value, not an environment variable name`,
					);
			}
		}
	});
	return out;
}

/** The MQTT topics checked together, once the schema has passed. */
function mqttProblem(config: HostConfig): string | undefined {
	const problem =
		config.mqtt &&
		topicProblem(config.mqtt.baseTopic, config.mqtt.discoveryPrefix);
	return problem && `mqtt: ${problem}`;
}

/** Setting names that hold secrets; the admin remote refuses them in config.jsonc. */
const SECRET_SETTING =
	/pass(word|phrase)?|secret|token|credential|api[-_]?key/i;

/**
 * Every reason a configuration may not be saved (admin remote design "Saving the file"): the
 * schema, values where a variable name belongs, admin address rules, and settings that look like
 * secrets. Messages name the field and never repeat its value.
 */
export function configProblems(parsed: unknown): string[] {
	const result = validate(HOST_CONFIG_SCHEMA, parsed);
	if (!result.ok)
		return result.errors.map((e) => `${e.path || "/"} ${e.message}`);
	const config = parsed as HostConfig;
	const out = [...misplacedSecrets(parsed), ...adminProblems(config.admin)];
	const topics = mqttProblem(config);
	if (topics) out.push(topics);
	config.plugins?.forEach((p, i) => {
		for (const [name, value] of Object.entries(p.settings ?? {}))
			if (typeof value === "string" && value && SECRET_SETTING.test(name))
				out.push(
					`plugins[${i}].settings.${name} looks like a secret: set it on the Credentials page instead`,
				);
	});
	const timeouts = notificationTimeoutsProblem(config.notifications);
	if (timeouts) out.push(timeouts);
	if (config.wifi && Buffer.byteLength(config.wifi.ssid, "utf8") > 32)
		out.push("wifi.ssid is longer than 32 bytes");
	const ids = new Set<string>();
	config.plugins?.forEach((p, i) => {
		if (ids.has(p.instanceId))
			out.push(`plugins[${i}].instanceId "${p.instanceId}" is used twice`);
		ids.add(p.instanceId);
	});
	return out;
}
