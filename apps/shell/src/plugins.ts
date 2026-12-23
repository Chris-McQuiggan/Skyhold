/**
 * Builds plugin instance configurations from `config.jsonc` (design 5.2): settings from the file
 * with `settingsFromEnv` overrides, and credentials from the store, else the environment
 * (ADR-014, ADR-028). Used at start-up, and again when a credential or setting changes.
 */
import { join } from "node:path";
import {
	logText,
	message,
	type Core,
	type HealthMessage,
	type ManifestResult,
	type PluginInstanceConfig,
} from "@skyhold/core";
import { HOST_DEFAULTS } from "./config-defaults";
import type { HostConfig, PluginEntry } from "./config-types";
import { resolvePluginCredentials } from "./credentials/resolve";
import type { CredentialStore } from "./credentials/store";

export interface PluginEnvironment {
	/** Bundled plugin entry modules by plugin id. */
	entries: Record<string, string>;
	/** `<userData>/plugins`; each instance gets its own directory below it. */
	dataRoot: string;
	credentials: CredentialStore | null;
	env?: NodeJS.ProcessEnv;
	/** Plugin ids whose manifest marks them experimental (plugin-manifest.ts). */
	experimental?: ReadonlySet<string>;
	/** Each bundled plugin's manifest, or why it is invalid (ADR-035), by plugin id. */
	manifests: Record<string, ManifestResult>;
}

/**
 * Why a plugin's instances may not start (ADR-035): its manifest is missing or invalid, or
 * needs a newer SDK API than this hub has. Null when they may.
 */
export function manifestProblem(
	host: Pick<PluginEnvironment, "manifests">,
	pluginId: string,
): HealthMessage | null {
	const m = host.manifests[pluginId];
	if (!m) return message("problems.plugin.noManifest", { plugin: pluginId });
	if (!m.ok)
		// The manifest's problems are for its author, and shown as written.
		return message(
			m.incompatible
				? "problems.plugin.incompatible"
				: "problems.plugin.invalidManifest",
			{ plugin: pluginId, detail: m.problems.join("; ") },
		);
	return null;
}

/**
 * Whether a plugin is hidden: marked experimental while `experimental` is off in config.jsonc.
 * A hidden plugin's instances do not start, and the admin remote does not show them.
 */
export function pluginHidden(
	host: Pick<PluginEnvironment, "experimental">,
	config: HostConfig,
	pluginId: string,
): boolean {
	return (
		!(config.experimental ?? HOST_DEFAULTS.experimental) &&
		!!host.experimental?.has(pluginId)
	);
}

export function instanceConfig(
	p: PluginEntry,
	host: PluginEnvironment,
	warn: (message: string, data: Record<string, unknown>) => void,
): PluginInstanceConfig | null {
	const env = host.env ?? process.env;
	const entry = host.entries[p.plugin];
	if (!entry) return null;
	const settings: Record<string, unknown> = { ...p.settings };
	for (const [name, variable] of Object.entries(p.settingsFromEnv ?? {})) {
		if (env[variable]) settings[name] = env[variable];
		else
			warn("Plugin setting variable is not set", {
				instanceId: p.instanceId,
				setting: name,
				variable,
			});
	}
	const { values, sources } = resolvePluginCredentials(
		p.instanceId,
		p.credentialsFromEnv,
		host.credentials,
		env,
	);
	for (const [name, s] of Object.entries(sources))
		if (s.source === "missing")
			warn("Plugin credential is not set", {
				instanceId: p.instanceId,
				credential: name,
				variable: s.variable,
			});
	// Only core commands the plugin's manifest requests may be granted (ADR-035).
	const m = host.manifests[p.plugin];
	const manifest = m?.ok ? m.manifest : undefined;
	const requests = manifest?.commandRequests ?? [];
	const grants = (p.grants ?? []).filter((g) => requests.includes(g));
	const dropped = (p.grants ?? []).filter((g) => !requests.includes(g));
	if (dropped.length)
		warn("Plugin grants its manifest does not request were ignored", {
			instanceId: p.instanceId,
			grants: dropped,
		});
	return {
		instanceId: p.instanceId,
		pluginId: p.plugin,
		entry,
		settings,
		credentials: values,
		grants,
		dataDir: join(host.dataRoot, p.instanceId),
		...(p.restricted ? { restricted: true } : {}),
		...(p.level !== undefined ? { level: p.level } : {}),
		...(m?.ok
			? {
					manifest: m.manifest,
					version: m.version,
					...(m.messages ? { locales: m.messages } : {}),
				}
			: {}),
	};
}

export function startPlugins(
	core: Core,
	config: HostConfig,
	host: PluginEnvironment,
): void {
	const warn = (m: string, d: Record<string, unknown>) => core.log.warn(m, d);
	// Instances deleted from the configuration leave every source mapping (ADR-029). A disabled
	// instance is still configured, so its apps keep their mappings and show as unavailable.
	core.configuredWidgets.forgetMissing(
		(config.plugins ?? []).map((p) => p.instanceId),
	);
	for (const p of config.plugins ?? []) {
		if (p.enabled === false) continue;
		if (pluginHidden(host, config, p.plugin)) {
			core.log.info("Experimental plugin not started", {
				instanceId: p.instanceId,
				plugin: p.plugin,
			});
			continue;
		}
		const refused = host.entries[p.plugin]
			? manifestProblem(host, p.plugin)
			: null;
		if (refused) {
			core.log.error("Plugin instance not started", {
				instanceId: p.instanceId,
				reason: logText([refused]),
			});
			core.health.report(`plugin:${p.instanceId}`, "plugin", "down", [refused]);
			continue;
		}
		const instance = instanceConfig(p, host, warn);
		if (!instance) {
			core.health.report(`plugin:${p.instanceId}`, "plugin", "down", [
				message("problems.plugin.unknown", { plugin: p.plugin }),
			]);
			continue;
		}
		core.plugins.add(instance);
	}
}

/** Restart one configured instance with its current settings and credentials. */
/**
 * An instance's configuration as it would start now, from the current settings and keys, or null
 * when it would not start (deleted, turned off, hidden or refused). A retry uses it.
 */
export function currentInstanceConfig(
	core: Core,
	config: HostConfig,
	host: PluginEnvironment,
	instanceId: string,
): PluginInstanceConfig | null {
	const p = config.plugins?.find((x) => x.instanceId === instanceId);
	if (!p || p.enabled === false || pluginHidden(host, config, p.plugin))
		return null;
	if (host.entries[p.plugin] && manifestProblem(host, p.plugin)) return null;
	return instanceConfig(p, host, (m, d) => core.log.warn(m, d));
}

export async function reloadPlugin(
	core: Core,
	config: HostConfig,
	host: PluginEnvironment,
	instanceId: string,
): Promise<void> {
	const p = config.plugins?.find((x) => x.instanceId === instanceId);
	if (!p || p.enabled === false || pluginHidden(host, config, p.plugin)) {
		await core.plugins.remove(instanceId);
		// Deleted, not merely disabled: it leaves every source mapping (ADR-029).
		if (!p) core.configuredWidgets.forgetInstance(instanceId);
		return;
	}
	const refused = host.entries[p.plugin]
		? manifestProblem(host, p.plugin)
		: null;
	if (refused) {
		await core.plugins.remove(instanceId);
		core.health.report(`plugin:${instanceId}`, "plugin", "down", [refused]);
		return;
	}
	const instance = instanceConfig(p, host, (m, d) => core.log.warn(m, d));
	if (instance) await core.plugins.replace(instance);
}
