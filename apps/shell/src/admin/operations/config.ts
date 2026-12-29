import {
	list,
	logText,
	message,
	resolveNetwork,
	validate,
	type HealthMessage,
} from "@skyhold/core";
import { configMessages, parseJsonc, schemaProblem } from "../../config";
import type { HostConfig, PluginEntry } from "../../config-types";
import { ConfigConflictError, ConfigFile } from "../../config-file";
import { connectionUrlProblems, declarationsOf } from "../../plugin-manifest";
import { pluginScope } from "../../credentials/resolve";
import { diffConfig, lockoutProblem, needsReauth } from "../config-change";
import type { KeyChanges } from "../contract";
import { AdminError, api, passOn, refusal, said, type Said } from "../errors";
import type { AdminServices } from "../services";
import {
	credentialError,
	currentConfig,
	INSTANCE,
	isHidden,
	NONE,
	obj,
	savedSettings,
	shownInstances,
	type OperationDeps,
	type OperationTable,
} from "./common";

const REVISION = { type: "string", pattern: "^[0-9a-f]{64}$" } as const;

/** Parse and check a configuration for saving. */
function parseConfig(args: { text?: string; config?: unknown }): {
	config: HostConfig;
	text: string;
} {
	let parsed: unknown;
	let text: string;
	if (typeof args.text === "string") {
		try {
			parsed = parseJsonc(args.text);
		} catch {
			throw new AdminError("invalid-config", api("configNotJson"));
		}
		// Raw edits keep their own text, comments included.
		text = args.text;
	} else {
		parsed = args.config;
		text = ConfigFile.render(parsed);
	}
	const messages = configMessages(parsed);
	if (messages.length)
		throw new AdminError("invalid-config", api("configNotSaved"), 400, {
			problems: messages.map((m) => logText([m])),
			messages,
		});
	return { config: parsed as HostConfig, text };
}

/** What is wrong with the file on disk, in English and as messages (ADR-043). */
function problemsOf(parsed: unknown): {
	problems: string[];
	messages: HealthMessage[];
} {
	const messages = parsed
		? configMessages(parsed)
		: [message("problems.config.notJson")];
	return { problems: messages.map((m) => logText([m])), messages };
}

/** An instance's keys as the hub would start it: secrets.env, then the credential store. */
function savedCredentials(
	services: AdminServices,
	p: PluginEntry,
): Record<string, string> {
	const credentials: Record<string, string> = {};
	for (const [name, variable] of Object.entries(p.credentialsFromEnv ?? {}))
		if (services.env[variable]) credentials[name] = services.env[variable]!;
	return {
		...credentials,
		...services.credentials?.scope(pluginScope(p.instanceId)),
	};
}

/**
 * Connection URLs with another origin than their plugin declares (ADR-031), refused
 * before saving so that no key is ever sent elsewhere.
 */
function connectionProblems(
	services: AdminServices,
	config: HostConfig,
): Said[] {
	return (config.plugins ?? []).flatMap((p) =>
		connectionUrlProblems(
			services.plugins.manifest?.(p.plugin),
			p.settings,
		).map((problem) =>
			said("ofInstance", {
				instance: p.instanceId,
				problem: problem.says,
			}),
		),
	);
}

/**
 * Grants a plugin's manifest does not request (ADR-035), refused before saving: an administrator
 * grants from `commandRequests` only. The hub ignores any that reach config.jsonc another way.
 */
function grantProblems(services: AdminServices, config: HostConfig): Said[] {
	return (config.plugins ?? []).flatMap((p) => {
		const requests =
			services.plugins.manifest?.(p.plugin)?.commandRequests ?? [];
		const refused = (p.grants ?? []).filter((g) => !requests.includes(g));
		return refused.length
			? [
					said(requests.length ? "grantNotRequested" : "grantNoneRequested", {
						instance: p.instanceId,
						plugin: p.plugin,
						grants: list(refused),
						requested: list(requests),
					}),
				]
			: [];
	});
}

