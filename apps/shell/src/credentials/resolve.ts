/**
 * Where each plugin credential comes from (ADR-028): the credential store wins over an
 * environment variable from `credentialsFromEnv` (secrets.env on an appliance).
 */
import type { CredentialSource } from "../admin/contract";
import type { CredentialStore } from "./store";

export type { CredentialSource };

export interface ResolvedCredentials {
	values: Record<string, string>;
	/** Per credential name, where its value comes from; never the value. */
	sources: Record<string, { source: CredentialSource; variable?: string }>;
}

export const pluginScope = (instanceId: string) => `plugin:${instanceId}`;
export const MQTT_SCOPE = "hub:mqtt";
/** The guest Wi-Fi password (design 7.4), `hub:wifi` / `password`. */
export const WIFI_SCOPE = "hub:wifi";
/** The read-only GitHub token for updates (ADR-026), `hub:updates` / `token`. */
export const UPDATES_SCOPE = "hub:updates";

export function resolvePluginCredentials(
	instanceId: string,
	credentialsFromEnv: Record<string, string> | undefined,
	store: CredentialStore | null,
	env: NodeJS.ProcessEnv = process.env,
): ResolvedCredentials {
	const values: Record<string, string> = {};
	const sources: ResolvedCredentials["sources"] = {};
	for (const [name, variable] of Object.entries(credentialsFromEnv ?? {})) {
		const value = env[variable];
		if (value) {
			values[name] = value;
			sources[name] = { source: "env", variable };
		} else sources[name] = { source: "missing", variable };
	}
	for (const [name, value] of Object.entries(
		store?.scope(pluginScope(instanceId)) ?? {},
	)) {
		values[name] = value;
		sources[name] = {
			source: "store",
			...(credentialsFromEnv?.[name]
				? { variable: credentialsFromEnv[name] }
				: {}),
		};
	}
	return { values, sources };
}

/** The MQTT broker password: the store, else SKYHOLD_MQTT_PASSWORD. */
export function mqttPassword(
	store: CredentialStore | null,
	env: NodeJS.ProcessEnv = process.env,
): { value?: string; source: CredentialSource } {
	const stored = store?.get(MQTT_SCOPE, "password");
	if (stored) return { value: stored, source: "store" };
	if (env.SKYHOLD_MQTT_PASSWORD)
		return { value: env.SKYHOLD_MQTT_PASSWORD, source: "env" };
	return { source: "missing" };
}

/** The guest Wi-Fi password: the store, else SKYHOLD_WIFI_PASSWORD. */
export function wifiPassword(
	store: CredentialStore | null,
	env: NodeJS.ProcessEnv = process.env,
): string | undefined {
	return (
		store?.get(WIFI_SCOPE, "password") || env.SKYHOLD_WIFI_PASSWORD || undefined
	);
}
