/**
 * Electron main process (design 3.1, ADR-003). Hosts the headless core, the UI view and the
 * bridge between them. Runs windowed with the dev-stub adapter on a development desktop, and
 * fullscreen in kiosk mode under sway on an appliance (`--kiosk` or SKYHOLD_KIOSK=1; ADR-027).
 */
import { existsSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	createCore,
	type Core,
	type LogEntry,
	type PlatformAdapter,
	type UpdateInfo,
	DOCUMENT_VERSIONS,
} from "@skyhold/core";
import { connectMqttBridge } from "@skyhold/core/mqtt";
import { SqliteDocumentStore } from "@skyhold/core/store/sqlite";
import {
	app,
	BaseWindow,
	ipcMain,
	MessageChannelMain,
	net,
	protocol,
	Menu,
	safeStorage,
	screen,
	session,
	WebContentsView,
} from "electron";
import { toBridgePort } from "./bridge-port";
import { hostConfigPath, loadHostConfig, type HostConfig } from "./config";
import { startAdmin } from "./admin/start";
import type { SignInMethod } from "./admin/contract";
import {
	DEFAULT_DISCOVERY_PREFIX,
	DEFAULT_NOTIFICATION_POLICY,
	message,
} from "@skyhold/core";
import { HOST_DEFAULTS } from "./config-defaults";
import { applyPendingUndo } from "./backup";
import {
	limitsFor,
	MemoryWatch,
	SAMPLE_MS as MEMORY_SAMPLE_MS,
} from "./plugin-memory";
import { watchGc } from "./gc-watch";
import { ConfigFile } from "./config-file";
import { openCredentialStore } from "./credentials/host";
import {
	mqttPassword,
	UPDATES_SCOPE,
	wifiPassword,
} from "./credentials/resolve";
import type { CredentialStore } from "./credentials/store";
import { STABLE_MS, StartupGuard } from "./startup-guard";
import { createDevStub } from "./platform/dev-stub";
import { createLinuxKiosk } from "./platform/linux-kiosk";
import { canHaveSatellite, hubSatellite } from "./satellite";
import { findHelper, type HelperClient } from "./system/helper-client";
import { kioskSettings } from "./system/kiosk-settings";
import { RELEASE_KEY_PATH, Updater } from "./system/updater";
import { debianArch } from "@skyhold/system/verify";
import {
	currentInstanceConfig,
	startPlugins,
	type PluginEnvironment,
} from "./plugins";
import { utilityLauncher } from "./plugin-launcher";
import {
	bundledLauncher,
	readManifests,
	validManifests,
} from "./plugin-manifest";
import { isAllowedUiNavigation, resolveUiAsset, UI_SCHEME } from "./security";
import { mediaRequestOf, toWebResponse } from "./media";
import { soundFileOf, watchSounds } from "./sounds";
import { clearSiteData, startWebViews } from "./web-views";
import { widgetTypeNames } from "./widget-names";
import { idlePolicyFrom } from "./display-power";
import {
	alarmRingPolicyFrom,
	keepInterruptsFrom,
	notificationTimeoutsFrom,
} from "./notification-timeouts";
import { copyInWorker } from "./snapshot-copy";

const here = dirname(fileURLToPath(import.meta.url));
const kiosk =
	process.argv.includes("--kiosk") || process.env.SKYHOLD_KIOSK === "1";
const devUiUrl = process.env.SKYHOLD_UI_URL;
const uiRoot = join(here, "../../ui/dist");
/** User alarm sounds (design 4.5), in the app data directory. */
const soundsDir = () => join(app.getPath("userData"), "sounds");
// SKYHOLD_FAIL=clock,recipes forces those widgets to fail, to check fail-soft behaviour.
// SKYHOLD_DEBUG=1 exposes the page's UI-channel invoke for scripted checks (never in kiosk).
const query = new URLSearchParams();
if (process.env.SKYHOLD_FAIL) query.set("fail", process.env.SKYHOLD_FAIL);
if (process.env.SKYHOLD_DEBUG === "1" && !kiosk) query.set("debug", "1");
const uiUrl =
	(devUiUrl ?? `${UI_SCHEME}://ui/index.html`) +
	(query.size ? `?${query}` : "");
