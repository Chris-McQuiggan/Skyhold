import { logText } from "@skyhold/core";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	mqttPassword,
	resolvePluginCredentials,
} from "../src/credentials/resolve";
import { CredentialStore } from "../src/credentials/store";
import {
	instanceConfig,
	manifestProblem,
	pluginHidden,
	reloadPlugin,
	startPlugins,
} from "../src/plugins";
import type { Core, ManifestResult, PluginManifest } from "@skyhold/core";

const API = { major: 1, minor: 0 };
const valid = (m: Partial<PluginManifest> = {}): ManifestResult => ({
	ok: true,
	manifest: { apiVersion: API, ...m },
	version: "1.0.0",
});

let dir: string;
let store: CredentialStore;
beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), "sky-plugcfg-"));
	store = await CredentialStore.open({
		dir,
		provider: null,
		allowPlaintext: true,
	});
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("credential precedence (ADR-028)", () => {
	it("uses the environment, and the store wins over it", async () => {
		const env = { HA_TOKEN: "from-env" };
		const map = { token: "HA_TOKEN", other: "MISSING_VAR" };
		expect(resolvePluginCredentials("ha", map, store, env)).toEqual({
			values: { token: "from-env" },
			sources: {
				token: { source: "env", variable: "HA_TOKEN" },
				other: { source: "missing", variable: "MISSING_VAR" },
			},
		});
		await store.set("plugin:ha", "token", "from-store");
		await store.set("plugin:ha", "extra", "x");
		const r = resolvePluginCredentials("ha", map, store, env);
		expect(r.values).toEqual({ token: "from-store", extra: "x" });
		expect(r.sources.token).toEqual({ source: "store", variable: "HA_TOKEN" });
		expect(r.sources.extra).toEqual({ source: "store" });
	});

	it("does not mix instances", async () => {
		await store.set("plugin:ha2", "token", "other");
		expect(resolvePluginCredentials("ha", {}, store, {}).values).toEqual({});
	});

	it("takes the MQTT password from the store, else the environment", async () => {
		const env = { SKYHOLD_MQTT_PASSWORD: "env" };
		expect(mqttPassword(store, env)).toEqual({ value: "env", source: "env" });
		expect(mqttPassword(store, {})).toEqual({ source: "missing" });
		await store.set("hub:mqtt", "password", "stored");
		expect(mqttPassword(store, env)).toEqual({
			value: "stored",
			source: "store",
		});
	});
});

describe("plugin instance configuration", () => {
	it("merges settings from the environment and credentials, never logging values", async () => {
		await store.set("plugin:ha", "token", "tok");
		const warnings: unknown[] = [];
		const c = instanceConfig(
			{
				instanceId: "ha",
				plugin: "home-assistant",
				settings: { weather: "weather.home", url: "http://file" },
				settingsFromEnv: { url: "HA_URL" },
				credentialsFromEnv: { token: "HA_TOKEN" },
				grants: ["notify.raise"],
			},
			{
				entries: { "home-assistant": "/x/plugin.mjs" },
				dataRoot: "/data/plugins",
				credentials: store,
				env: {},
				manifests: {
					"home-assistant": valid({ commandRequests: ["notify.raise"] }),
				},
			},
			(m, d) => warnings.push({ m, d }),
		);
		expect(c).toEqual({
			instanceId: "ha",
			pluginId: "home-assistant",
			entry: "/x/plugin.mjs",
			settings: { weather: "weather.home", url: "http://file" },
			credentials: { token: "tok" },
			grants: ["notify.raise"],
			dataDir: "/data/plugins/ha",
			manifest: {
				apiVersion: API,
				commandRequests: ["notify.raise"],
			},
			version: "1.0.0",
		});
		expect(JSON.stringify(warnings)).not.toContain("tok");
		expect(warnings).toHaveLength(1);
	});

	it("returns null for an unknown plugin", () => {
		expect(
			instanceConfig(
				{ instanceId: "x", plugin: "nope" },
				{ entries: {}, dataRoot: "/d", credentials: null, manifests: {} },
				() => {},
			),
		).toBeNull();
	});

	it("grants only core commands the plugin's manifest requests (ADR-035)", () => {
		const warnings: Array<{ m: string; d: unknown }> = [];
		const c = instanceConfig(
			{
				instanceId: "ha",
				plugin: "home-assistant",
				grants: ["notify.raise", "timers.start", "notify.raise:alarm"],
			},
			{
				entries: { "home-assistant": "/x/plugin.mjs" },
				dataRoot: "/d",
				credentials: null,
				env: {},
				manifests: {
					"home-assistant": valid({
						commandRequests: ["notify.raise", "notify.raise:alarm"],
					}),
				},
			},
			(m, d) => warnings.push({ m, d }),
		);
		expect(c?.grants).toEqual(["notify.raise", "notify.raise:alarm"]);
		expect(warnings).toEqual([
			{
				m: "Plugin grants its manifest does not request were ignored",
				d: { instanceId: "ha", grants: ["timers.start"] },
			},
		]);
	});

	it("passes an instance's level adjustment to the host (ADR-036)", () => {
		const c = instanceConfig(
			{ instanceId: "yt", plugin: "youtube", level: 60 },
			{
				entries: { youtube: "/x/plugin.mjs" },
				dataRoot: "/d",
				credentials: null,
				env: {},
				manifests: { youtube: valid() },
			},
			() => {},
		);
		expect(c?.level).toBe(60);
	});

	it("says why a plugin cannot start: no manifest, an invalid one, or a newer API", () => {
		const manifests: Record<string, ManifestResult> = {
			ok: valid(),
			bad: { ok: false, problems: ["skyhold: missing apiVersion"] },
			newer: {
				ok: false,
				incompatible: true,
				problems: ["It needs SDK API 1.999; this hub has 1.5"],
			},
		};
		expect(manifestProblem({ manifests }, "ok")).toBeNull();
		const text = (id: string) => logText([manifestProblem({ manifests }, id)!]);
		expect(text("none")).toBe("Plugin none has no manifest");
		expect(text("bad")).toBe(
			"Plugin bad has an invalid manifest: skyhold: missing apiVersion",
		);
		expect(text("newer")).toBe(
			"Plugin newer cannot run here: It needs SDK API 1.999; this hub has 1.5",
		);
	});
});

