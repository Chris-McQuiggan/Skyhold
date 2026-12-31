/**
 * The admin services backed by the running hub (main process). Each call goes to the service that
 * owns the data, the same one the panel's commands use, so an admin change shows on the panel at
 * once (ADR-031 decision 4).
 */
import { readdir, stat, statfs } from "node:fs/promises";
import { readFileSync, readdirSync } from "node:fs";
import {
	cpus,
	freemem,
	hostname,
	loadavg,
	release,
	totalmem,
	uptime,
} from "node:os";
import { join } from "node:path";
import {
	DOCUMENT_VERSIONS,
	type AdminRemoteState,
	type Core,
	type DocumentStore,
	type InstanceStatus,
	type PlatformAdapter,
	type RecordedMounting,
	DEFAULT_MOUNTING,
	isConfigurable,
} from "@skyhold/core";
import { backupService } from "./backup-service";
import type { HelperClient } from "../system/helper-client";
import type { HubSatellite } from "../satellite";
import type { KioskSettings } from "../system/kiosk-settings";
import { osUpdates } from "../system/os-updates";
import type { Updater } from "../system/updater";
import { envOverrides, type HostConfig } from "../config";
import type { ConfigFile } from "../config-file";
import type { CredentialStore } from "../credentials/store";
import { pluginHidden, reloadPlugin, type PluginEnvironment } from "../plugins";
import { isDeclarative } from "../plugin-manifest";
import type { ConfigChange } from "./config-change";
import { diagnosticsBundle } from "./operations";
import type { LookupParams, LookupResult, SignInResult } from "@skyhold/core";
import type {
	HostStats,
	PanelView,
	ProbeResult,
	SignInMethod,
	UpdatesStatus,
	WebInstance,
	WidgetsView,
} from "./contract";
import type { AdminServices, SignInStep } from "./services";

export interface HubDeps {
	core: Core;
	version: string;
	startedAt: number;
	dataDir: string;
	configFile: ConfigFile;
	getConfig(): HostConfig;
	setConfig(config: HostConfig): void;
	credentials: CredentialStore | null;
	pluginEnv: PluginEnvironment;
	restartMqtt(): Promise<void>;
	restartAdmin(): void;
	restartHub(): Promise<void>;
	platform: PlatformAdapter;
	compactDatabase(): void;
	/** The updater (ADR-026) and the system helper (ADR-032), where they exist. */
	updater?: Updater | null;
	helper?: HelperClient | null;
	/** Kiosk settings, in the kiosk with the helper installed. */
	kiosk?: KioskSettings | null;
	/** The hub's own voice satellite (ADR-048), where the package can have one. */
	satellite?: HubSatellite | null;
	documents: DocumentStore;
	/** A consistent copy of the database (SQLite's backup API). */
	backupDb(path: string): Promise<void>;
	/** Stop the core before a restore writes its documents. */
	stopCore(): void;
	remoteState(): AdminRemoteState;
	probe?(
		pluginId: string,
		settings: Record<string, unknown>,
		credentials: Record<string, string>,
	): Promise<ProbeResult>;
	/** Choices for a settings form (ADR-031). */
	lookup?(
		pluginId: string,
		instanceId: string,
		params: Omit<LookupParams, "dataDir">,
	): Promise<LookupResult>;
	/** Empty a web widget instance's partition (ADR-014, ADR-031). */
	clearSiteData?(instanceId: string): Promise<void>;
	/** Plugin sign-in (ADR-031). */
	signInMethods?(pluginId: string): readonly SignInMethod[];
	signIn?(
		pluginId: string,
		instanceId: string,
		params: SignInStep,
	): Promise<SignInResult>;
	env?: NodeJS.ProcessEnv;
}

/**
 * Configured instances that have web widget partitions: those whose last start declared web
 * widgets, and every instance of a declarative plugin (enabled or not).
 */
export function webInstances(
	config: HostConfig,
	statuses: InstanceStatus[],
	entries: Record<string, string>,
): WebInstance[] {
	const byId = new Map(statuses.map((s) => [s.instanceId, s]));
	return (config.plugins ?? []).flatMap((p) => {
		const apps = (byId.get(p.instanceId)?.webWidgets ?? []).map((w) => w.name);
		const entry = entries[p.plugin];
		if (!apps.length && !(entry && isDeclarative(entry))) return [];
		return [{ instanceId: p.instanceId, plugin: p.plugin, apps }];
	});
}

