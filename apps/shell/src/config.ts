/**
 * Host configuration: `config.jsonc` in the app data directory, for settings
 * that are not edited on the display (design 7). JSONC is JSON with `//` and block comments and
 * trailing commas, so the file can document itself. It never holds credentials: secrets come from
 * the credential store (ADR-014) or the environment (ADR-028). Environment variables override
 * the file. A missing file means defaults. What cannot be used is reported, with what is used
 * instead, and the rest of the file still applies (see `usable`); never fatal.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	DEFAULT_BASE_TOPIC,
	DEFAULT_DISCOVERY_PREFIX,
	DEFAULT_IDLE_POLICY,
	DEFAULT_ALARM_RING_POLICY,
	DEFAULT_NOTIFICATION_POLICY,
	DEFAULT_WEB_VIEW_CAP,
	displayTimings,
	logText,
	list,
	message,
	topicProblem,
	TOPIC_PREFIX_PATTERN,
	validate,
	type HealthMessage,
	type HealthParam,
	type JsonSchema,
	type SchemaError,
} from "@skyhold/core";
import { ADMIN_SCHEMA, adminProblems } from "./admin/config";
import { DEFAULT_UPDATE_REPOSITORY, HOST_DEFAULTS } from "./config-defaults";
import type { AdminSection, HostConfig } from "./config-types";
import { DISPLAY_POWER_SCHEMA } from "./display-power";
import {
	alarmTimesTooLong,
	durationText,
	NOTIFICATIONS_SCHEMA,
	notificationTimeoutsProblem,
} from "./notification-timeouts";

export type { HostConfig };

export { DEFAULT_UPDATE_REPOSITORY, HOST_DEFAULTS };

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
	/**
	 * Problems for the health model, in the reader's language (ADR-043), each saying what was
	 * ignored and what is used instead. The rest of the file still applies.
	 */
	messages?: HealthMessage[];
	/** The same in English, for the log. */
	problem?: string;
}

const NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
/**
 * The value each host setting takes when config.jsonc leaves it out or it is ignored (ADR-042),
 * shaped like the file: the hub's own defaults and the core's, read from where they are applied.
 * The problem for a dropped setting prints its value from here.
 */
export const CONFIG_DEFAULTS = {
	experimental: HOST_DEFAULTS.experimental,
	pluginMemoryWarnPercent: HOST_DEFAULTS.pluginMemoryWarnPercent,
	webViews: DEFAULT_WEB_VIEW_CAP,
	updates: HOST_DEFAULTS.updates,
	displayPower: {
		activity: DEFAULT_IDLE_POLICY.activity,
		dimBrightness: DEFAULT_IDLE_POLICY.dimBrightnessPct,
		wakeGuardSeconds: DEFAULT_IDLE_POLICY.wakeGuardMs / 1000,
	},
	notifications: {
		timeouts: Object.fromEntries(
			Object.entries(DEFAULT_NOTIFICATION_POLICY.defaultTimeoutMs).map(
				([urgency, ms]) => [urgency, durationText(ms)],
			),
		),
		alarms: {
			ringFor: durationText(DEFAULT_ALARM_RING_POLICY.ringForMs),
			ringAgainAfter: durationText(DEFAULT_ALARM_RING_POLICY.ringAgainAfterMs),
		},
		center: { interrupts: DEFAULT_NOTIFICATION_POLICY.keepInterrupts },
	},
	wifi: HOST_DEFAULTS.wifi,
	credentials: HOST_DEFAULTS.credentials,
	mqtt: {
		username: null,
		alarmAllowlist: DEFAULT_NOTIFICATION_POLICY.mqttAlarmAllowlist,
		allowUnidentifiedAlarms:
			DEFAULT_NOTIFICATION_POLICY.allowUnidentifiedAlarms,
		homeAssistantDiscovery: HOST_DEFAULTS.mqtt.homeAssistantDiscovery,
		baseTopic: DEFAULT_BASE_TOPIC,
		discoveryPrefix: DEFAULT_DISCOVERY_PREFIX,
	},
};

/** Keys of the config messages in the `problems` locale namespace. */
const at = (key: string, params?: Record<string, HealthParam>) =>
	message(`problems.config.${key}`, params);

/** Sections a message names when it says what state they are in (`problems.config.name.*`). */
const NAMED_SECTIONS = new Set([
	"admin",
	"updates",
	"displayPower",
	"notifications",
	"wifi",
	"credentials",
	"mqtt",
]);

const problem = (
	setting: HealthParam,
	why: HealthParam,
	fallback: HealthMessage,
) => at("problem", { setting, why, fallback });

/** A part of the hub that does not run until its settings are fixed. */
const off = (name: HealthMessage) => at("fallback.off", { name });

const sectionName = (section: string) => at(`name.${section}`);