describe("experimental plugins", () => {
	const host = {
		entries: {
			"home-assistant": "/x/ha.mjs",
			jellyfin: "/x/jellyfin.mjs",
		},
		dataRoot: "/d",
		credentials: null,
		env: {},
		experimental: new Set(["jellyfin"]),
		manifests: { "home-assistant": valid(), jellyfin: valid() },
	};
	const plugins = [
		{ instanceId: "ha", plugin: "home-assistant" },
		{ instanceId: "jf", plugin: "jellyfin" },
	];
	function fakeCore() {
		const calls: string[] = [];
		const core = {
			configuredWidgets: {
				forgetMissing: (ids: string[]) => calls.push(`keep:${ids.join(",")}`),
				forgetInstance: (id: string) => calls.push(`forget:${id}`),
			},
			plugins: {
				add: (c: { instanceId: string }) => calls.push(`add:${c.instanceId}`),
				replace: async (c: { instanceId: string }) =>
					void calls.push(`replace:${c.instanceId}`),
				remove: async (id: string) => void calls.push(`remove:${id}`),
			},
			health: { report: (id: string) => calls.push(`health:${id}`) },
			log: { info: () => {}, warn: () => {}, error: () => {} },
		} as unknown as Core;
		return { core, calls };
	}

	it("hides a marked plugin only while experimental features are off", () => {
		expect(pluginHidden(host, {}, "jellyfin")).toBe(true);
		expect(pluginHidden(host, { experimental: false }, "jellyfin")).toBe(true);
		expect(pluginHidden(host, { experimental: true }, "jellyfin")).toBe(false);
		expect(pluginHidden(host, {}, "home-assistant")).toBe(false);
	});

	it("does not start a hidden plugin's instances, and keeps their apps' sources", () => {
		const { core, calls } = fakeCore();
		startPlugins(core, { plugins }, host);
		expect(calls).toEqual(["keep:ha,jf", "add:ha"]);
		const on = fakeCore();
		startPlugins(on.core, { experimental: true, plugins }, host);
		expect(on.calls).toEqual(["keep:ha,jf", "add:ha", "add:jf"]);
	});

	it("starts no instance of a plugin whose manifest is invalid, and says why", async () => {
		const { core, calls } = fakeCore();
		const broken = {
			...host,
			manifests: {
				...host.manifests,
				"home-assistant": { ok: false, problems: ["bad"] } as ManifestResult,
			},
		};
		startPlugins(core, { plugins }, broken);
		expect(calls).toEqual(["keep:ha,jf", "health:plugin:ha"]);
		const again = fakeCore();
		await reloadPlugin(again.core, { plugins }, broken, "ha");
		expect(again.calls).toEqual(["remove:ha", "health:plugin:ha"]);
	});

	it("stops a running instance when experimental features are turned off", async () => {
		const { core, calls } = fakeCore();
		await reloadPlugin(core, { plugins }, host, "jf");
		await reloadPlugin(core, { experimental: true, plugins }, host, "jf");
		expect(calls).toEqual(["remove:jf", "replace:jf"]);
	});
});
