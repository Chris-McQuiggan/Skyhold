import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { StateTree, type Core } from "@skyhold/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostConfig } from "../src/config";
import type { ConfigChange } from "../src/admin/config-change";

const reloadPlugin = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../src/plugins", async (original) => ({
	...(await original<typeof import("../src/plugins")>()),
	reloadPlugin,
}));

const { hubServices, panelView, widgetsView } =
	await import("../src/admin/hub-services");
type Deps = Parameters<typeof hubServices>[0];

function deps(over: Partial<Deps> = {}) {
	const state = new StateTree();
	const dataDir = mkdtempSync(join(tmpdir(), "skyhold-hub-services-"));
	let config: HostConfig = {
		plugins: [
			{
				instanceId: "media",
				plugin: "jellyfin",
				credentialsFromEnv: { accessToken: "FH_MEDIA", apiKey: "FH_OTHER" },
			},
			{ instanceId: "lab", plugin: "experiment" },
			{ instanceId: "kids-tv", plugin: "youtube" },
		],
		wifi: { ssid: "Home Network", password: "secret" },
		admin: {
			enabled: true,
			allowFrom: ["192.168.1.0/24"],
			proxy: { trusted: ["10.0.0.1"] },
		},
	} as unknown as HostConfig;
	const logs = [
		{
			at: 1,
			level: "info",
			message: "Signed in",
			data: { address: "1.2.3.4" },
		},
		{ at: 2, level: "info", message: "Other", data: { n: 1 } },
	];
	const core = {
		state,
		instanceId: "hub-1",
		pin: {},
		settings: {},
		widgets: { mountingDefaults: () => ({ angle: 0 }) },
		audioOutput: {
			refresh: vi.fn(async () => {}),
			current: () => ({ selected: "hdmi" }),
			select: vi.fn(async () => {}),
		},
		system: { updates: () => null },
		plugins: {
			statuses: () => [],
			restart: vi.fn(),
		},
		logs: { list: () => logs },
		log: { child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) },
		flushPersistence: vi.fn(),
	} as unknown as Core;
	const d: Deps = {
		core,
		version: "0.9.2",
		startedAt: 1000,
		dataDir,
		configFile: { history: () => [{ size: 10 }, { size: 5 }] } as never,
		getConfig: () => config,
		setConfig: (c) => {
			config = c;
		},
		credentials: {
			list: () => [{ scope: "plugin:media", name: "accessToken" }],
			status: () => ({ backend: "test" }),
		} as never,
		pluginEnv: {
			entries: {
				jellyfin: "/x/jellyfin.mjs",
				experiment: "/x/exp.mjs",
				youtube: "/x/youtube/package.json",
			},
			manifests: {
				jellyfin: {
					ok: true,
					manifest: { name: "Jellyfin" },
					messages: { a: "b" },
				},
				experiment: { ok: false },
			},
			experimental: new Set(["experiment"]),
		} as never,
		restartMqtt: vi.fn(async () => {}),
		restartAdmin: vi.fn(),
		restartHub: vi.fn(async () => {}),
		platform: { system: { reboot: vi.fn(async () => {}) } } as never,
		compactDatabase: vi.fn(),
		documents: {} as never,
		backupDb: vi.fn(async () => {}),
		stopCore: vi.fn(),
		remoteState: () => ({}) as never,
		env: {},
		...over,
	};
	return { d, state, dataDir, config: () => config, core };
}

const change = (over: Partial<ConfigChange> = {}): ConfigChange =>
	({
		paths: [],
		instances: [],
		mqtt: false,
		admin: false,
		restartFields: [],
		...over,
	}) as ConfigChange;

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setTimeout"] });
	reloadPlugin.mockClear();
});
afterEach(() => vi.useRealTimers());

