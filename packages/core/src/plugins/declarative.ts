/**
 * Declarative plugins (ADR-033): a plugin that is only T3 web widgets has no code and
 * no process. Its manifest lists the declarations; this connection stands in for a plugin process
 * and answers the supervisor from that data alone, so such an instance starts, stops, restarts and
 * reports health like any other, and nothing of the plugin runs.
 *
 * An instance uses one declaration, chosen by its `declaration` setting (default: the first), and
 * keeps it (YouTube D1): given the declaration it was created with, any other refuses `hello`, so
 * a children's instance cannot be switched to a wider one from its settings. Its
 * other settings are the host's per-instance overrides (ADR-010): `name`, `icon`, `zoom`, and
 * `extraOrigins`, which widens a `locked` scope by those origins; and `mobileSite`, which uses
 * the page's mobile site where the declaration offers one (ADR-033). They come only from the host
 * configuration, never from the page.
 */
import {
	JSON_RPC_ERRORS,
	type HelloResult,
	type JsonRpcMessage,
	type WebWidgetDecl,
} from "@skyhold/sdk";
import type { PluginInstanceConfig, SdkConnection } from "./host";

export interface DeclarativeManifest {
	version: string;
	webWidgets: WebWidgetDecl[];
}

/** The settings a declarative instance understands. */
export interface DeclarativeSettings {
	declaration?: string;
	name?: string;
	icon?: string;
	zoom?: number;
	extraOrigins?: string[];
	mobileSite?: boolean;
}

/**
 * The web widget an instance offers: its chosen declaration with the instance's overrides. Throws
 * with a message for the health checklist when the settings name no declaration of the plugin.
 * The core checks the result again (`sanitizeWebWidgets`), as for any plugin's.
 */
export function declarativeWebWidgets(
	manifest: DeclarativeManifest,
	settings: Record<string, unknown>,
	createdAs?: string,
): WebWidgetDecl[] {
	const key = chosenDeclaration(manifest, settings);
	const decl = manifest.webWidgets.find((d) => d.key === key);
	if (!decl)
		throw new Error(
			`No web widget declaration "${String(key)}" (choose one of ${manifest.webWidgets
				.map((d) => d.key)
				.join(", ")})`,
		);
	if (createdAs !== undefined && createdAs !== key)
		throw new Error(
			`This instance was created as "${createdAs}" and cannot become "${key}": add a new instance instead`,
		);
	const s = settings as DeclarativeSettings;
	const out: WebWidgetDecl = structuredClone(decl);
	if (typeof s.name === "string" && s.name.trim()) {
		out.name = s.name.trim().slice(0, 60);
		// People still call it what it is: "Sam's YouTube" is also "YouTube".
		out.names = [decl.name, ...(decl.names ?? [])];
	}
	if (typeof s.icon === "string" && s.icon) out.icon = s.icon;
	if (typeof s.zoom === "number") out.zoom = s.zoom;
	if (s.mobileSite === true) {
		if (!decl.mobileSite)
			throw new Error(
				`"${decl.name}" has no mobile site: remove the mobileSite setting`,
			);
		out.mobile = true;
	}
	if (Array.isArray(s.extraOrigins) && out.scope.kind === "locked") {
		const extra = s.extraOrigins.flatMap((o) => {
			try {
				const u = new URL(String(o));
				return u.protocol === "https:" ? [u.origin] : [];
			} catch {
				return [];
			}
		});
		out.scope = {
			kind: "locked",
			origins: [...new Set([...out.scope.origins, ...extra])],
		};
	}
	return [out];
}

/** The declaration key an instance's settings choose, valid or not. */
export function chosenDeclaration(
	manifest: DeclarativeManifest,
	settings: Record<string, unknown>,
): string | undefined {
	const d = (settings as DeclarativeSettings).declaration;
	return typeof d === "string" ? d : manifest.webWidgets[0]?.key;
}

/** The declaration an instance was created with, which the host keeps for it. */
export interface DeclarationRecord {
	createdAs?: string;
	/** Called on the first successful `hello` with none kept, to keep the declaration used. */
	keep?(key: string): void;
}

/** A connection that answers `hello`, `heartbeat` and `shutdown` from the manifest. */
export function declarativeConnection(
	manifest: DeclarativeManifest,
	config: PluginInstanceConfig,
	record: DeclarationRecord = {},
): SdkConnection {
	const listeners: Array<(m: unknown) => void> = [];
	let alive = true;
	const answer = (m: JsonRpcMessage) =>
		queueMicrotask(() => {
			if (alive) for (const l of listeners) l(m);
		});
	return {
		send(message) {
			const m = message as {
				id?: string | number;
				method?: string;
			};
			if (!alive || m.id === undefined || typeof m.method !== "string") return;
			const reply = (result: unknown) =>
				answer({ jsonrpc: "2.0", id: m.id!, result });
			const fail = (code: number, text: string) =>
				answer({
					jsonrpc: "2.0",
					id: m.id!,
					error: { code, message: text },
				});
			switch (m.method) {
				case "hello": {
					let webWidgets: WebWidgetDecl[];
					try {
						webWidgets = declarativeWebWidgets(
							manifest,
							config.settings,
							record.createdAs,
						);
					} catch (error) {
						return fail(
							JSON_RPC_ERRORS.invalidParams,
							(error as Error).message,
						);
					}
					// Unrecorded, the instance could later be switched: refuse rather than run so.
					if (record.createdAs === undefined)
						try {
							record.keep?.(webWidgets[0]!.key);
						} catch {
							return fail(
								JSON_RPC_ERRORS.internal,
								"Could not record the instance's declaration",
							);
						}
					const result: HelloResult = {
						pluginId: config.pluginId,
						version: manifest.version,
						provides: [],
						webWidgets,
					};
					return reply(result);
				}
				case "heartbeat":
				case "shutdown":
					return reply("ok");
				default:
					return fail(
						JSON_RPC_ERRORS.methodNotFound,
						`Unknown method ${m.method}`,
					);
			}
		},
		onMessage: (l) => listeners.push(l),
		// Nothing runs, so nothing exits on its own.
		onExit: () => {},
		kill: () => {
			alive = false;
		},
	};
}
