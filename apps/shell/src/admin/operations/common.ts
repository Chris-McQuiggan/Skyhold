/**
 * What the admin operations share: the shape of an operation, its context, the argument
 * schemas several use, and how they read the configuration and credentials.
 */
import { type JsonSchema } from "@skyhold/core";
import { parseJsonc } from "../../config";
import type { HostConfig, PluginEntry } from "../../config-types";
import { CredentialError } from "../../credentials/store";
import {
	MQTT_SCOPE,
	UPDATES_SCOPE,
	WIFI_SCOPE,
} from "../../credentials/resolve";
import type { AdminAccount } from "../account";
import type { AuditLog } from "../audit";
import { type Requester } from "../config-change";
import type { AdminOperationName, OpArgs, OpResult } from "../contract";
import { AdminError } from "../errors";
import type { AdminServices } from "../services";
import type { AdminSession, SessionStore } from "../sessions";

export interface OpContext extends Requester {
	session: AdminSession;
	userAgent: string;
	/** Set by an operation to add a secret-free detail to its audit record. */
	detail?: string;
	/** Set by an operation that is not audited by default to have this run recorded. */
	audit?: boolean;
}

export interface Operation<A = Record<string, unknown>, R = unknown> {
	args: JsonSchema;
	/** Needs the password within the last 5 minutes. */
	reauth?: boolean | ((args: A, services: AdminServices) => boolean);
	/** Written to the audit log (default: true for anything that changes something). */
	audit?: boolean;
	run(args: A, ctx: OpContext): Promise<R> | R;
}

/** Each operation, answering as the console expects it to (contract.ts). */
export type OperationTable = {
	[N in AdminOperationName]: Operation<OpArgs<N>, OpResult<N>>;
};

export interface Internals {
	account: AdminAccount;
	sessions: SessionStore;
	audit: AuditLog;
	/** Revoke other sessions and update the username in config.jsonc. */
	changeUsername(next: string, ctx: OpContext): Promise<void>;
}

/** What the operations act on: the hub's services, and the admin host's own state. */
export interface OperationDeps {
	services: AdminServices;
	internals: Internals;
}

export const NONE: JsonSchema = {
	type: "object",
	additionalProperties: false,
	properties: {},
};

export const obj = (
	properties: Record<string, JsonSchema>,
	required: string[] = [],
): JsonSchema => ({
	type: "object",
	additionalProperties: false,
	required,
	properties,
});

export const INSTANCE = {
	type: "string",
	pattern: "^[a-z0-9][a-z0-9-]{0,63}$",
} as const;

/** An experimental plugin while `experimental` is off: left out of everything the remote shows. */
export const isHidden = (services: AdminServices, pluginId: string) =>
	services.plugins.hidden?.(pluginId) === true;

/** The configured instances the remote shows. */
export const shownInstances = (
	services: AdminServices,
	plugins: HostConfig["plugins"],
) => (plugins ?? []).filter((p) => !isHidden(services, p.plugin));

export function currentConfig(services: AdminServices): HostConfig {
	const snap = services.configFile.read();
	if (!snap.exists) return {};
	try {
		return parseJsonc(snap.text) as HostConfig;
	} catch {
		return {};
	}
}

/** An instance's saved settings, with `settingsFromEnv` applied, as the hub would start it. */
export function savedSettings(
	services: AdminServices,
	p: PluginEntry,
): Record<string, unknown> {
	const settings: Record<string, unknown> = { ...p.settings };
	for (const [name, variable] of Object.entries(p.settingsFromEnv ?? {}))
		if (services.env[variable]) settings[name] = services.env[variable];
	return settings;
}

/** Instances in the running configuration that are not running: turned off, or not started. */
export function stoppedInstances(services: AdminServices) {
	const running = new Set(services.plugins.statuses().map((s) => s.instanceId));
	return shownInstances(services, services.runningConfig().plugins)
		.filter((p) => !running.has(p.instanceId))
		.map((p) => ({
			instanceId: p.instanceId,
			pluginId: p.plugin,
			enabled: p.enabled !== false,
		}));
}

export async function afterCredentialChange(
	services: AdminServices,
	scope: string,
): Promise<string> {
	if (scope === UPDATES_SCOPE) return "used at the next update check";
	if (scope === MQTT_SCOPE) {
		await services.reconnectMqtt();
		return "MQTT reconnected";
	}
	// The shell follows the store itself (main.ts).
	if (scope === WIFI_SCOPE) return "Wi-Fi code";
	const id = scope.slice("plugin:".length);
	if (services.plugins.statuses().some((s) => s.instanceId === id)) {
		await services.reloadInstance(id);
		return `plugin ${id} restarted`;
	}
	return "";
}

export function credentialError(error: unknown): never {
	if (error instanceof CredentialError)
		throw new AdminError(
			error.code,
			error.message,
			error.code === "unavailable" ? 503 : 400,
		);
	throw error;
}