/** Each bundled plugin's own text by language, for those that have any (ADR-035). */
function pluginMessages(
	services: AdminServices,
): Record<string, Record<string, Record<string, unknown>>> {
	return Object.fromEntries(
		services.plugins.bundled().flatMap((id) => {
			const m = services.plugins.messages?.(id) ?? {};
			return Object.keys(m).length ? [[id, m]] : [];
		}),
	);
}

/** Settings a plugin's settings schema does not accept (ADR-035), refused before saving. */
function settingsSchemaProblems(
	services: AdminServices,
	config: HostConfig,
): Said[] {
	return (config.plugins ?? []).flatMap((p) => {
		const schema = services.plugins.manifest?.(p.plugin)?.settings;
		if (!schema) return [];
		const checked = validate(schema, p.settings ?? {});
		return checked.ok
			? []
			: checked.errors.map((e) =>
					said("ofInstance", {
						instance: p.instanceId,
						problem: schemaProblem(e, "settings"),
					}),
				);
	});
}

interface KeyChange {
	instanceId: string;
	name: string;
	value: string | null;
}

const KEY_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

function keyChangeList(changes: KeyChanges | undefined): KeyChange[] {
	return Object.entries(changes ?? {}).flatMap(([instanceId, keys]) =>
		Object.entries(keys ?? {}).map(([name, value]) => ({
			instanceId,
			name,
			value,
		})),
	);
}

/** Keys for instances the saved configuration will not have, or with names no key may have. */
function keyProblems(config: HostConfig, keys: KeyChange[]): Said[] {
	const ids = new Set((config.plugins ?? []).map((p) => p.instanceId));
	return keys.flatMap((k) =>
		!ids.has(k.instanceId)
			? [said("keyForNoInstance", { instance: k.instanceId, key: k.name })]
			: !KEY_NAME.test(k.name)
				? [
						said("notKeyName", {
							instance: k.instanceId,
							key: k.name.slice(0, 64),
						}),
					]
				: [],
	);
}