async function sizeOf(path: string): Promise<number> {
	try {
		const s = await stat(path);
		if (!s.isDirectory()) return s.size;
		let total = 0;
		for (const name of await readdir(path))
			total += await sizeOf(join(path, name));
		return total;
	} catch {
		return 0;
	}
}

function cpuTemperature(): number | null {
	try {
		let max: number | null = null;
		for (const zone of readdirSync("/sys/class/thermal")) {
			if (!zone.startsWith("thermal_zone")) continue;
			const milli = Number(
				readFileSync(`/sys/class/thermal/${zone}/temp`, "utf8").trim(),
			);
			if (Number.isFinite(milli))
				max = Math.max(max ?? -Infinity, milli / 1000);
		}
		return max;
	} catch {
		return null;
	}
}

/** What each provider offers a glance-only app to choose from (ADR-034): ids and names only. */
function sourceItems(state: Core["state"]): WidgetsView["items"] {
	const merged = (capability: string) =>
		Object.entries(state.get("plugins.byInstance") ?? {}).flatMap(
			([instance, entries]) => {
				let at: unknown = entries;
				for (const part of capability.split("."))
					at = (at as Record<string, unknown> | undefined)?.[part];
				const data = (at as { data?: Record<string, unknown> } | undefined)
					?.data;
				return data ? [{ instance, data }] : [];
			},
		);
	const list = (capability: string, key: string) =>
		merged(capability).flatMap(({ instance, data }) =>
			(
				(data[key] ?? []) as Array<{
					id?: string;
					name: string;
				}>
			).map((i) => ({ instance, id: i.id ?? i.name, name: i.name })),
		);
	return {
		"travel.time": list("travel.time", "destinations"),
		"transit.status": list("transit.status", "lines"),
		"transit.departures": list("transit.departures", "boards"),
	};
}

/**
 * The Apps page's view of the core's published state. `settings.widgets` and `widgets.types` are
 * objects keyed by id (in order: defaults first, then additions), not arrays.
 */
/** What the panel's settings depend on, as the core publishes it (admin `panel.read`). */
export function panelView(
	state: Core["state"],
	defaults: RecordedMounting,
): PanelView {
	return {
		defaults,
		mounting: state.get("layout.mounting") ?? {
			...DEFAULT_MOUNTING,
		},
		zones: state.get("layout.zones") ?? null,
		dockPx: state.get("layout.dockPx") ?? 0,
		sounds: state.get("settings.sounds")?.files ?? [],
		timers: state.get("timers.source"),
	};
}

export function widgetsView(state: Core["state"]): WidgetsView {
	const configured = state.get("settings.widgets") ?? {};
	const types = state.get("widgets.types") ?? {};
	return {
		configured: Object.values(configured),
		types: Object.values(types)
			.filter((t) => isConfigurable(t))
			.map((t) => ({
				type: t.type,
				icon: t.icon,
				requires: t.requires,
				...(t.optional ? { optional: t.optional } : {}),
				...(t.name ? { name: t.name } : {}),
				...(t.launchable ? {} : { glanceOnly: true as const }),
				// A web widget's instance, to tell two apps of the same name apart.
				...(t.web ? { instanceId: t.web.instanceId } : {}),
			})),
		available: state.get("widgets.available") ?? [],
		items: sourceItems(state),
	};
}

