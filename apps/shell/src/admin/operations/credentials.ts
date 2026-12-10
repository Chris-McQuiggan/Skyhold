import {
	MQTT_SCOPE,
	pluginScope,
	UPDATES_SCOPE,
	WIFI_SCOPE,
} from "../../credentials/resolve";
import type { CredentialRow } from "../contract";
import { AdminError } from "../errors";
import type { AdminServices } from "../services";
import {
	afterCredentialChange,
	credentialError,
	isHidden,
	NONE,
	obj,
	shownInstances,
	type OperationDeps,
	type OperationTable,
} from "./common";

const SCOPE = {
	type: "string",
	pattern: "^(plugin:[a-z0-9][a-z0-9-]{0,63}|hub:[a-z][a-z0-9-]{0,31})$",
} as const;

const CRED_NAME = {
	type: "string",
	pattern: "^[A-Za-z][A-Za-z0-9_-]{0,63}$",
} as const;

/** Where each plugin credential comes from: store, environment or missing. Never values. */
function credentialStatus(services: AdminServices) {
	const config = services.runningConfig();
	const store = services.credentials;
	const stored = new Map(
		(store?.list() ?? []).map((e) => [`${e.scope}/${e.name}`, e.updatedAt]),
	);
	const row = (
		scope: string,
		name: string,
		variable?: string,
	): CredentialRow => {
		const at = stored.get(`${scope}/${name}`);
		stored.delete(`${scope}/${name}`);
		return {
			scope,
			name,
			...(variable ? { variable } : {}),
			source:
				at !== undefined
					? "store"
					: variable && services.env[variable]
						? "env"
						: "missing",
			updatedAt: at ?? null,
		};
	};
	const rows = [
		// The read-only GitHub token for updates (ADR-026).
		row(UPDATES_SCOPE, "token", "SKYHOLD_UPDATES_TOKEN"),
		...(config.mqtt
			? [row(MQTT_SCOPE, "password", "SKYHOLD_MQTT_PASSWORD")]
			: []),
		...(config.wifi && config.wifi.security !== "open"
			? [row(WIFI_SCOPE, "password", "SKYHOLD_WIFI_PASSWORD")]
			: []),
		...shownInstances(services, config.plugins).flatMap((p) =>
			Object.entries(p.credentialsFromEnv ?? {}).map(([name, variable]) =>
				row(pluginScope(p.instanceId), name, variable),
			),
		),
	];
	// A hidden instance's stored entries are not shown either.
	for (const p of config.plugins ?? [])
		if (isHidden(services, p.plugin))
			for (const key of [...stored.keys()])
				if (key.startsWith(`${pluginScope(p.instanceId)}/`)) stored.delete(key);
	// Stored entries that the configuration no longer names.
	for (const key of stored.keys()) {
		const i = key.indexOf("/");
		rows.push(row(key.slice(0, i), key.slice(i + 1)));
	}
	const status = store?.status() ?? {
		mode: "unavailable" as const,
		provider: null,
		count: 0,
		problem: "The credential store could not be opened",
	};
	// Per configured plugin, the key names it reads, which the admin remote suggests, and the
	// connections it declares, each matching a URL setting to its key (ADR-031).
	const shown = shownInstances(services, config.plugins);
	const names = Object.fromEntries(
		shown.flatMap((p) => {
			const known = services.plugins.manifest?.(p.plugin)?.credentials;
			return known ? [[p.plugin, known]] : [];
		}),
	);
	const connections = Object.fromEntries(
		shown.flatMap((p) => {
			const declared = services.plugins.manifest?.(p.plugin)?.connections;
			return declared ? [[p.plugin, declared]] : [];
		}),
	);
	// What each plugin adds and where its key comes from, for its card.
	const about = Object.fromEntries(
		shown.flatMap((p) => {
			const m = services.plugins.manifest?.(p.plugin);
			// Its own text in further languages (ADR-035), chosen by the page.
			const messages = services.plugins.messages?.(p.plugin) ?? {};
			return m?.purpose || m?.help
				? [
						[
							p.plugin,
							{
								...(m.purpose ? { purpose: m.purpose } : {}),
								...(m.help ? { help: m.help } : {}),
								...(Object.keys(messages).length ? { messages } : {}),
							},
						],
					]
				: [];
		}),
	);
	return { storage: status, credentials: rows, names, connections, about };
}

/** The hub's credentials (ADR-014, ADR-028): where each comes from, and setting or clearing one. */
export function credentialOperations({ services }: OperationDeps) {
	return {
		// --- Credentials ---------------------------------------------------------------------
		"credentials.status": {
			args: NONE,
			audit: false,
			run: () => credentialStatus(services),
		},
		"credentials.set": {
			args: obj(
				{
					scope: SCOPE,
					name: CRED_NAME,
					value: { type: "string", minLength: 1, maxLength: 16384 },
				},
				["scope", "name", "value"],
			),
			reauth: true,
			run: async (
				{ scope, name, value }: { scope: string; name: string; value: string },
				ctx,
			) => {
				const store = services.credentials;
				if (!store)
					throw new AdminError(
						"unavailable",
						"The credential store is not available",
						503,
					);
				await store.set(scope, name, value).catch(credentialError);
				ctx.detail = `${scope}/${name}`;
				return { applied: await afterCredentialChange(services, scope) };
			},
		},
		"credentials.clear": {
			args: obj({ scope: SCOPE, name: CRED_NAME }, ["scope", "name"]),
			reauth: true,
			run: async ({ scope, name }: { scope: string; name: string }, ctx) => {
				const store = services.credentials;
				if (!store)
					throw new AdminError(
						"unavailable",
						"The credential store is not available",
						503,
					);
				const cleared = await store.clear(scope, name).catch(credentialError);
				ctx.detail = `${scope}/${name}`;
				return {
					cleared,
					applied: cleared ? await afterCredentialChange(services, scope) : "",
				};
			},
		},
		"credentials.acknowledgePlaintext": {
			args: NONE,
			reauth: true,
			run: () => {
				if (!services.credentials)
					throw new AdminError(
						"unavailable",
						"The credential store is not available",
						503,
					);
				services.credentials.acknowledgePlaintext();
				return services.credentials.status();
			},
		},
	} satisfies Partial<OperationTable>;
}