/** config.jsonc: read, save, history, restore, Test connection, and settings choices (ADR-031, ADR-035). */
export function configOperations({ services }: OperationDeps) {
	return {
		// --- Configuration -------------------------------------------------------------------
		"config.read": {
			args: NONE,
			audit: false,
			run: () => {
				const snap = services.configFile.read();
				let parsed: HostConfig | null = null;
				try {
					parsed = snap.exists ? (parseJsonc(snap.text) as HostConfig) : {};
				} catch {
					// Shown as a problem below.
				}
				return {
					text: snap.text,
					revision: snap.revision,
					config: parsed,
					...problemsOf(parsed),
					// Plugins this build bundles, for adding an instance.
					plugins: services.plugins.bundled(),
					// Instances of experimental plugins while `experimental` is off: kept in the file but
					// left out of the forms (only the raw text shows them).
					hidden: (parsed?.plugins ?? [])
						.filter((p) => isHidden(services, p.plugin))
						.map((p) => p.instanceId),
					// Settings a new instance of each starts with (the plugin's own defaults).
					defaults: Object.fromEntries(
						services.plugins.bundled().flatMap((id) => {
							const d = services.plugins.manifest?.(id)?.defaultSettings;
							return d ? [[id, d]] : [];
						}),
					),
					// Each plugin's settings schema, and the settings shown on the Credentials page
					// instead (its URLs), for the settings form (ADR-035).
					settingsSchemas: Object.fromEntries(
						services.plugins.bundled().flatMap((id) => {
							const s = services.plugins.manifest?.(id)?.settings;
							return s ? [[id, s]] : [];
						}),
					),
					urlSettings: Object.fromEntries(
						services.plugins
							.bundled()
							.map((id) => [
								id,
								[
									"url",
									...(
										services.plugins.manifest?.(id)?.connections ?? []
									).flatMap((c) => (c.url ? [c.url] : [])),
								],
							]),
					),
					// The hosts each instance may contact, as the hub would start it (ADR-035).
					network: Object.fromEntries(
						shownInstances(services, parsed?.plugins).flatMap((p) => {
							const m = services.plugins.manifest?.(p.plugin);
							return m
								? [
										[
											p.instanceId,
											resolveNetwork(m, savedSettings(services, p)),
										],
									]
								: [];
						}),
					),
					// Plugins that sign in as a user rather than with a key (ADR-031).
					signIn: Object.fromEntries(
						services.plugins.bundled().flatMap((id) => {
							const m = services.plugins.signInMethods?.(id) ?? [];
							return m.length ? [[id, m]] : [];
						}),
					),
					// Each plugin's declared memory, shown beside an instance's override (ADR-035).
					memory: Object.fromEntries(
						services.plugins.bundled().flatMap((id) => {
							const m = services.plugins.manifest?.(id)?.memory;
							return m ? [[id, m]] : [];
						}),
					),
					// Each plugin's own text in its further languages (ADR-035).
					pluginMessages: pluginMessages(services),
					// Plugins whose instances play sound on the hub, which get a level adjustment
					// (ADR-036): media they serve, casts, or web widgets.
					plays: services.plugins.bundled().filter((id) => {
						const m = services.plugins.manifest?.(id);
						return (
							!!m &&
							(m.media === true ||
								!!m.kinds?.includes("cast-target") ||
								!!m.webWidgets?.length)
						);
					}),
					// Instances whose web widget's level could not be fully applied (ADR-036).
					soundControl: services.plugins.soundControl?.() ?? {},
					// Core commands each plugin may be granted (ADR-035), offered as choices.
					requests: Object.fromEntries(
						services.plugins.bundled().flatMap((id) => {
							const r = services.plugins.manifest?.(id)?.commandRequests;
							return r?.length ? [[id, r]] : [];
						}),
					),
					// Plugins that act for whoever they hear (ADR-047), which the page says beside them.
					voice: services.plugins
						.bundled()
						.filter((id) =>
							services.plugins.manifest?.(id)?.kinds?.includes("voice"),
						),
					// A declarative plugin's declarations (ADR-033), each offered as its own
					// choice when adding an instance, since an instance keeps the one it starts with.
					declarations: Object.fromEntries(
						services.plugins.bundled().flatMap((id) => {
							const d = declarationsOf(services.plugins.manifest?.(id));
							return d.length ? [[id, d]] : [];
						}),
					),
					env: Object.fromEntries(
						shownInstances(services, parsed?.plugins).flatMap((p) =>
							Object.values(p.settingsFromEnv ?? {}).map((v) => [
								v,
								!!services.env[v],
							]),
						),
					),
					// Service URLs from the environment, shown on the Connection cards. URLs are not
					// secrets (admin remote design "Service URLs"); no other variable's value is sent.
					envUrls: Object.fromEntries(
						shownInstances(services, parsed?.plugins).flatMap((p) => {
							const v = p.settingsFromEnv?.url;
							const value = v ? services.env[v] : undefined;
							return v && value ? [[v, value]] : [];
						}),
					),
				};
			},
		},
		"config.update": {
			args: {
				type: "object",
				additionalProperties: false,
				required: ["revision"],
				properties: {
					revision: REVISION,
					text: { type: "string", maxLength: 256 * 1024 },
					config: { type: "object" },
					// Instances' keys saved with the configuration, never into it: per instance, each
					// key's new value, or null to clear it. Values are never echoed or logged.
					credentials: {
						type: "object",
						additionalProperties: {
							type: "object",
							additionalProperties: {
								anyOf: [
									{ type: "string", minLength: 1, maxLength: 16384 },
									{ type: "null" },
								],
							},
						},
					},
				},
			},
			reauth: (args: {
				text?: string;
				config?: unknown;
				credentials?: KeyChanges;
			}) => {
				// Setting or clearing a key always needs the password, as credentials.set does.
				if (keyChangeList(args.credentials).length) return true;
				try {
					return needsReauth(
						diffConfig(currentConfig(services), parseConfig(args).config),
					);
				} catch {
					return false; // invalid: refused by run() with the reasons
				}
			},
			run: async (
				args: {
					revision: string;
					text?: string;
					config?: unknown;
					credentials?: KeyChanges;
				},
				ctx,
			) => {
				if ((args.text === undefined) === (args.config === undefined))
					throw new AdminError("invalid-args", api("textOrConfig"));
				const { config, text } = parseConfig(args);
				const keys = keyChangeList(args.credentials);
				const problems = [
					...connectionProblems(services, config),
					...grantProblems(services, config),
					...settingsSchemaProblems(services, config),
					...keyProblems(config, keys),
				];
				if (keys.length && !services.credentials)
					throw new AdminError(
						"unavailable",
						api("noCredentialStoreForKeys"),
						503,
					);
				if (problems.length)
					throw new AdminError("invalid-config", api("configNotSaved"), 400, {
						problems: problems.map((p) => p.text),
						messages: problems.map((p) => p.says),
					});
				const change = diffConfig(currentConfig(services), config);
				if (change.admin) {
					const problem = lockoutProblem(config, ctx);
					if (problem) throw refusal("lockout", problem, 409);
				}
				let revision: string;
				try {
					revision = services.configFile.write(text, args.revision);
				} catch (error) {
					if (error instanceof ConfigConflictError)
						throw passOn("config-conflict", error, 409);
					throw error;
				}
				// Keys after the file: a refused or conflicting save stores none.
				for (const k of keys) {
					const scope = pluginScope(k.instanceId);
					if (k.value === null)
						await services
							.credentials!.clear(scope, k.name)
							.catch(credentialError);
					else
						await services
							.credentials!.set(scope, k.name, k.value)
							.catch(credentialError);
				}
				ctx.detail =
					[
						...change.paths,
						...keys.map(
							(k) =>
								`${k.value === null ? "cleared" : "set"} ${k.instanceId}/${k.name}`,
						),
					].join(", ") || "no changes";
				// An instance whose keys changed restarts with them, even when its entry in the file
				// did not change: it reads its keys only when it starts.
				const applied = await services.applyConfig(config, {
					...change,
					instances: [
						...new Set([...change.instances, ...keys.map((k) => k.instanceId)]),
					],
				});
				return {
					revision,
					changed: change.paths,
					keys: keys.map((k) => `${k.instanceId}/${k.name}`),
					...applied,
				};
			},
		},
		"config.history": {
			args: NONE,
			audit: false,
			run: () => services.configFile.history(),
		},
		"config.restore": {
			args: obj(
				{
					name: { type: "string", pattern: "^config\\.jsonc\\.\\d+\\.bak$" },
					revision: REVISION,
				},
				["name", "revision"],
			),
			reauth: true,
			run: async (
				{ name, revision }: { name: string; revision: string },
				ctx,
			) => {
				let text: string;
				try {
					text = services.configFile.readHistory(name);
				} catch {
					throw new AdminError("not-found", api("noConfigVersion"), 404);
				}
				const { config } = parseConfig({ text });
				const change = diffConfig(currentConfig(services), config);
				if (change.admin) {
					const problem = lockoutProblem(config, ctx);
					if (problem) throw refusal("lockout", problem, 409);
				}
				try {
					revision = services.configFile.write(text, revision);
				} catch (error) {
					if (error instanceof ConfigConflictError)
						throw passOn("config-conflict", error, 409);
					throw error;
				}
				ctx.detail = `restored ${name}`;
				return {
					revision,
					changed: change.paths,
					...(await services.applyConfig(config, change)),
				};
			},
		},
		"config.testConnection": {
			args: obj(
				{
					instanceId: INSTANCE,
					settings: { type: "object" },
					credentials: {
						type: "object",
						additionalProperties: { type: "string", maxLength: 16384 },
					},
					// One declared connection to test alone (ADR-031).
					connection: { type: "string", pattern: "^[a-z][a-z0-9-]{0,31}$" },
					// An instance not saved yet: its plugin, tested with only what is sent.
					plugin: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,63}$" },
				},
				["instanceId"],
			),
			audit: false,
			run: async (args: {
				instanceId: string;
				settings?: Record<string, unknown>;
				credentials?: Record<string, string>;
				connection?: string;
				plugin?: string;
			}) => {
				const config = currentConfig(services);
				const saved = config.plugins?.find(
					(x) => x.instanceId === args.instanceId,
				);
				const p =
					saved ??
					(args.plugin && services.plugins.bundled().includes(args.plugin)
						? { instanceId: args.instanceId, plugin: args.plugin }
						: undefined);
				if (!p || isHidden(services, p.plugin))
					throw new AdminError("not-found", api("noInstance"), 404);
				if (!services.plugins.probe)
					return {
						ok: false,
						code: "not-supported",
						message: "Test connection is not available for this plugin",
						says: api("noTestConnection"),
					};
				const manifest = services.plugins.manifest?.(p.plugin);
				const only = args.connection
					? manifest?.connections?.find((c) => c.id === args.connection)
					: undefined;
				if (args.connection && !only)
					throw new AdminError("invalid-args", api("noConnection"));
				const settings = savedSettings(services, p);
				Object.assign(settings, args.settings ?? {});
				// Testing one connection: the others' URLs are left out, so nothing is sent for them.
				if (only)
					for (const c of manifest?.connections ?? [])
						if (c.url && c !== only) delete settings[c.url];
				const refused = connectionUrlProblems(manifest, settings);
				if (refused.length)
					return {
						ok: false,
						code: "invalid",
						message: refused.map((r) => r.text).join("; "),
						says: api("problems", { list: list(refused.map((r) => r.says)) }),
					};
				// An unsaved instance gets only what was typed: keys left in the store under its id (a
				// removed instance's) are never sent to a URL typed for another plugin.
				const credentials = {
					...(saved ? savedCredentials(services, saved) : {}),
					...args.credentials,
				};
				if (!only)
					return services.plugins.probe(p.plugin, settings, credentials);
				// Only its own key, so the plugin tests nothing else that needs one. Without one it is
				// still sent: a connection such as TfL works without a key.
				const key = credentials[only.key];
				const r = await services.plugins.probe(
					p.plugin,
					settings,
					key ? { [only.key]: key } : {},
				);
				// A plugin without results per connection has only its overall one.
				if (!r.connections) return r;
				const one = r.connections.find((c) => c.id === only.id) ?? {
					id: only.id,
					ok: false,
					code: "error" as const,
					message: key
						? `${only.name} was not tested`
						: `${only.name} was not tested: no key is set`,
				};
				return {
					ok: one.ok,
					...(one.code ? { code: one.code } : {}),
					...(one.message ? { message: one.message } : {}),
					connections: [one],
				};
			},
		},
		// --- Settings choices (ADR-031) ----------------------------------------------
		"plugins.lookup": {
			args: obj(
				{
					instanceId: INSTANCE,
					kind: { type: "string", pattern: "^[a-z][a-z0-9-]{0,31}$" },
					query: { type: "string", maxLength: 100 },
				},
				["instanceId", "kind"],
			),
			audit: false,
			run: async (args: {
				instanceId: string;
				kind: string;
				query?: string;
			}) => {
				const p = currentConfig(services).plugins?.find(
					(x) => x.instanceId === args.instanceId,
				);
				if (!p || isHidden(services, p.plugin))
					throw new AdminError("not-found", api("noInstance"), 404);
				if (!services.plugins.lookup)
					return {
						ok: false,
						code: "not-supported",
						message: "This plugin offers no choices",
						says: api("noChoices"),
					};
				// The saved settings and keys: a lookup never sends a key to an unsaved address.
				const settings = savedSettings(services, p);
				if (
					connectionUrlProblems(services.plugins.manifest?.(p.plugin), settings)
						.length
				)
					return {
						ok: false,
						code: "invalid",
						message: "A saved connection URL is not valid",
						says: api("savedUrlInvalid"),
					};
				return services.plugins.lookup(p.plugin, p.instanceId, {
					kind: args.kind,
					...(args.query?.trim() ? { query: args.query.trim() } : {}),
					settings,
					credentials: savedCredentials(services, p),
				});
			},
		},
	} satisfies Partial<OperationTable>;
}