const userData = process.env.SKYHOLD_DATA_DIR;
if (userData) app.setPath("userData", userData);

// The renderer is served from a privileged custom scheme rather than file://, which cannot
// load ES modules and has an opaque origin.
protocol.registerSchemesAsPrivileged([
	{
		scheme: UI_SCHEME,
		// `stream` lets media elements stream and seek plugin video (ADR-019).
		privileges: {
			standard: true,
			secure: true,
			supportFetchAPI: true,
			stream: true,
		},
	},
]);

/** The most a quit waits for the core to finish before the process ends. */
const SHUTDOWN_MS = 5_000;

if (!app.requestSingleInstanceLock()) {
	console.error(
		"Skyhold is already running; this copy is exiting. Close the other window first.",
	);
	app.quit();
	process.exit(1);
}

/**
 * Every entry the log keeps reaches the journal. The log keeps only what is at or above the
 * level the admin chose (settings `logLevel`), so choosing Debug records debug entries there too.
 */
function logToStdout(entry: LogEntry): void {
	const line = `${new Date(entry.at).toISOString()} ${entry.level.toUpperCase()} [${entry.scope}] ${entry.message}`;
	(entry.level === "error" ? console.error : console.log)(
		entry.data === undefined ? line : `${line} ${JSON.stringify(entry.data)}`,
	);
}

/**
 * MQTT is optional (design 6). The broker and its options come from config.jsonc or the
 * environment; the password from the credential store (`hub:mqtt` / `password`, ADR-014), else
 * SKYHOLD_MQTT_PASSWORD (ADR-028).
 */
function startMqtt(
	core: Core,
	config: HostConfig,
	credentials: CredentialStore | null,
) {
	const mqtt = config.mqtt;
	if (!mqtt) return null;
	core.notifications.setPolicy({
		mqttAlarmAllowlist:
			mqtt.alarmAllowlist?.map((user) => `mqtt:${user}`) ??
			DEFAULT_NOTIFICATION_POLICY.mqttAlarmAllowlist,
		allowUnidentifiedAlarms:
			mqtt.allowUnidentifiedAlarms ??
			DEFAULT_NOTIFICATION_POLICY.allowUnidentifiedAlarms,
	});
	if (mqtt.allowUnidentifiedAlarms)
		core.health.report("mqtt.alarms", "adapter", "degraded", [
			message("problems.mqtt.anyClientAlarms"),
		]);
	core.health.report("mqtt", "adapter", "degraded", [
		message("problems.mqtt.connecting"),
	]);
	const password = mqttPassword(credentials).value;
	return connectMqttBridge(
		{
			url: mqtt.url,
			...(mqtt.username ? { username: mqtt.username } : {}),
			...(password ? { password } : {}),
		},
		{
			instanceId: core.instanceId,
			state: core.state,
			events: core.events,
			commands: core.commands,
			log: core.log.child("mqtt"),
			homeAssistant: {
				enabled:
					mqtt.homeAssistantDiscovery ??
					HOST_DEFAULTS.mqtt.homeAssistantDiscovery,
				...(mqtt.discoveryPrefix ? { prefix: mqtt.discoveryPrefix } : {}),
			},
			...(mqtt.baseTopic ? { baseTopic: mqtt.baseTopic } : {}),
			version: app.getVersion(),
			onConnectionChange: (connected) =>
				core.health.report(
					"mqtt",
					"adapter",
					connected ? "ok" : "degraded",
					connected ? undefined : [message("problems.mqtt.unreachable")],
				),
		},
	);
}

/** Plugins signed in from the admin remote, and how (ADR-031). */
const PLUGIN_SIGN_IN: Record<string, readonly SignInMethod[]> = {
	jellyfin: ["quick-connect", "password"],
};

