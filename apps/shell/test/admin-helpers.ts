/** Test doubles for the admin host: services backed by a temporary directory and fakes. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	LogBuffer,
	MemoryDocumentStore,
	type AudioOutputState,
	type HealthItem,
	type Settings,
} from "@skyhold/core";
import { writeFileSync } from "node:fs";
import { backupService } from "../src/admin/backup-service";
import { adminSettings } from "../src/admin/config";
import { AdminHost } from "../src/admin/host";
import type { RequestContext } from "../src/admin/protocol";
import type { AdminServices } from "../src/admin/services";
import { ConfigFile } from "../src/config-file";
import { parseJsonc, type HostConfig } from "../src/config";
import { CredentialStore } from "../src/credentials/store";

export const INITIAL = "initial-password-123";
export const NEW_PASSWORD = "a much better password";
/** What the harness's voice assistant says its pairing codes look like. */
export const PAIRING = {
	prefix: "seneschal:",
	settings: ["url", "fingerprint"],
	key: "token",
};

export interface Harness {
	host: AdminHost;
	services: AdminServices;
	calls: string[];
	clock: { t: number };
	dir: string;
	documents: MemoryDocumentStore;
	logs: LogBuffer;
	cleanup(): void;
	ctx(extra?: Partial<RequestContext>): RequestContext;
	signIn(password?: string): Promise<string>;
	/** Sign in with the initial password, change it, and return a ready session id. */
	ready(): Promise<string>;
	op(
		session: string,
		op: string,
		args?: unknown,
	): ReturnType<AdminHost["handle"]>;
}