/** A failed schema keyword, for the reader's language. */
function schemaWhy(e: SchemaError): HealthMessage {
	const params: Record<string, HealthParam> = {};
	for (const [k, v] of Object.entries(e.params ?? {}))
		params[k] =
			k === "types"
				? list(
						(v as string[]).map((t) => message(`problems.schema.types.${t}`)),
						"or",
					)
				: Array.isArray(v)
					? list(v, "or")
					: v;
	return message(`problems.schema.${e.code}`, params);
}

/**
 * A value as config.jsonc would write it: `3`, `wpa`, `false`; null and an empty list as none, a
 * list joined, and a group as its settings (`info 5s, notice 5m`).
 */
const shown = (v: unknown): HealthParam =>
	v === null || v === undefined || (Array.isArray(v) && !v.length)
		? at("value.none")
		: Array.isArray(v)
			? list(v.map(shown))
			: typeof v === "object"
				? list(
						Object.entries(v).map(([name, x]) =>
							at("value.pair", { name, value: shown(x) }),
						),
					)
				: String(v);

/** The display's dim or off time with and without a presence detector, as the core works it out. */
const displayMinutes = (which: "dimAfterMs" | "offAfterMs") => {
	const min = (presence: boolean) => {
		const ms = displayTimings(DEFAULT_IDLE_POLICY, presence)[which];
		return ms === null
			? at("value.never")
			: at("value.minutes", { count: ms / 60_000 });
	};
	return at("fallback.displayMinutes", {
		presence: min(true),
		touch: min(false),
	});
};

/** The few fallbacks that are a behaviour rather than one value. */
const BESPOKE: Record<string, HealthMessage> = {
	instanceId: at("fallback.hostName"),
	"updates.check": at("fallback.updatesCheck"),
	"displayPower.offAfterMinutes": displayMinutes("offAfterMs"),
	"displayPower.dimAfterMinutes": displayMinutes("dimAfterMs"),
};

/**
 * What the hub does instead of a dropped setting, as the end of its problem: `using <default>`
 * from {@link CONFIG_DEFAULTS}; for a whole section, `<name> is off until this is fixed` when it
 * cannot run without the setting that failed, or `<name> is on its defaults`; `ignored` for a
 * setting the schema does not know. Only {@link BESPOKE} is written out.
 */
export function fallbackFor(unit: string[]): HealthMessage {
	// A setting its section requires takes the section with it.
	if (
		unit.length > 1 &&
		(schemaAt(unit.slice(0, -1))?.required as string[] | undefined)?.includes(
			unit.at(-1)!,
		)
	)
		return fallbackFor(unit.slice(0, -1));
	const key = dotted(unit);
	if (key in BESPOKE) return BESPOKE[key]!;
	const schema = schemaAt(unit);
	if (!schema) return at("fallback.ignored");
	if (unit.length === 1 && NAMED_SECTIONS.has(key))
		return (schema.required as string[] | undefined)?.length
			? off(sectionName(key))
			: at("fallback.defaults", { name: sectionName(key) });
	const value = unit.reduce<unknown>(
		(o, k) => (o as Record<string, unknown> | undefined)?.[k],
		CONFIG_DEFAULTS,
	);
	return value === undefined
		? at("fallback.default")
		: at("fallback.using", { value: shown(value) });
}

/** `/displayPower/activity/0` → `displayPower.activity[0]`. */
const dotted = (segments: string[]) =>
	segments.reduce(
		(out, s) => (/^\d+$/.test(s) ? `${out}[${s}]` : out ? `${out}.${s}` : s),
		"",
	);

/** `/admin/port` → `admin.port`; the root as `/`. */
const pathOf = (pointer: string) => dotted(pointer.split("/").slice(1)) || "/";

/** The schema at an object path, or undefined where the schema does not describe one. */
function schemaAt(segments: string[]): JsonSchema | undefined {
	let s: JsonSchema | undefined = HOST_CONFIG_SCHEMA;
	for (const seg of segments) s = s?.properties?.[seg];
	return s;
}

/** One schema error as `<setting> <why>` (ADR-043), its path after `prefix` (`settings`). */
export const schemaProblem = (e: SchemaError, prefix = "") =>
	at("field", {
		setting: prefix
			? `${prefix}${e.path.replaceAll("/", ".")}`
			: pathOf(e.path),
		why: schemaWhy(e),
	});

/** Each error as `<setting> <why>`. */
const fields = (errors: SchemaError[]) =>
	errors.map((e) =>
		at("field", { setting: pathOf(e.path), why: schemaWhy(e) }),
	);