describe("admin services backed by the hub", () => {
	it("applies a config change: reloads changed instances and says what it applied", async () => {
		const h = deps();
		const s = hubServices(h.d);
		const result = await s.applyConfig(
			h.config(),
			change({
				instances: ["media"],
				paths: ["displayPower.off", "notifications.timeout", "wifi"],
				mqtt: true,
				admin: true,
				restartFields: ["dataDir"],
			}),
		);
		expect(result).toEqual({
			applied: [
				"plugin media",
				"display power",
				"notifications and alarms",
				"Wi-Fi code",
				"MQTT",
				"admin remote",
			],
			restartRequired: ["dataDir"],
		});
		expect(reloadPlugin).toHaveBeenCalledTimes(1);
		expect(h.d.restartMqtt).toHaveBeenCalled();
		// The admin remote restarts after the response has gone out.
		expect(h.d.restartAdmin).not.toHaveBeenCalled();
		vi.advanceTimersByTime(500);
		expect(h.d.restartAdmin).toHaveBeenCalled();
	});

	it("starts or stops experimental plugins when experimental features change", async () => {
		const h = deps();
		const s = hubServices(h.d);
		const { applied } = await s.applyConfig(
			h.config(),
			change({ paths: ["experimental"] }),
		);
		expect(applied).toEqual(["plugin lab"]);
	});

	it("keeps environment overrides in the running config", async () => {
		const h = deps({ env: { SKYHOLD_EXPERIMENTAL: "1" } });
		const s = hubServices(h.d);
		await s.applyConfig({ plugins: [] } as never, change());
		expect(h.config()).toBeDefined();
		expect(s.env).toEqual({ SKYHOLD_EXPERIMENTAL: "1" });
	});

	it("reads and selects the audio output through the core", async () => {
		const h = deps();
		const s = hubServices(h.d);
		expect(await s.audio.read()).toEqual({ selected: "hdmi" });
		expect(await s.audio.select("usb")).toEqual({ selected: "hdmi" });
		expect(h.core.audioOutput.select).toHaveBeenCalledWith("usb");
	});

	it("lists bundled plugins without hidden ones, and their manifests", () => {
		const h = deps();
		const s = hubServices(h.d);
		expect(s.plugins.bundled!()).toEqual(["jellyfin", "youtube"]);
		expect(s.plugins.hidden!("experiment")).toBe(true);
		expect(s.plugins.manifest!("jellyfin")).toEqual({ name: "Jellyfin" });
		expect(s.plugins.manifest!("experiment")).toBeUndefined();
		expect(s.plugins.messages!("jellyfin")).toEqual({ a: "b" });
		expect(s.plugins.messages!("experiment")).toEqual({});
		expect(s.plugins.soundControl!()).toEqual({});
		expect("probe" in s.plugins).toBe(false);
		expect(s.web).toBeUndefined();
	});

	it("offers web partitions, probes and sign-in only when the hub has them", () => {
		const h = deps({
			clearSiteData: vi.fn(async () => {}),
			probe: vi.fn(),
			lookup: vi.fn(),
			signIn: vi.fn(),
			signInMethods: () => [],
		});
		const s = hubServices(h.d);
		expect(s.plugins.probe).toBe(h.d.probe);
		expect(s.plugins.signIn).toBe(h.d.signIn);
		// A declarative plugin's instance has a partition before it ever starts.
		expect(s.web!.instances()).toEqual([
			{ instanceId: "kids-tv", plugin: "youtube", apps: [] },
		]);
		expect(s.web!.clearSiteData).toBe(h.d.clearSiteData);
	});

	it("reports health from the core's state, and follows it", () => {
		const h = deps();
		const s = hubServices(h.d);
		expect(s.health()).toEqual({ items: {}, overall: "ok" });
		const listener = vi.fn();
		s.onHealth(listener);
		h.state.set("health.overall", "degraded" as never);
		expect(listener).toHaveBeenCalled();
		expect(s.health().overall).toBe("degraded");
	});

	it("offers reboot only with the system helper, and install and rollback with both", async () => {
		const plain = hubServices(deps().d);
		expect(plain.system.reboot).toBeUndefined();
		expect(plain.system.installUpdate).toBeUndefined();
		expect(await plain.system.updatesStatus()).toMatchObject({
			installed: "0.9.2",
			available: false,
			checkedAt: null,
		});
		expect((await plain.system.checkUpdates()).checkedAt).toEqual(
			expect.any(Number),
		);
		const updater = {
			check: vi.fn(async () => {}),
			install: vi.fn(),
			rollback: vi.fn(),
		};
		const helper = { call: vi.fn(async () => ["line"]) };
		const h = deps({ updater: updater as never, helper: helper as never });
		const skip = vi.fn();
		Object.assign(h.core, {
			system: { updates: () => ({ installed: "1" }), skip },
		});
		const full = hubServices(h.d);
		await full.system.reboot!();
		expect(h.d.platform.system.reboot).toHaveBeenCalled();
		expect(await full.system.updatesStatus()).toEqual({ installed: "1" });
		expect(await full.system.checkUpdates()).toEqual({ installed: "1" });
		expect(updater.check).toHaveBeenCalled();
		full.system.skipUpdate!("2", true);
		expect(skip).toHaveBeenCalledWith("2", true);
		full.system.installUpdate!();
		full.system.rollback!();
		expect(updater.install).toHaveBeenCalled();
		expect(updater.rollback).toHaveBeenCalled();
		expect(await full.system.journal!(5)).toEqual(["line"]);
		expect(helper.call).toHaveBeenCalledWith("logs.journal", { since: 5 });
	});

	it("reports host figures", async () => {
		const s = hubServices(deps().d);
		const stats = await s.hostStats();
		expect(stats.memory.totalBytes).toBeGreaterThan(0);
		expect(stats.disk?.totalBytes).toBeGreaterThan(0);
		expect(stats.loadAverage).toHaveLength(3);
	});

	it("sums storage by part, and compacts the database", async () => {
		const h = deps();
		writeFileSync(join(h.dataDir, "skyhold.db"), "x".repeat(100));
		writeFileSync(join(h.dataDir, "skyhold.db-wal"), "x".repeat(20));
		writeFileSync(join(h.dataDir, "credentials.bin"), "x".repeat(7));
		mkdirSync(join(h.dataDir, "plugins", "media"), { recursive: true });
		writeFileSync(join(h.dataDir, "plugins", "media", "a"), "x".repeat(30));
		writeFileSync(join(h.dataDir, "plugins", "b"), "x".repeat(3));
		const s = hubServices(h.d);
		const summary = await s.storage.summary();
		expect(summary.dataDir).toBe(h.dataDir);
		expect(
			Object.fromEntries(summary.parts.map((p) => [p.id, p.bytes])),
		).toEqual({
			database: 120,
			configHistory: 15,
			credentials: 7,
			plugins: 33,
			snapshots: 0,
			webPartitions: 0,
		});
		expect(summary.freeBytes).toBeGreaterThan(0);
		await s.storage.compactDatabase();
		expect(h.d.compactDatabase).toHaveBeenCalled();
	});

	it("keeps the network name, addresses and credentials out of the diagnostics bundle", async () => {
		const h = deps({ env: { FH_OTHER: "from-env" } });
		const s = hubServices(h.d);
		const bundle = JSON.parse(gunzipSync(await s.diagnostics()).toString());
		const text = JSON.stringify(bundle);
		expect(text).not.toContain("Home Network");
		expect(text).not.toContain("secret");
		expect(text).not.toContain("192.168.1.0");
		expect(text).not.toContain("10.0.0.1");
		expect(text).not.toContain("1.2.3.4");
		expect(text).not.toContain("from-env");
		expect(bundle.config.wifi).toBe("[set]");
		expect(bundle.config.admin).toMatchObject({
			allowFrom: "[omitted]",
			proxy: "[set]",
		});
		expect(bundle.versions.app).toBe("0.9.2");
		expect(bundle.log[0].data.address).toBe("[omitted]");
		expect(bundle.log[1].data).toEqual({ n: 1 });
	});
});