export async function harness(
	options: { env?: NodeJS.ProcessEnv; config?: HostConfig } = {},
): Promise<Harness> {
	const dir = mkdtempSync(join(tmpdir(), "sky-admin-"));
	const clock = { t: 1_000_000 };
	const now = () => clock.t;
	const calls: string[] = [];
	let audio: AudioOutputState = {
		sinks: [
			{ id: "hdmi", name: "HDMI", isDefault: true },
			{ id: "jack", name: "Headphones", isDefault: false },
		],
		chosen: null,
		volume: 60,
		missing: false,
		failed: false,
		volumeFailed: false,
		volumes: { media: 100, alarms: 100, notifications: 100, assistant: 100 },
	};
	const documents = new MemoryDocumentStore(now);
	const logs = new LogBuffer(1000, now);
	const env: NodeJS.ProcessEnv = options.env ?? {
		SKYHOLD_ADMIN_PASSWORD: INITIAL,
		HA_TOKEN: "env-token",
	};
	const configFile = new ConfigFile(join(dir, "config.jsonc"), now);
	const initialConfig: HostConfig = options.config ?? {
		plugins: [
			{
				instanceId: "ha",
				plugin: "home-assistant",
				settingsFromEnv: { url: "HA_URL" },
				credentialsFromEnv: { token: "HA_TOKEN" },
				settings: {},
			},
		],
	};
	configFile.write(
		ConfigFile.render(initialConfig),
		configFile.read().revision,
	);
	const credentials = await CredentialStore.open({
		dir,
		provider: null,
		allowPlaintext: true,
	});
	let settings = {
		locale: "en-GB",
		theme: "auto",
		widgets: [],
		pinnedApps: ["photos"],
	} as unknown as Settings;
	let pinSet = false;
	const LAYOUT_IDS = ["ambient", "working"];
	const customLayouts = new Set<string>();
	const unknownLayout = () =>
		Object.assign(new Error("No such layout"), { code: "unknown-layout" });
	const layoutView = (layoutId: string) => {
		const custom = customLayouts.has(layoutId);
		const template = {
			id: layoutId,
			kind: layoutId as "ambient" | "working",
			bands: [],
		};
		return {
			layoutId,
			kind: template.kind,
			custom,
			setAt: custom ? 1 : null,
			default: template,
			saved: template,
			savedIsDefault: true,
			defaultIsPackaged: !custom,
		};
	};
	const health: Record<string, HealthItem> = {};
	const running = () => parseJsonc(configFile.read().text) as HostConfig;
	const services: AdminServices = {
		version: "0.0.0-test",
		startedAt: 0,
		configFile,
		runningConfig: running,
		applyConfig: async (_next, change) => {
			calls.push(`apply:${change.paths.join(",")}`);
			for (const id of change.instances) calls.push(`apply-instance:${id}`);
			return { applied: [], restartRequired: [] };
		},
		credentials,
		reloadInstance: async (id) => void calls.push(`reload:${id}`),
		reconnectMqtt: async () => void calls.push("mqtt"),
		env,
		pin: {
			adminStatus: () => ({ set: pinSet, lockedOutUntil: null, failures: 0 }),
			adminSet: async (pin) => {
				calls.push(`pin.set:${pin.length}`);
				pinSet = true;
			},
			reset: () => {
				calls.push("pin.reset");
				pinSet = false;
			},
			clearLockout: () => void calls.push("pin.clearLockout"),
		},
		audio: {
			read: async () => audio,
			select: async (id) => {
				calls.push(`audio:${id ?? "automatic"}`);
				if (id !== null && !audio.sinks.some((x) => x.id === id))
					throw Object.assign(new Error("No such audio output"), {
						code: "unknown-output",
					});
				audio = {
					...audio,
					chosen: id,
					sinks: audio.sinks.map((x) => ({
						...x,
						isDefault: id === null ? x.id === "hdmi" : x.id === id,
					})),
				};
				return audio;
			},
		},
		settings: {
			get: () => settings,
			update: (patch) => {
				calls.push(`settings:${Object.keys(patch).join(",")}`);
				return (settings = { ...settings, ...patch });
			},
		},
		layouts: {
			layoutDefaults: () => [layoutView("ambient"), layoutView("working")],
			setLayoutDefault: (layoutId) => {
				if (!LAYOUT_IDS.includes(layoutId)) throw unknownLayout();
				calls.push(`layouts.set:${layoutId}`);
				customLayouts.add(layoutId);
				return layoutView(layoutId);
			},
			resetLayoutDefault: (layoutId) => {
				if (!LAYOUT_IDS.includes(layoutId)) throw unknownLayout();
				calls.push(`layouts.reset:${layoutId}`);
				customLayouts.delete(layoutId);
				return layoutView(layoutId);
			},
			fitZones: ({ stretchBottomPx, adultBottomPx }) => {
				calls.push(`layouts.fit:${stretchBottomPx},${adultBottomPx}`);
				return { changed: 1 };
			},
		},
		panel: {
			read: () => ({
				defaults: { topEdgeCm: 200, activeHeightCm: 121 },
				mounting: {
					topEdgeCm: 200,
					activeHeightCm: 121,
					canvasWidthPx: 1080,
					canvasHeightPx: 1920,
					stretchFromCm: 180,
					sharedBelowCm: 115,
				},
				zones: {
					stretch: { topPx: 0, bottomPx: 480 },
					adult: { topPx: 480, bottomPx: 1350 },
					shared: { topPx: 1350, bottomPx: 1920 },
				},
				dockPx: 184,
				sounds: [{ id: "bell.mp3", name: "bell" }],
				timers: {
					list: null,
					why: "no-assistant",
					assistant: false,
					lists: [],
				},
			}),
		},
		widgets: {
			read: () => ({
				configured: [],
				types: [{ type: "photos", icon: "image", requires: ["photos"] }],
				available: [],
				items: {},
			}),
		},
		plugins: {
			bundled: () => [
				"home-assistant",
				"jellyfin",
				"mealie",
				"seneschal",
				"uk-transit",
			],
			manifest: (id: string) =>
				withApi(
					id === "home-assistant"
						? {
								credentials: ["token"],
								commandRequests: ["notify.raise", "timers.start"],
								defaultSettings: { calendarDays: 62 },
								purpose: "Home Assistant on the hub",
								help: { text: "Create a token", url: "https://ha.test/docs" },
							}
						: id === "jellyfin"
							? { credentials: ["accessToken", "token"], media: true }
							: id === "uk-transit"
								? {
										credentials: ["railKey", "tflKey"],
										connections: [
											{
												id: "rail-board",
												name: "Live Departure Board",
												key: "railKey",
												url: "railBoardUrl",
												origin: "https://api1.raildata.org.uk",
												optional: true as const,
											},
											{
												id: "tfl",
												name: "TfL",
												key: "tflKey",
												optional: true as const,
											},
										],
									}
								: id === "mealie"
									? {
											credentials: ["token"],
											network: [{ setting: "url" }],
											settings: {
												type: "object" as const,
												additionalProperties: false,
												properties: {
													url: { type: "string" as const },
													refreshMinutes: {
														type: "integer" as const,
														minimum: 1,
														maximum: 1440,
													},
												},
											},
										}
									: id === "seneschal"
										? {
												kinds: ["voice" as const],
												credentials: ["token"],
												commandRequests: ["widget.open"],
												pairing: PAIRING,
											}
										: undefined,
				),
			lookup: async (
				id: string,
				instanceId: string,
				params: {
					kind: string;
					query?: string;
					settings: Record<string, unknown>;
					credentials: Record<string, string>;
				},
			) => {
				calls.push(
					`lookup:${id}:${instanceId}:${params.kind}:${params.query ?? ""}:${Object.keys(params.credentials).join(",")}`,
				);
				return {
					ok: true as const,
					items: [{ id: "nr:ECR", name: "East Croydon" }],
				};
			},
			probe: async (
				id: string,
				settings: Record<string, unknown>,
				credentials: Record<string, string>,
			) => {
				calls.push(
					`probe:${id}:${JSON.stringify(settings)}:${Object.keys(credentials).join(",")}`,
				);
				// Like UK Transit: a result for each connection with its key, and TfL always.
				if (id !== "uk-transit") return { ok: true };
				const connections = [
					...(credentials.railKey ? [{ id: "rail-board", ok: true }] : []),
					{
						id: "tfl",
						ok: false,
						code: "auth" as const,
						message: "TfL refused",
					},
				];
				return { ok: false, code: "auth" as const, connections };
			},
			soundControl: () => ({ jf: "muted" as const }),
			statuses: () => [
				{
					instanceId: "ha",
					pluginId: "home-assistant",
					status: "ok",
					restarts: 0,
					provides: [],
					queries: [],
					media: false,
					commands: [],
				},
			],
			restart: async (id) => {
				if (id !== "ha") throw new Error("unknown");
				calls.push(`restart:${id}`);
			},
		},
		health: () => ({ items: health, overall: "ok" }),
		onHealth: () => () => {},
		logs,
		system: {
			restartHub: async () => void calls.push("restartHub"),
			updatesStatus: async () => ({
				installed: "0.0.0",
				available: false,
				checkedAt: null,
				canInstall: false,
				canRollback: false,
			}),
			checkUpdates: async () => ({
				installed: "0.0.0",
				available: false,
				checkedAt: now(),
				canInstall: false,
				canRollback: false,
			}),
			osUpdates: async () => ({
				supported: true,
				automatic: true,
				lastSuccessAt: now(),
				lastRun: null,
				listsUpdatedAt: now(),
				pending: { total: 1, security: 1, packages: ["libssl3t64"] },
				reboot: { required: true, reasons: ["kernel"] },
				bootedAt: 0,
				checkedAt: now(),
			}),
		},
		hostStats: async () => ({
			uptimeSec: 1,
			processUptimeSec: 1,
			loadAverage: [0, 0, 0],
			memory: { totalBytes: 1, freeBytes: 1 },
			disk: null,
			cpuTemperatureC: null,
		}),
		remoteState: () => ({ state: "on", urls: [] }),
		storage: {
			summary: async () => ({ dataDir: dir, parts: [], freeBytes: null }),
			compactDatabase: async () => void calls.push("compact"),
		},
		backup: backupService({
			dataDir: dir,
			documents,
			backupDb: async (path) =>
				writeFileSync(
					path,
					JSON.stringify(
						Object.fromEntries(
							documents.list().map((k) => [k, documents.read(k)]),
						),
					),
				),
			configFile,
			credentials,
			appVersion: "1.0.0",
			instanceId: () => "test-hub",
			hostname: "test-host",
			documentVersions: {
				settings: 1,
				widgets: 1,
				photos: 1,
				pin: 1,
				timers: 1,
			},
			flush: () => void calls.push("flush"),
			stopCore: () => void calls.push("stopCore"),
			restartHub: async () => void calls.push("restartHub"),
			log: logs.logger("backup"),
			now,
			restartDelayMs: 0,
		}),
		diagnostics: async () => Buffer.from("{}"),
	};
	const host = new AdminHost({
		services,
		documents,
		settings: () => adminSettings(running().admin),
		log: logs.logger("admin"),
		now,
		iterations: 1000,
	});
	const ctx = (extra: Partial<RequestContext> = {}): RequestContext => ({
		peer: "192.168.1.10",
		address: "192.168.1.10",
		viaProxy: false,
		userAgent: "test",
		...extra,
	});
	const signIn = async (password = INITIAL) => {
		const r = await host.handle(ctx(), {
			kind: "login",
			username: "admin",
			password,
		});
		if (!r.ok || !r.setSession)
			throw new Error(`sign-in failed: ${JSON.stringify(r)}`);
		return r.setSession;
	};
	const h: Harness = {
		host,
		services,
		calls,
		clock,
		dir,
		documents,
		logs,
		cleanup: () => rmSync(dir, { recursive: true, force: true }),
		ctx,
		signIn,
		ready: async () => {
			const s = await signIn();
			const r = await host.handle(ctx({ sessionId: s }), {
				kind: "password",
				current: INITIAL,
				next: NEW_PASSWORD,
			});
			if (!r.ok) throw new Error(`change failed: ${JSON.stringify(r)}`);
			return s;
		},
		op: (session, op, args = {}) =>
			host.handle(ctx({ sessionId: session }), { kind: "op", op, args }),
	};
	return h;
}

/** A test manifest with the API version every manifest declares (ADR-035). */
function withApi<T extends object>(
	m: T | undefined,
): (T & { apiVersion: { major: number; minor: number } }) | undefined {
	return m && { apiVersion: { major: 1, minor: 0 }, ...m };
}