export function hubServices(d: HubDeps): AdminServices {
	const env = d.env ?? process.env;
	const os = osUpdates();
	const updates: UpdatesStatus = {
		installed: d.version,
		available: false,
		checkedAt: null,
		canInstall: false,
		canRollback: false,
	};
	const hostStats = async (): Promise<HostStats> => {
		let disk: HostStats["disk"] = null;
		try {
			const s = await statfs(d.dataDir);
			disk = { freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize };
		} catch {
			// No figure for this file system.
		}
		return {
			uptimeSec: Math.round(uptime()),
			processUptimeSec: Math.round(process.uptime()),
			loadAverage: loadavg(),
			memory: { totalBytes: totalmem(), freeBytes: freemem() },
			disk,
			cpuTemperatureC: cpuTemperature(),
		};
	};
	type Health = ReturnType<AdminServices["health"]>;
	const health = (): Health => ({
		items: d.core.state.get("health.items") ?? {},
		overall: d.core.state.get("health.overall") ?? "ok",
	});
	const services: AdminServices = {
		version: d.version,
		startedAt: d.startedAt,
		configFile: d.configFile,
		runningConfig: d.getConfig,
		applyConfig: async (next, change: ConfigChange) => {
			const effective = envOverrides(structuredClone(next), env);
			d.setConfig(effective);
			const applied: string[] = [];
			const instances = new Set(change.instances);
			// Turning experimental features on or off starts or stops experimental plugins.
			if (change.paths.includes("experimental"))
				for (const p of effective.plugins ?? [])
					if (d.pluginEnv.experimental?.has(p.plugin))
						instances.add(p.instanceId);
			for (const id of instances) {
				await reloadPlugin(d.core, effective, d.pluginEnv, id);
				applied.push(`plugin ${id}`);
			}
			if (change.paths.some((p) => p.startsWith("displayPower")))
				applied.push("display power");
			if (change.paths.some((p) => p.startsWith("notifications")))
				applied.push("notifications and alarms");
			if (change.paths.some((p) => p.startsWith("wifi")))
				applied.push("Wi-Fi code");
			if (change.mqtt) {
				await d.restartMqtt();
				applied.push("MQTT");
			}
			if (change.admin) {
				// After this response has gone out.
				setTimeout(() => d.restartAdmin(), 500);
				applied.push("admin remote");
			}
			return { applied, restartRequired: change.restartFields };
		},
		credentials: d.credentials,
		reloadInstance: (id) =>
			reloadPlugin(d.core, d.getConfig(), d.pluginEnv, id),
		reconnectMqtt: () => d.restartMqtt(),
		env,
		pin: d.core.pin,
		settings: d.core.settings,
		audio: {
			read: async () => {
				await d.core.audioOutput.refresh();
				return d.core.audioOutput.current();
			},
			select: async (id) => {
				await d.core.audioOutput.select(id);
				return d.core.audioOutput.current();
			},
		},
		widgets: { read: () => widgetsView(d.core.state) },
		layouts: d.core.widgets,
		panel: {
			read: () => panelView(d.core.state, d.core.widgets.mountingDefaults()),
		},
		plugins: {
			statuses: () => d.core.plugins.statuses(),
			bundled: () =>
				Object.keys(d.pluginEnv.entries)
					.filter((id) => !pluginHidden(d.pluginEnv, d.getConfig(), id))
					.sort(),
			hidden: (id) => pluginHidden(d.pluginEnv, d.getConfig(), id),
			manifest: (id) => {
				const m = d.pluginEnv.manifests[id];
				return m?.ok ? m.manifest : undefined;
			},
			messages: (id) => {
				const m = d.pluginEnv.manifests[id];
				return (m?.ok && m.messages) || {};
			},
			restart: (id) => d.core.plugins.restart(id),
			soundControl: () => d.core.state.get("widgets.webSound") ?? {},
			...(d.probe ? { probe: d.probe } : {}),
			...(d.lookup ? { lookup: d.lookup } : {}),
			...(d.signIn && d.signInMethods
				? { signIn: d.signIn, signInMethods: d.signInMethods }
				: {}),
		},
		...(d.clearSiteData
			? {
					web: {
						instances: () =>
							webInstances(
								d.getConfig(),
								d.core.plugins.statuses(),
								d.pluginEnv.entries,
							).filter(
								(w) => !pluginHidden(d.pluginEnv, d.getConfig(), w.plugin),
							),
						clearSiteData: d.clearSiteData,
					},
				}
			: {}),
		health,
		onHealth: (listener) => d.core.state.subscribe("health", () => listener()),
		logs: d.core.logs,
		system: {
			restartHub: d.restartHub,
			...(d.helper ? { reboot: () => d.platform.system.reboot() } : {}),
			osUpdates: os.read,
			updatesStatus: async () => d.core.system.updates() ?? { ...updates },
			checkUpdates: async () => {
				await d.updater?.check();
				return d.core.system.updates() ?? { ...updates, checkedAt: Date.now() };
			},
			...(d.updater
				? {
						skipUpdate: (version: string, skip: boolean) =>
							d.core.system.skip(version, skip),
					}
				: {}),
			...(d.helper && d.updater
				? {
						installUpdate: () => d.updater!.install(),
						rollback: () => d.updater!.rollback(),
						journal: (since: number) =>
							d.helper!.call<string[]>("logs.journal", { since }),
					}
				: {}),
		},
		...(d.kiosk ? { kiosk: d.kiosk } : {}),
		...(d.satellite ? { satellite: d.satellite } : {}),
		hostStats,
		remoteState: d.remoteState,
		storage: {
			summary: async () => {
				const parts = [
					{ id: "database", bytes: 0 },
					{ id: "configHistory", bytes: 0 },
					{ id: "credentials", bytes: 0 },
					{ id: "plugins", bytes: await sizeOf(join(d.dataDir, "plugins")) },
					{
						id: "snapshots",
						bytes: await sizeOf(join(d.dataDir, "snapshots")),
					},
					{
						id: "webPartitions",
						bytes: await sizeOf(join(d.dataDir, "Partitions")),
					},
				];
				for (const suffix of ["", "-wal", "-shm"])
					parts[0]!.bytes += await sizeOf(
						join(d.dataDir, `skyhold.db${suffix}`),
					);
				for (const h of d.configFile.history()) parts[1]!.bytes += h.size;
				for (const f of ["credentials.bin", "credentials.json"])
					parts[2]!.bytes += await sizeOf(join(d.dataDir, f));
				let freeBytes: number | null = null;
				try {
					const s = await statfs(d.dataDir);
					freeBytes = s.bavail * s.bsize;
				} catch {
					// No figure for this file system.
				}
				return { dataDir: d.dataDir, parts, freeBytes };
			},
			compactDatabase: async () => d.compactDatabase(),
		},
		backup: backupService({
			dataDir: d.dataDir,
			documents: d.documents,
			backupDb: d.backupDb,
			configFile: d.configFile,
			credentials: d.credentials,
			appVersion: d.version,
			instanceId: () => d.core.instanceId,
			hostname: hostname(),
			documentVersions: DOCUMENT_VERSIONS,
			flush: () => d.core.flushPersistence(),
			stopCore: d.stopCore,
			restartHub: d.restartHub,
			log: d.core.log.child("backup"),
		}),
		diagnostics: async () => {
			const config = d.getConfig();
			const creds = d.credentials?.list() ?? [];
			return diagnosticsBundle({
				generatedAt: new Date().toISOString(),
				versions: {
					app: d.version,
					electron: process.versions.electron ?? null,
					node: process.versions.node,
					chrome: process.versions.chrome ?? null,
					kernel: release(),
					platform: process.platform,
					arch: process.arch,
				},
				hardware: {
					cpus: cpus().length,
					cpuModel: cpus()[0]?.model ?? null,
					memoryBytes: totalmem(),
				},
				config: {
					...config,
					// The household's network name stays out of the bundle.
					wifi: config.wifi ? "[set]" : undefined,
					admin: config.admin
						? {
								...config.admin,
								allowFrom: "[omitted]",
								proxy: config.admin.proxy ? "[set]" : null,
							}
						: undefined,
					plugins: config.plugins?.map((p) => ({
						...p,
						credentials: Object.fromEntries(
							Object.entries(p.credentialsFromEnv ?? {}).map(([name, v]) => [
								name,
								creds.some(
									(c) =>
										c.scope === `plugin:${p.instanceId}` && c.name === name,
								) || env[v]
									? "set"
									: "not set",
							]),
						),
					})),
				},
				credentialStorage: d.credentials?.status() ?? null,
				health: health(),
				plugins: d.core.plugins.statuses(),
				host: await hostStats(),
				// Addresses (admin sign-ins) stay out of the bundle.
				log: d.core.logs
					.list()
					.map((e) =>
						e.data && typeof e.data === "object" && "address" in e.data
							? { ...e, data: { ...e.data, address: "[omitted]" } }
							: e,
					),
			});
		},
	};
	return services;
}