/** Bundled plugins by id (first-party only in v1, ADR-012). */
const PLUGIN_ENTRIES: Record<string, string> = {
	"home-assistant": join(
		here,
		"../../../plugins/home-assistant/dist/plugin.mjs",
	),
	mealie: join(here, "../../../plugins/mealie/dist/plugin.mjs"),
	"uk-transit": join(here, "../../../plugins/uk-transit/dist/plugin.mjs"),
	dlna: join(here, "../../../plugins/dlna/dist/plugin.mjs"),
	immich: join(here, "../../../plugins/immich/dist/plugin.mjs"),
	jellyfin: join(here, "../../../plugins/jellyfin/dist/plugin.mjs"),
	audiobookshelf: join(here, "../../../plugins/audiobookshelf/dist/plugin.mjs"),
	// Declarative (ADR-033): web widgets only, no code; the entry is its manifest.
	youtube: join(here, "../../../plugins/youtube/package.json"),
	"music-assistant": join(
		here,
		"../../../plugins/music-assistant/dist/plugin.mjs",
	),
	seneschal: join(here, "../../../plugins/seneschal/dist/plugin.mjs"),
};

/**
 * The development window opens in the reference panel's 9:16 portrait shape, fitted to the
 * screen's work area; resizing it to another shape reshapes the canvas (design 7.1). In the kiosk
 * the window is fullscreen, whatever this says.
 */
function windowSize(): { width: number; height: number } {
	if (kiosk) return { width: 1080, height: 1920 };
	const area = screen.getPrimaryDisplay().workAreaSize;
	const height = Math.max(480, Math.min(960, Math.floor(area.height * 0.92)));
	return { width: Math.round((height * 9) / 16), height };
}

/** Default instance id (design 6): the hostname, reduced to characters valid in a topic. */
function instanceIdFromHostname(): string {
	return (
		hostname()
			.toLowerCase()
			.replace(/[^a-z0-9_-]/g, "-")
			.slice(0, 64) || "skyhold"
	);
}

/**
 * The platform adapter (design 7.2): `linux-kiosk` in the kiosk, otherwise `dev-stub`. Display
 * power goes through sway as the kiosk user, so it needs no skyhold-system helper (ADR-032);
 * only reboot does. The dev-stub only records requests, so in the kiosk it would leave the panel
 * lit while the core believed it off.
 */
function selectPlatform(
	helper: HelperClient | null,
	checkUpdates: () => Promise<UpdateInfo>,
): PlatformAdapter {
	if (kiosk)
		return createLinuxKiosk({
			helper,
			...(process.env.SKYHOLD_OUTPUT
				? { output: process.env.SKYHOLD_OUTPUT }
				: {}),
			checkUpdates,
		});
	// The development stub's platform calls are printed only on request.
	const stub = createDevStub((call) => {
		if (process.env.SKYHOLD_DEBUG)
			logToStdout({
				at: Date.now(),
				level: "debug",
				scope: "platform",
				message: call,
			});
	});
	return { ...stub, system: { ...stub.system, checkUpdates } };
}