/**
 * The file with what cannot be used taken out, and a problem for each part taken out (admin
 * remote design "Configuration reference"):
 * - a plugin instance that is invalid, holds a value where a variable name belongs, or reuses an
 *   instance id is not started; the others are;
 * - an invalid `admin` section turns the admin remote off rather than falling back to its
 *   defaults, so a mistake never opens what the file meant to close;
 * - any other invalid or unknown setting is ignored and its default used; a setting its section
 *   requires (`mqtt.url`, `wifi.ssid`) takes the section with it; settings checked together (the
 *   MQTT topics, the notification timeouts) fall back together.
 * Problems name the setting and never repeat its value.
 */
function usable(parsed: Record<string, unknown>): {
	config: HostConfig;
	problems: HealthMessage[];
} {
	const c = structuredClone(parsed);
	const problems: HealthMessage[] = [];

	if ("plugins" in c) {
		if (!Array.isArray(c.plugins)) {
			problems.push(
				problem("plugins", at("notList"), off(at("name.everyInstance"))),
			);
			delete c.plugins;
		} else {
			const item = schemaAt(["plugins"])!.items as JsonSchema;
			const ids = new Set<string>();
			const kept: unknown[] = [];
			c.plugins.forEach((p: unknown, i) => {
				const id = (p as { instanceId?: unknown })?.instanceId;
				const named =
					typeof id === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(id);
				const label = `plugins[${i}]${named ? ` (${id})` : ""}`;
				const instanceOff = off(
					named ? at("name.instance", { id }) : at("name.thisInstance"),
				);
				const misplaced = misplacedSecrets(p);
				const result = validate(item, p);
				if (misplaced.length)
					problems.push(problem(label, list(misplaced), instanceOff));
				else if (!result.ok)
					problems.push(
						problem(label, list(fields(result.errors)), instanceOff),
					);
				else if (ids.has(id as string))
					problems.push(
						problem(label, at("reusedId", { id: id as string }), instanceOff),
					);
				else {
					ids.add(id as string);
					kept.push(p);
				}
			});
			const max = schemaAt(["plugins"])!.maxItems as number;
			if (kept.length > max) {
				problems.push(
					problem("plugins", at("tooMany", { max }), at("firstOnly", { max })),
				);
				kept.length = max;
			}
			c.plugins = kept;
		}
	}

	if ("admin" in c) {
		const result = validate(ADMIN_SCHEMA, c.admin);
		const why = !result.ok
			? list(
					result.errors.map((e) =>
						at("field", {
							setting: pathOf(`/admin${e.path}`),
							// Most likely the password itself, where its variable's name belongs.
							why:
								e.path === "/initialPasswordFromEnv" && e.code === "pattern"
									? at("holdsValue", { example: "SKYHOLD_ADMIN_PASSWORD" })
									: schemaWhy(e),
						}),
					),
				)
			: list(adminProblems(c.admin as AdminSection));
		if (why.list.length) {
			problems.push(
				at("consequence", { why, fallback: off(sectionName("admin")) }),
			);
			c.admin = { enabled: false };
		}
	}

	// Everything else, a setting at a time: drop what fails and validate again.
	for (let round = 0; round < 64; round++) {
		const result = validate(HOST_CONFIG_SCHEMA, c);
		if (result.ok) break;
		const dropped = new Set<string>();
		for (const e of result.errors) {
			const segments = e.path.split("/").slice(1);
			// The setting is the deepest named key: an array item belongs to its list.
			let unit = segments.slice(
				0,
				segments.findLastIndex((s) => !/^\d+$/.test(s)) + 1,
			);
			while (
				unit.length > 1 &&
				(
					schemaAt(unit.slice(0, -1))?.required as string[] | undefined
				)?.includes(unit.at(-1)!)
			)
				unit = unit.slice(0, -1);
			if (!unit.length) return { config: {}, problems: [at("notObject")] };
			const key = dotted(unit);
			if ([...dropped].some((d) => key === d || key.startsWith(`${d}.`)))
				continue;
			dropped.add(key);
			problems.push(
				problem(dotted(segments) || key, schemaWhy(e), fallbackFor(unit)),
			);
			const parent = unit
				.slice(0, -1)
				.reduce<Record<string, unknown>>(
					(o, s) => o[s] as Record<string, unknown>,
					c,
				);
			delete parent[unit.at(-1)!];
		}
	}

	const config = c as HostConfig;
	const topics = mqttProblem(config);
	if (topics && config.mqtt) {
		delete config.mqtt.baseTopic;
		delete config.mqtt.discoveryPrefix;
		problems.push(
			problem(
				"mqtt",
				topics,
				at("fallback.using", {
					value: shown([
						CONFIG_DEFAULTS.mqtt.baseTopic,
						CONFIG_DEFAULTS.mqtt.discoveryPrefix,
					]),
				}),
			),
		);
	}
	const timeouts = notificationTimeoutsProblem(config.notifications);
	if (timeouts && config.notifications) {
		delete config.notifications.timeouts;
		problems.push(
			problem(
				"notifications.timeouts",
				timeouts,
				fallbackFor(["notifications", "timeouts"]),
			),
		);
	}
	for (const key of alarmTimesTooLong(config.notifications)) {
		delete config.notifications!.alarms![key];
		problems.push(
			problem(
				`notifications.alarms.${key}`,
				at("timeTooLong"),
				fallbackFor(["notifications", "alarms", key]),
			),
		);
	}
	if (config.wifi && ssidTooLong(config.wifi.ssid)) {
		delete config.wifi;
		problems.push(
			problem("wifi.ssid", ssidTooLong.why, off(sectionName("wifi"))),
		);
	}
	return { config, problems };
}