describe("views of the core's state for the admin remote", () => {
	it("gives the panel defaults when nothing is published yet", () => {
		const state = new StateTree();
		expect(panelView(state, { angle: 0 } as never)).toMatchObject({
			defaults: { angle: 0 },
			zones: null,
			dockPx: 0,
			sounds: [],
		});
	});

	it("gives the panel where its timers are kept, as the core says it", () => {
		const state = new StateTree();
		const timers = {
			list: null,
			why: "no-assistant",
			assistant: false,
			lists: [],
		} as const;
		state.set("timers.source", { ...timers, lists: [] });
		expect(panelView(state, { angle: 0 } as never).timers).toEqual(timers);
	});

	it("lists configurable app types, glance-only ones marked, and what sources offer", () => {
		const state = new StateTree();
		state.set("widgets.types", {
			clock: { type: "clock", icon: "clock", requires: [], launchable: true },
			travel: {
				type: "travel",
				icon: "car",
				requires: ["travel.time"],
				optional: ["x"],
				name: "Travel",
				configurable: true,
			},
			"web:media:tv": {
				type: "web:media:tv",
				icon: "tv",
				requires: [],
				launchable: true,
				web: { instanceId: "media" },
			},
		} as never);
		state.set("plugins.byInstance", {
			ha: {
				travel: {
					time: {
						data: {
							destinations: [{ name: "Work" }, { id: "s", name: "School" }],
						},
					},
				},
			},
			tfl: {
				transit: {
					status: { data: { lines: [{ id: "v", name: "Victoria" }] } },
				},
			},
		} as never);
		const view = widgetsView(state);
		expect(view.types).toEqual(
			expect.arrayContaining([
				{
					type: "travel",
					icon: "car",
					requires: ["travel.time"],
					optional: ["x"],
					name: "Travel",
					glanceOnly: true,
				},
				{ type: "web:media:tv", icon: "tv", requires: [], instanceId: "media" },
			]),
		);
		expect(view.items["travel.time"]).toEqual([
			{ instance: "ha", id: "Work", name: "Work" },
			{ instance: "ha", id: "s", name: "School" },
		]);
		expect(view.items["transit.status"]).toEqual([
			{ instance: "tfl", id: "v", name: "Victoria" },
		]);
		expect(view.items["transit.departures"]).toEqual([]);
	});
});