async function main(): Promise<void> {
	await app.whenReady();
	// No application menu: it serves no purpose on the panel and took space from the canvas.
	Menu.setApplicationMenu(null);
	protocol.handle(UI_SCHEME, async (request) => {
		const media = mediaRequestOf(request);
		if (media) return toWebResponse(await core.media.fetch(media));
		const sound = soundFileOf(request.url, soundsDir(), (n) =>
			core.sounds.has(n),
		);
		if (sound) return net.fetch(sound);
		const file = resolveUiAsset(uiRoot, request.url);
		return file
			? net.fetch(pathToFileURL(file).href)
			: new Response("Not found", { status: 404 });
	});

	// Deny every permission request and new window from the UI (ADR-010 covers web widgets).
	session.defaultSession.setPermissionRequestHandler(
		(_wc, _permission, callback) => callback(false),
	);
	session.defaultSession.setPermissionCheckHandler(() => false);

	// Safe mode (design 9): recorded before anything that could crash the start.
	const startup = new StartupGuard(
		join(app.getPath("userData"), "startup.json"),
	);
	app.on("before-quit", () => startup.clear());
	const restart = () => {
		startup.clear();
		// In the kiosk, systemd starts the unit again (Restart=always).
		if (!kiosk) app.relaunch();
		// Not through before-quit: a restore has stopped the core and replaced its database.
		app.exit(0);
	};

	// An undo of a backup restore (ADR-031) puts the safety copy back before anything opens it.
	const undone = applyPendingUndo(app.getPath("userData"));
	if (undone) console.warn(undone);
	const snapshotDir = join(app.getPath("userData"), "snapshots");
	const dbPath = join(app.getPath("userData"), "skyhold.db");
	const { store, notice } = SqliteDocumentStore.open(
		dbPath,
		Date.now,
		snapshotDir,
	);
	const helper = findHelper();
	let updater: Updater | null = null;
	const platform = selectPlatform(helper, async () => {
		const status = updater ? await updater.check() : null;
		return status?.available
			? {
					available: true,
					...(status.version ? { version: status.version } : {}),
				}
			: { available: false };
	});
	const loaded = loadHostConfig(hostConfigPath(app.getPath("userData")));
	let config: HostConfig = loaded.config;
	const problems = loaded.messages;
	const gc = watchGc();
	const core = createCore({
		instanceId: config.instanceId ?? instanceIdFromHostname(),
		store,
		platform,
		logSink: logToStdout,
		cpuMs: () => {
			const used = process.cpuUsage();
			return (used.user + used.system) / 1000;
		},
		gcMs: () => gc.totalMs(),
		pluginLauncher: bundledLauncher(
			utilityLauncher((line) => console.log(line)),
		),
		// A development server's page is not on the skyhold origin, so media URLs are absolute.
		...(devUiUrl ? { mediaBaseUrl: `${UI_SCHEME}://ui/_media/` } : {}),
		// Elements with no provider are hidden and the layout closes up around them (design 8.1).
		// SKYHOLD_PLACEHOLDERS=1 shows them as placeholders instead, for layout work.
		layout: {
			showUnprovidedElements:
				!kiosk && process.env.SKYHOLD_PLACEHOLDERS === "1",
		},
		// When the display dims and turns off (design 4.7): administrator settings only.
		idlePolicy: idlePolicyFrom(config.displayPower),
		// How long notifications show (ADR-038): administrator settings only.
		notificationPolicy: {
			defaultTimeoutMs: notificationTimeoutsFrom(config.notifications),
			keepInterrupts: keepInterruptsFrom(config.notifications),
		},
		alarmRingPolicy: alarmRingPolicyFrom(config.notifications),
		// First-time setup on a new appliance; SKYHOLD_SETUP=1 tries it in a window.
		offerSetup: kiosk || process.env.SKYHOLD_SETUP === "1",
		...(config.webViews ? { webViewCap: config.webViews } : {}),
		widgetTypeNames,
	});
	if (notice) core.health.report("store", "store", "degraded", [notice]);
	// A daily rotating snapshot of the database (ADR-009): checked hourly, taken once a day,
	// and copied in a worker thread so its disk writes cannot hold up the core.
	const copySnapshot = copyInWorker(join(here, "snapshot-worker.mjs"), dbPath);
	const snapshot = () =>
		void store
			.snapshot(snapshotDir, false, copySnapshot)
			.then((path) => path && core.log.info("Database snapshot taken"))
			.catch((error) =>
				core.log.warn("Database snapshot failed", { error: String(error) }),
			);
	snapshot();
	setInterval(snapshot, 60 * 60_000).unref();
	core.health.report("platform", "adapter", "ok", platform.name);
	core.start();
	gc.logTo(core.log);
	watchSounds(soundsDir(), (names) => core.sounds.setFiles(names));
	// A forgotten settings PIN is reset from the host machine only (design 8).
	if (process.env.SKYHOLD_RESET_PIN === "1") core.pin.reset();
	if (problems) core.health.report("config", "adapter", "degraded", problems);
	const credentials = await openCredentialStore({
		dir: app.getPath("userData"),
		documents: store,
		allowPlaintext:
			config.credentials?.allowPlaintext ??
			HOST_DEFAULTS.credentials.allowPlaintext,
		safeStorage,
		core,
	});
	// The guest Wi-Fi code (design 7.4): the network from config.jsonc, its password from the store.
	const publishWifi = () =>
		core.wifi.set(
			config.wifi
				? {
						ssid: config.wifi.ssid,
						security: config.wifi.security ?? HOST_DEFAULTS.wifi.security,
						hidden: config.wifi.hidden ?? HOST_DEFAULTS.wifi.hidden,
					}
				: null,
			wifiPassword(credentials),
		);
	publishWifi();
	credentials?.onChange(publishWifi);
	// Skyhold updates (ADR-026, ADR-045): checked daily, downloaded and installed when asked.
	let holdAdminSessions: (() => () => void) | null = null;
	updater = new Updater({
		repository: () =>
			config.updates?.repository ?? HOST_DEFAULTS.updates.repository,
		installed: app.getVersion(),
		arch: debianArch(),
		updatesDir: helper
			? "/var/lib/skyhold/updates"
			: join(app.getPath("userData"), "updates"),
		token: () =>
			credentials?.get(UPDATES_SCOPE, "token") ??
			process.env.SKYHOLD_UPDATES_TOKEN,
		publicKey: () => {
			const path = process.env.SKYHOLD_RELEASE_KEY ?? RELEASE_KEY_PATH;
			return existsSync(path) ? readFileSync(path, "utf8") : null;
		},
		helper,
		documentVersions: DOCUMENT_VERSIONS,
		isSkipped: (version) => {
			const s = core.system.updates();
			return s?.version === version && !!s.skipped;
		},
		// Whoever installs from the admin remote stays signed in over the restart.
		beforeRestart: () => holdAdminSessions?.() ?? (() => {}),
		log: core.log.child("updates"),
	});
	core.system.setController(updater);
	core.state.subscribe("settings.updates", () => {
		const s = core.system.updates();
		// The health checklist shows a notice for an available update nobody skipped (ADR-045).
		if (s?.available && s.version && !s.skipped)
			core.health.report("updates", "adapter", "degraded", [
				message("problems.updates.available", { version: s.version }),
			]);
		else core.health.clear("updates");
	});
	void updater.refreshHelper();
	// A development run (not packaged) checks only on demand, unless the config asks.
	if (config.updates?.check ?? app.isPackaged)
		updater.schedule(
			config.updates?.quietHour ?? HOST_DEFAULTS.updates.quietHour,
		);
	if (kiosk && !helper)
		core.log.warn(
			"The skyhold-system helper is not installed: the hub cannot reboot or install updates",
		);
	// kiosk.env from the admin remote, with the helper's automatic revert (ADR-032).
	const kioskEnv =
		kiosk && helper ? kioskSettings(helper, { env: process.env }) : null;
	// The hub's own voice satellite (ADR-048), where one is installed or can be.
	const satellite =
		kiosk && helper && canHaveSatellite()
			? hubSatellite({
					core,
					helper,
					dir: join(app.getPath("userData"), "satellite"),
				})
			: null;
	void satellite?.start();
	// Read once: a changed manifest applies when the hub restarts (ADR-035).
	const manifests = readManifests(PLUGIN_ENTRIES);
	for (const [id, m] of Object.entries(manifests))
		if (!m.ok)
			core.log.error("Plugin manifest is invalid", {
				plugin: id,
				problems: m.problems,
			});
	/** A plugin's manifest and version for a one-shot request, so it is held to its network. */
	const manifestFor = (pluginId: string) => {
		const m = manifests[pluginId];
		return m?.ok ? { manifest: m.manifest, version: m.version } : {};
	};
	const pluginHost: PluginEnvironment = {
		entries: PLUGIN_ENTRIES,
		dataRoot: join(app.getPath("userData"), "plugins"),
		credentials,
		manifests,
		// Started and shown only while config.jsonc turns `experimental` on.
		experimental: new Set(
			Object.entries(validManifests(manifests))
				.filter(([, m]) => m.experimental)
				.map(([id]) => id),
		),
	};
	let mqtt = startMqtt(core, config, credentials);
	if (startup.safeMode) {
		core.log.error("Safe mode: the last starts failed, so no plugin starts");
		core.health.report("safe-mode", "core", "degraded", [
			message("problems.safeMode"),
		]);
		core.system.setSafeMode(restart);
	} else startPlugins(core, config, pluginHost);
	// A retry starts an instance with the keys and settings saved since it started.
	core.plugins.reconfigure = (id) =>
		currentInstanceConfig(core, config, pluginHost, id);
	// Memory supervision (ADR-035): each instance's working set against its declared limits.
	const memory = new MemoryWatch({
		sample: () => {
			const kb = new Map(
				app.getAppMetrics().map((m) => [m.pid, m.memory.workingSetSize]),
			);
			return core.plugins.processes().flatMap(({ instanceId, pid }) => {
				const k = kb.get(pid);
				return k === undefined ? [] : [{ instanceId, mb: k / 1024 }];
			});
		},
		limits: (id) => limitsFor(config, manifests, id),
		warn: (id, message) =>
			message
				? core.health.report(`plugin-memory:${id}`, "plugin", "degraded", [
						message,
					])
				: core.health.clear(`plugin-memory:${id}`),
		restart: (id, reason) => core.plugins.overMemory(id, reason),
		log: (level, message, data) => core.log[level](message, data),
		now: () => Date.now(),
	});
	setInterval(() => memory.tick(), MEMORY_SAMPLE_MS).unref();
	// The admin remote (ADR-031): off until an initial password is in the environment.
	const admin = startAdmin({
		core,
		version: app.getVersion(),
		startedAt: Date.now(),
		dataDir: app.getPath("userData"),
		configFile: new ConfigFile(hostConfigPath(app.getPath("userData"))),
		getConfig: () => config,
		setConfig: (next) => {
			const displayPowerChanged =
				JSON.stringify(next.displayPower ?? null) !==
				JSON.stringify(config.displayPower ?? null);
			config = next;
			publishWifi();
			if (displayPowerChanged)
				void core.idle.setPolicy(idlePolicyFrom(next.displayPower));
			core.alarmRinger.setPolicy(alarmRingPolicyFrom(next.notifications));
			core.notifications.setPolicy({
				defaultTimeoutMs: notificationTimeoutsFrom(next.notifications),
				keepInterrupts: keepInterruptsFrom(next.notifications),
				mqttAlarmAllowlist:
					next.mqtt?.alarmAllowlist?.map((user) => `mqtt:${user}`) ??
					DEFAULT_NOTIFICATION_POLICY.mqttAlarmAllowlist,
				allowUnidentifiedAlarms:
					next.mqtt?.allowUnidentifiedAlarms ??
					DEFAULT_NOTIFICATION_POLICY.allowUnidentifiedAlarms,
			});
		},
		credentials,
		pluginEnv: pluginHost,
		restartMqtt: async () => {
			// Topics that are no longer used are cleared before the old connection closes, and the
			// next one waits for its goodbye, or the broker publishes the old one's last will.
			await mqtt?.stop(
				config.mqtt && {
					...(config.mqtt.baseTopic
						? { baseTopic: config.mqtt.baseTopic }
						: {}),
					discoveryPrefix: !(
						config.mqtt.homeAssistantDiscovery ??
						HOST_DEFAULTS.mqtt.homeAssistantDiscovery
					)
						? null
						: (config.mqtt.discoveryPrefix ?? DEFAULT_DISCOVERY_PREFIX),
				},
			);
			core.health.clear("mqtt");
			core.health.clear("mqtt.alarms");
			mqtt = startMqtt(core, config, credentials);
		},
		restartHub: async () => {
			core.log.warn("Restarting Skyhold from the admin remote");
			restart();
		},
		platform,
		compactDatabase: () => store.compact(),
		updater,
		helper,
		kiosk: kioskEnv,
		satellite,
		backupDb: (path) => store.backupTo(path),
		stopCore: () => {
			void mqtt?.stop();
			core.stop();
		},
		// Test connection (ADR-031): a short-lived copy of the plugin, never joining the hub.
		probe: async (pluginId, settings, secrets) => {
			const entry = PLUGIN_ENTRIES[pluginId];
			if (!entry)
				return {
					ok: false,
					code: "not-supported",
					message: "Test connection is not available for this plugin",
				};
			return core.plugins.probe({
				instanceId: `probe-${pluginId}`,
				pluginId,
				entry,
				settings,
				credentials: secrets,
				grants: [],
				dataDir: join(app.getPath("userData"), "plugins", ".probe"),
				...manifestFor(pluginId),
			});
		},
		// Choices for a settings form (ADR-031): a short-lived copy of the plugin, with
		// the instance's data directory for its cache of reference data.
		lookup: (pluginId, instanceId, params) => {
			const entry = PLUGIN_ENTRIES[pluginId];
			if (!entry)
				return Promise.resolve({
					ok: false,
					code: "not-supported",
					message: "This plugin offers no choices",
				});
			const dataDir = join(app.getPath("userData"), "plugins", instanceId);
			return core.plugins.lookup(
				{
					instanceId: `lookup-${instanceId}`.slice(0, 64),
					pluginId,
					entry,
					settings: params.settings,
					credentials: params.credentials,
					grants: [],
					dataDir,
					...manifestFor(pluginId),
				},
				{ ...params, dataDir },
			);
		},
		// Sign-in from the admin remote (ADR-031): one step per short-lived copy of the
		// plugin, with the instance's own data directory, so the service ties the sign-in to the
		// device id the instance uses.
		// Sign out and clear site data (ADR-014, ADR-031).
		clearSiteData: (instanceId) => clearSiteData(core, instanceId),
		signInMethods: (pluginId) => PLUGIN_SIGN_IN[pluginId] ?? [],
		signIn: (pluginId, instanceId, params) => {
			const entry = PLUGIN_ENTRIES[pluginId];
			const dataDir = join(app.getPath("userData"), "plugins", instanceId);
			if (!entry)
				return Promise.resolve({
					status: "failed",
					code: "not-supported",
					message: "This plugin has no sign-in",
				});
			return core.plugins.signIn(
				{
					instanceId: `signin-${instanceId}`.slice(0, 64),
					pluginId,
					entry,
					settings: params.settings,
					credentials: {},
					grants: [],
					dataDir,
					...manifestFor(pluginId),
				},
				{ ...params, dataDir },
			);
		},
		documents: store,
		serverEntry: join(here, "admin-server.mjs"),
		staticRoot: join(here, "../../admin/dist"),
	});
	holdAdminSessions = () => admin.host.sessions.hold();

	const window = new BaseWindow({
		...windowSize(),
		fullscreen: kiosk,
		kiosk,
		frame: !kiosk,
		backgroundColor: "#000000",
		title: "Skyhold",
	});
	const ui = new WebContentsView({
		webPreferences: {
			preload: join(here, "preload.cjs"),
			contextIsolation: true,
			sandbox: true,
			nodeIntegration: false,
			spellcheck: false,
			// Alarms must sound without a prior tap (design 4.4, 4.5).
			autoplayPolicy: "no-user-gesture-required",
		},
	});
	window.contentView.addChildView(ui);
	const layout = () => {
		// Content size, not bounds: the view is positioned inside the content area.
		const [width = 0, height = 0] = window.getContentSize();
		ui.setBounds({ x: 0, y: 0, width, height });
	};
	window.on("resize", layout);
	layout();
	// T3 web widgets above the UI view, where the renderer shows their frames (ADR-033).
	const webViews = startWebViews({
		core,
		window,
		kiosk,
		capPreload: join(here, "web-preload.cjs"),
	});

	const wc = ui.webContents;
	wc.setWindowOpenHandler(() => ({ action: "deny" }));
	wc.on("will-navigate", (event, url) => {
		if (!isAllowedUiNavigation(url, uiUrl)) {
			event.preventDefault();
			core.log.warn("Blocked UI navigation", { url });
		}
	});
	wc.on("render-process-gone", (_event, details) => {
		// Fail soft (design 9): the core keeps running; reload the UI.
		core.health.report("ui", "view", "degraded", [
			message("problems.ui.rendererGone", { reason: details.reason }),
		]);
		setTimeout(() => wc.reload(), 1000);
	});
	wc.on("did-finish-load", () => core.health.report("ui", "view", "ok"));
	wc.once("did-finish-load", () =>
		setTimeout(() => startup.clear(), STABLE_MS).unref(),
	);
	// The panel is up: if kiosk settings are being tried, the helper now waits for the
	// administrator to keep them instead of reverting because the hub did not start.
	if (kioskEnv)
		wc.once(
			"did-finish-load",
			() =>
				void kioskEnv.reportStarted().catch((error: unknown) =>
					core.log.warn("Could not report the kiosk start to the helper", {
						error: (error as Error).message,
					}),
				),
		);
	wc.on("console-message", (event) => {
		if (event.level === "error" || event.level === "warning")
			core.log.warn("UI console", { message: event.message });
	});

	// Bridge: one "ui" session per page load. The channel is fixed here, never by the page.
	let disconnect: (() => void) | null = null;
	ipcMain.on("skyhold:connect", (event) => {
		if (event.sender !== wc || event.senderFrame !== wc.mainFrame) return;
		disconnect?.();
		const { port1, port2 } = new MessageChannelMain();
		const off = core.connect(
			toBridgePort(port1, () => off()),
			"ui",
		);
		disconnect = off;
		event.sender.postMessage("skyhold:port", null, [port2]);
	});

	// Quitting waits for the core to finish (design 9): the hub player sends its place and plugins
	// close what they hold open (an Audiobookshelf session), within a few seconds. The broker gets
	// the hub's goodbye meanwhile.
	let quitting = false;
	let quitDone = false;
	app.on("before-quit", (event) => {
		if (quitDone) return;
		event.preventDefault();
		if (quitting) return;
		quitting = true;
		webViews.stop();
		disconnect?.();
		admin.remote.stop();
		void Promise.all([
			mqtt?.stop(),
			core
				.shutdown(SHUTDOWN_MS)
				.catch((error) =>
					console.error("The core did not stop cleanly", error),
				),
		]).finally(() => {
			store.close();
			quitDone = true;
			app.quit();
		});
	});
	// systemd stops the kiosk with SIGTERM (kiosk-session passes it on): quit as above.
	process.on("SIGTERM", () => app.quit());
	app.on("window-all-closed", () => app.quit());
	window.on("closed", () => app.quit());

	await wc.loadURL(uiUrl);
	if (process.env.SKYHOLD_SCREENSHOT)
		await screenshotAndQuit(wc, process.env.SKYHOLD_SCREENSHOT);
}

/** Development aid: capture the UI after start-up, then exit (used for visual checks). */
async function screenshotAndQuit(
	wc: Electron.WebContents,
	path: string,
): Promise<void> {
	await new Promise((r) =>
		setTimeout(r, Number(process.env.SKYHOLD_SCREENSHOT_DELAY ?? 1500)),
	);
	if (process.env.SKYHOLD_SCREENSHOT_SCRIPT)
		await wc.executeJavaScript(process.env.SKYHOLD_SCREENSHOT_SCRIPT);
	await new Promise((r) => setTimeout(r, 600));
	const image = await wc.capturePage();
	const { writeFileSync } = await import("node:fs");
	writeFileSync(path, image.toPNG());
	app.quit();
}

main().catch((error) => {
	console.error("Skyhold failed to start", error);
	app.exit(1);
});