/** An SSID is at most 32 bytes, which the schema's character count cannot check. */
const ssidTooLong = Object.assign(
	(ssid: string) => Buffer.byteLength(ssid, "utf8") > 32,
	{ why: at("tooManyBytes", { limit: 32 }) },
);

export function loadHostConfig(
	path: string,
	env: NodeJS.ProcessEnv = process.env,
): LoadedConfig {
	let config: HostConfig = {};
	let problems: HealthMessage[] = [];
	if (existsSync(path)) {
		let parsed: unknown;
		try {
			parsed = parseJsonc(readFileSync(path, "utf8"));
		} catch {
			return withProblems(envOverrides({}, env), [at("notJson")]);
		}
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
			return withProblems(envOverrides({}, env), [at("notObject")]);
		({ config, problems } = usable(parsed as Record<string, unknown>));
	}
	return withProblems(envOverrides(config, env), problems);
}

function withProblems(
	config: HostConfig,
	messages: HealthMessage[],
): LoadedConfig {
	if (!messages.length) return { config };
	const text = logText(messages);
	// The whole-file problems name the file themselves.
	return {
		config,
		messages,
		problem: text.startsWith("config.jsonc") ? text : `config.jsonc: ${text}`,
	};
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
function misplacedSecrets(instance: unknown, prefix = ""): HealthMessage[] {
	const out: HealthMessage[] = [];
	for (const field of ["settingsFromEnv", "credentialsFromEnv"] as const) {
		const map = (instance as Record<string, unknown> | null)?.[field];
		if (!map || typeof map !== "object") continue;
		for (const [name, value] of Object.entries(map)) {
			if (typeof value !== "string" || !NAME.test(value))
				out.push(
					at("field", {
						setting: `${prefix}${field}.${name}`,
						why: at("holdsValue", { example: "HA_TOKEN" }),
					}),
				);
		}
	}
	return out;
}

/** The MQTT topics checked together, once the schema has passed. */
function mqttProblem(config: HostConfig): HealthMessage | undefined {
	return config.mqtt
		? topicProblem(config.mqtt.baseTopic, config.mqtt.discoveryPrefix)
		: undefined;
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
	return configMessages(parsed).map((m) => logText([m]));
}

/** {@link configProblems} as messages for the reader's language (ADR-043). */
export function configMessages(parsed: unknown): HealthMessage[] {
	const result = validate(HOST_CONFIG_SCHEMA, parsed);
	if (!result.ok) return fields(result.errors);
	const config = parsed as HostConfig;
	const out: HealthMessage[] = [];
	config.plugins?.forEach((p, i) =>
		out.push(...misplacedSecrets(p, `plugins[${i}].`)),
	);
	out.push(...adminProblems(config.admin));
	const topics = mqttProblem(config);
	if (topics) out.push(at("field", { setting: "mqtt", why: topics }));
	config.plugins?.forEach((p, i) => {
		for (const [name, value] of Object.entries(p.settings ?? {}))
			if (typeof value === "string" && value && SECRET_SETTING.test(name))
				out.push(
					at("field", {
						setting: `plugins[${i}].settings.${name}`,
						why: at("looksSecret"),
					}),
				);
	});
	const timeouts = notificationTimeoutsProblem(config.notifications);
	if (timeouts)
		out.push(at("field", { setting: "notifications.timeouts", why: timeouts }));
	for (const key of alarmTimesTooLong(config.notifications))
		out.push(
			at("field", {
				setting: `notifications.alarms.${key}`,
				why: at("timeTooLong"),
			}),
		);
	if (config.wifi && ssidTooLong(config.wifi.ssid))
		out.push(at("field", { setting: "wifi.ssid", why: ssidTooLong.why }));
	const ids = new Set<string>();
	config.plugins?.forEach((p, i) => {
		if (ids.has(p.instanceId))
			out.push(
				at("field", {
					setting: `plugins[${i}].instanceId`,
					why: at("usedTwice"),
				}),
			);
		ids.add(p.instanceId);
	});
	return out;
}
