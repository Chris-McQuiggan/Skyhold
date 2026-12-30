import {
	hubReasons,
	runPlugin,
	type CapabilityId,
	type PluginDefinition,
} from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginInstanceConfig, SdkConnection } from "../src/plugins/host";
import { makeCore, ui } from "./helpers";
import { message } from "../src/services/health-text";

afterEach(() => vi.useRealTimers());

/** Runs a plugin definition in-process behind an SdkConnection, like a utility process would. */
function inProcess(
	definition: () => PluginDefinition,
	control: { hang?: boolean; launches: number },
) {
	return (_config: PluginInstanceConfig): SdkConnection => {
		control.launches++;
		const toPlugin: Array<(m: unknown) => void> = [];
		const toHost: Array<(m: unknown) => void> = [];
		const exits: Array<(r: string) => void> = [];
		let alive = true;
		runPlugin(definition(), {
			send: (m) =>
				alive &&
				queueMicrotask(() => toHost.forEach((l) => l(structuredClone(m)))),
			onMessage: (l) => toPlugin.push(l),
		});
		return {
			send: (m) => {
				if (!alive || control.hang) return;
				queueMicrotask(() => toPlugin.forEach((l) => l(structuredClone(m))));
			},
			onMessage: (l) => toHost.push(l),
			onExit: (l) => exits.push(l),
			kill: () => {
				alive = false;
			},
			// test hook
			...{ crash: () => exits.forEach((l) => l("crashed")) },
		} as SdkConnection & { crash(): void };
	};
}

const weatherPlugin = (): PluginDefinition => ({
	pluginId: "test-weather",
	version: "1.0.0",
	provides: ["weather.current", "presence"],
	start(ctx) {
		ctx.publish("weather.current", {
			condition: "rain",
			temperature: 12,
			updatedAt: "2026-11-22T07:00:00Z",
		});
		ctx.publish("presence", { occupied: true, since: "2026-11-22T07:00:00Z" });
		ctx.publish("calendar.events", { calendars: [], events: [] });
	},
});

const config = (grants: string[] = []): PluginInstanceConfig => ({
	instanceId: "wx",
	pluginId: "test-weather",
	entry: "in-process",
	settings: {},
	credentials: { token: "secret" },
	grants,
	dataDir: "/tmp/wx",
});

describe("plugin host", () => {
	it("keeps an admin-only note off the panel, but never a degraded or down instance", async () => {
		let report: (status: "ok" | "degraded" | "down") => void = () => {};
		const core = makeCore({
			pluginLauncher: inProcess(
				() => ({
					...weatherPlugin(),
					start(ctx) {
						report = (status) =>
							ctx.health(status, "Detail\u0000\nmore", "admin");
					},
				}),
				{ launches: 0 },
			),
		});
		core.plugins.add(config());
		await vi.advanceTimersByTimeAsync(0);
		const item = () => core.state.get("health.items")["plugin:wx"];
		report("ok");
		await vi.advanceTimersByTimeAsync(0);
		expect(item()).toMatchObject({ status: "ok", visibility: "admin" });
		for (const status of ["degraded", "down"] as const) {
			report(status);
			await vi.advanceTimersByTimeAsync(0);
			expect(item()).toMatchObject({ status, visibility: "display" });
		}
		// One clean line, whatever the plugin sends (ADR-041).
		expect(core.state.get("plugins.instances.wx")).toMatchObject({
			reason: "Detail more",
		});
	});

	it("shows a plugin's reason in the reader's language, and clears it when it is well (ADR-043)", async () => {
		let report: (ok: boolean) => void = () => {};
		const core = makeCore({
			pluginLauncher: inProcess(
				() => ({
					...weatherPlugin(),
					start(ctx) {
						report = (ok) =>
							ok
								? ctx.health("ok")
								: ctx.health("down", hubReasons.rejected("Immich", "apiKey"));
					},
				}),
				{ launches: 0 },
			),
		});
		core.plugins.add(config());
		await vi.advanceTimersByTimeAsync(0);
		report(false);
		await vi.advanceTimersByTimeAsync(0);
		expect(core.state.get("health.items")["plugin:wx"]).toMatchObject({
			status: "down",
			reason: "Immich rejected the API key",
			messages: [
				{
					key: "problems.service.rejected.apiKey",
					params: { service: "Immich" },
					text: "Immich rejected the API key",
				},
			],
		});
		report(true);
		await vi.advanceTimersByTimeAsync(0);
		const item = core.state.get("health.items")["plugin:wx"]!;
		expect(item.status).toBe("ok");
		expect(item.messages).toBeUndefined();
		expect(item.reason).toBeUndefined();
	});

	it("shows refused data as a degraded instance with stale data until valid data arrives (ADR-041)", async () => {
		let send: (data: unknown) => void = () => {};
		let report: (status: "ok" | "degraded") => void = () => {};
		const core = makeCore({
			pluginLauncher: inProcess(
				() => ({
					...weatherPlugin(),
					start(ctx) {
						send = (data) => ctx.publish("weather.current", data);
						report = (status) => ctx.health(status);
					},
				}),
				{ launches: 0 },
			),
		});
		core.plugins.add(config());
		await vi.advanceTimersByTimeAsync(0);
		const good = {
			condition: "rain",
			temperature: 12,
			updatedAt: "2026-11-22T07:00:00Z",
		};
		const weather = () =>
			core.state.get("plugins.capabilities.weather.current");
		const item = () => core.state.get("health.items")["plugin:wx"];
		send(good);
		await vi.advanceTimersByTimeAsync(0);
		expect(weather()).toMatchObject({ stale: false });
		expect(item()).toMatchObject({ status: "ok" });

		send({ ...good, temperature: "hot" });
		await vi.advanceTimersByTimeAsync(0);
		expect(weather()).toMatchObject({ stale: true, data: { temperature: 12 } });
		expect(item()).toMatchObject({
			status: "degraded",
			visibility: "display",
			reason: expect.stringContaining("weather.current"),
		});
		// The plugin saying it is well does not make refused data fresh.
		report("ok");
		await vi.advanceTimersByTimeAsync(0);
		expect(weather()).toMatchObject({ stale: true });
		expect(item()).toMatchObject({ status: "degraded" });

		// An invalid optional value is dropped; the update is accepted.
		send({ ...good, temperature: 9, high: "warm" });
		await vi.advanceTimersByTimeAsync(0);
		expect(weather()).toMatchObject({ stale: false, data: { temperature: 9 } });
		expect(weather()?.data).not.toHaveProperty("high");
		expect(item()).toMatchObject({ status: "ok" });
	});

	it("takes only what a degraded plugin names as out of date, or everything", async () => {
		let report: (
			status: "ok" | "degraded" | "down",
			stale?: CapabilityId[],
		) => void = () => {};
		const core = makeCore({
			pluginLauncher: inProcess(
				() => {
					const plugin = weatherPlugin();
					return {
						...plugin,
						start(ctx) {
							void plugin.start?.(ctx);
							report = (status, stale) =>
								ctx.health(status, undefined, undefined, stale);
						},
					};
				},
				{ launches: 0 },
			),
		});
		core.plugins.add(config());
		await vi.advanceTimersByTimeAsync(0);
		const stale = () =>
			["weather.current", "presence"].filter(
				(c) =>
					(core.state.get(`plugins.byInstance.wx.${c}`) as { stale: boolean })
						.stale,
			);
		const said = async (...args: Parameters<typeof report>) => {
			report(...args);
			await vi.advanceTimersByTimeAsync(0);
			expect(core.state.get("health.items")["plugin:wx"]).toMatchObject({
				status: args[0],
			});
			return stale();
		};
		expect(stale()).toEqual([]);
		expect(await said("degraded", ["presence"])).toEqual(["presence"]);
		expect(core.state.get("presence.occupied")).toBeUndefined();
		// A warning about what still works.
		expect(await said("degraded", [])).toEqual([]);
		expect(core.state.get("presence.occupied")).toBe(true);
		expect(await said("degraded")).toEqual(["weather.current", "presence"]);
		expect(await said("ok", ["presence"])).toEqual([]);
		// Nothing of what is down is current.
		expect(await said("down", [])).toEqual(["weather.current", "presence"]);
	});

	it("starts an instance, receives capability data and makes elements visible", async () => {
		const control = { launches: 0 };
		const core = makeCore({
			pluginLauncher: inProcess(weatherPlugin, control),
		});
		core.plugins.add(config());
		await vi.advanceTimersByTimeAsync(0);
		expect(core.state.get("plugins.instances.wx")).toMatchObject({
			status: "ok",
			provides: ["weather.current", "presence"],
		});
		expect(
			core.state.get("plugins.capabilities.weather.current"),
		).toMatchObject({
			provider: "wx",
			stale: false,
			data: { temperature: 12 },
		});
		expect(core.state.get("presence.occupied")).toBe(true);
		// Not declared in provides: ignored.
		expect(core.state.get("plugins.capabilities.calendar")).toBeUndefined();
		const bands = core.state.get("layout.resolved.bands") as Array<{
			bandId: string;
			slots: Array<{ slotId: string }>;
		}>;
		expect(
			bands.find((b) => b.bandId === "glance")!.slots.map((s) => s.slotId),
		).toEqual(["clock", "weather"]);
		expect(JSON.stringify(core.state.get("plugins"))).not.toContain("secret");
	});

	it("starts an instance whose hello is within its manifest (ADR-035)", async () => {
		const control = { launches: 0 };
		const core = makeCore({
			pluginLauncher: inProcess(weatherPlugin, control),
		});
		core.plugins.add({
			...config(),
			manifest: {
				apiVersion: { major: 1, minor: 0 },
				provides: ["weather.current", "presence", "calendar.events"],
			},
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(core.state.get("plugins.instances.wx.status")).toBe("ok");
	});

	it("refuses an instance whose hello claims more than its manifest, without restarting it", async () => {
		const control = { launches: 0 };
		const core = makeCore({
			pluginLauncher: inProcess(weatherPlugin, control),
		});
		core.plugins.add({
			...config(),
			manifest: {
				apiVersion: { major: 1, minor: 0 },
				provides: ["weather.current"],
			},
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(core.state.get("plugins.instances.wx")).toMatchObject({
			status: "down",
			reason:
				"Refused, because it claims more than its manifest allows: provides not in its manifest: presence",
			provides: [],
		});
		// Nothing it published reached the core.
		expect(core.state.get("presence.occupied")).not.toBe(true);
		await vi.advanceTimersByTimeAsync(120_000);
		expect(control.launches).toBe(1);
		// A retry starts it again, and it is refused again.
		core.plugins.restart("wx");
		await vi.advanceTimersByTimeAsync(0);
		expect(control.launches).toBe(2);
		expect(core.state.get("plugins.instances.wx.status")).toBe("down");
	});

	it("starts again with the keys saved since it started when retried", async () => {
		const control = { launches: 0 };
		const launch = inProcess(weatherPlugin, control);
		const seen: Array<Record<string, string>> = [];
		const core = makeCore({
			pluginLauncher: (c) => {
				seen.push(c.credentials);
				return launch(c);
			},
		});
		core.plugins.add(config());
		await vi.advanceTimersByTimeAsync(0);
		expect(core.state.get("plugins.instances.wx.status")).toBe("ok");
		// Keys unchanged: an ordinary retry with the configuration it has.
		core.plugins.reconfigure = () => config();
		await core.invoke("plugin.restart", { instanceId: "wx" }, ui);
		expect(seen.every((c) => c.token === "secret")).toBe(true);
		// A key saved since: the retry starts it with the new one.
		core.plugins.reconfigure = () => ({
			...config(),
			credentials: { token: "new-key" },
		});
		// The old copy stops first, which can take its stop timeout.
		const retried = core.invoke("plugin.restart", { instanceId: "wx" }, ui);
		await vi.advanceTimersByTimeAsync(10_000);
		await retried;
		expect(seen.at(-1)).toEqual({ token: "new-key" });
		await vi.advanceTimersByTimeAsync(0);
		expect(core.state.get("plugins.instances.wx.status")).toBe("ok");
	});

	it("refuses an instance whose hello reports another version than its package.json", async () => {
		const control = { launches: 0 };
		const core = makeCore({
			pluginLauncher: inProcess(weatherPlugin, control),
		});
		core.plugins.add({
			...config(),
			manifest: {
				apiVersion: { major: 1, minor: 0 },
				provides: ["weather.current", "presence"],
			},
			version: "1.0.1",
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(core.state.get("plugins.instances.wx")).toMatchObject({
			status: "down",
			reason:
				"Refused, because it claims more than its manifest allows: version 1.0.0 is not its package.json version 1.0.1",
		});
	});

	it("sends each request the hub's id and the instance's network declaration, resolved against its settings (ADR-035)", async () => {
		interface Params {
			network?: unknown;
			hubId?: string;
		}
		const sent: Array<{ method: string; params: Params }> = [];
		const launcher = (): SdkConnection => {
			const listeners: Array<(m: unknown) => void> = [];
			return {
				send: (m) => {
					const msg = m as {
						id: number | string;
						method: string;
						params: Params;
					};
					sent.push(msg);
					const result =
						msg.method === "hello"
							? { pluginId: "test-weather", version: "1.0.0", provides: [] }
							: { ok: true };
					queueMicrotask(() =>
						listeners.forEach((l) => l({ jsonrpc: "2.0", id: msg.id, result })),
					);
				},
				onMessage: (l) => listeners.push(l),
				onExit: () => {},
				kill: () => {},
			};
		};
		const core = makeCore({
			pluginLauncher: launcher,
			instanceId: "kitchen",
		});
		const manifest = {
			apiVersion: { major: 1, minor: 0 },
			network: [{ setting: "url" }, "lan"],
		};
		core.plugins.add({
			...config(),
			settings: { url: "http://ha.local:8123" },
			manifest,
			version: "1.0.0",
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(sent.find((m) => m.method === "hello")?.params.network).toEqual({
			hosts: ["ha.local"],
			lan: true,
		});
		const probing = core.plugins.probe({
			...config(),
			settings: { url: "https://other.test" },
			manifest,
		});
		await vi.advanceTimersByTimeAsync(0);
		await probing;
		expect(sent.find((m) => m.method === "probe")?.params.network).toEqual({
			hosts: ["other.test"],
			lan: true,
		});
		expect(sent.map((m) => m.params.hubId)).toEqual(["kitchen", "kitchen"]);
	});

	it("lists running processes, and restarts one over its memory limit through backoff (ADR-035)", async () => {
		const control = { launches: 0 };
		const launcher = inProcess(weatherPlugin, control);
		const core = makeCore({
			pluginLauncher: (c) => ({ ...launcher(c), pid: () => 4242 }),
		});
		core.plugins.add(config());
		await vi.advanceTimersByTimeAsync(0);
		expect(core.plugins.processes()).toEqual([{ instanceId: "wx", pid: 4242 }]);
		core.plugins.overMemory(
			"wx",
			message("problems.plugin.overMemory", { used: 900, limit: 512 }),
		);
		expect(core.state.get("plugins.instances.wx")).toMatchObject({
			status: "degraded",
			reason: "Used 900 MB of memory, over its 512 MB limit",
			messages: [
				{
					key: "problems.plugin.overMemory",
					params: { used: 900, limit: 512 },
				},
			],
			restarts: 1,
		});
		await vi.advanceTimersByTimeAsync(1000);
		expect(control.launches).toBe(2);
		expect(core.state.get("plugins.instances.wx.status")).toBe("ok");
		// Unknown or stopped instances are ignored.
		core.plugins.overMemory("nope", message("problems.plugin.noHello"));
	});

	it("restarts a crashed instance with backoff, keeps last-known data, then opens the breaker", async () => {
		const control = { launches: 0 };
		const launcher = inProcess(weatherPlugin, control);
		let last: (SdkConnection & { crash(): void }) | null = null;
		const core = makeCore({
			pluginLauncher: (c) =>
				(last = launcher(c) as SdkConnection & { crash(): void }),
		});
		core.plugins.add(config());
		await vi.advanceTimersByTimeAsync(0);
		last!.crash();
		expect(core.state.get("plugins.instances.wx")).toMatchObject({
			status: "degraded",
			restarts: 1,
		});
		expect(
			core.state.get("plugins.capabilities.weather.current"),
		).toMatchObject({ stale: true, data: { temperature: 12 } });
		await vi.advanceTimersByTimeAsync(1000);
		expect(control.launches).toBe(2);
		expect(core.state.get("plugins.instances.wx.status")).toBe("ok");
		for (const wait of [2000, 4000, 8000]) {
			last!.crash();
			await vi.advanceTimersByTimeAsync(wait);
		}
		last!.crash();
		expect(core.state.get("plugins.instances.wx.status")).toBe("down");
		expect(core.state.get("health.items")).toMatchObject({
			"plugin:wx": { status: "down" },
		});
		await vi.advanceTimersByTimeAsync(120_000);
		const launches = control.launches;
		expect(launches).toBe(5);
		await core.invoke("plugin.restart", { instanceId: "wx" }, ui);
		await vi.advanceTimersByTimeAsync(0);
		expect(core.state.get("plugins.instances.wx.status")).toBe("ok");
	});

	it("restarts an instance that stops answering heartbeats", async () => {
		const control = { launches: 0, hang: false };
		const core = makeCore({
			pluginLauncher: inProcess(weatherPlugin, control),
		});
		core.plugins.add(config());
		await vi.advanceTimersByTimeAsync(0);
		control.hang = true;
		await vi.advanceTimersByTimeAsync(5000 * 4);
		expect(core.state.get("plugins.instances.wx")).toMatchObject({
			status: "degraded",
			reason: "Stopped responding",
		});
	});

	it("lets a plugin request only granted commands", async () => {
		const results: unknown[] = [];
		const requester = (): PluginDefinition => ({
			pluginId: "req",
			version: "1",
			provides: [],
			async start(ctx) {
				results.push(
					await ctx.invoke("notify.raise", { urgency: "notice", title: "Hi" }),
				);
				results.push(await ctx.invoke("display.sleep", {}));
			},
		});
		const core = makeCore({
			pluginLauncher: inProcess(requester, { launches: 0 }),
		});
		core.plugins.add({
			...config(["notify.raise", "display.sleep"]),
			instanceId: "req",
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(results[0]).toMatchObject({ status: "ok" });
		// Granted, but display.sleep is not exposed to the plugin channel.
		expect(results[1]).toMatchObject({
			status: "rejected",
			reason: "not-exposed",
		});
		const ungranted = makeCore({
			pluginLauncher: inProcess(requester, { launches: 0 }),
		});
		results.length = 0;
		ungranted.plugins.add({ ...config([]), instanceId: "req" });
		await vi.advanceTimersByTimeAsync(0);
		expect(results[0]).toMatchObject({ reason: "not-granted" });
	});
});

describe("replacing and removing instances", () => {
	it("restarts an instance with new credentials and forgets a removed one", async () => {
		const control = { launches: 0 };
		const launched: PluginInstanceConfig[] = [];
		const launcher = inProcess(weatherPlugin, control);
		const core = makeCore({
			pluginLauncher: (c) => {
				launched.push(c);
				return launcher(c);
			},
		});
		core.plugins.add(config());
		await vi.advanceTimersByTimeAsync(0);
		const replaced = core.plugins.replace({
			...config(),
			credentials: { token: "new" },
		});
		await vi.advanceTimersByTimeAsync(5_000);
		await replaced;
		await vi.advanceTimersByTimeAsync(0);
		expect(launched.map((c) => c.credentials.token)).toEqual(["secret", "new"]);
		expect(core.plugins.instanceIds()).toEqual(["wx"]);
		const removed = core.plugins.remove("wx");
		await vi.advanceTimersByTimeAsync(5_000);
		await removed;
		expect(core.plugins.instanceIds()).toEqual([]);
		expect(core.state.get("plugins.instances.wx")).toBeUndefined();
		expect(core.state.get("plugins.capabilities.weather.current")).toBeFalsy();
		expect(core.state.get("health.items")).not.toHaveProperty("plugin:wx");
	});
});

describe("Test connection (probe, ADR-031)", () => {
	it("asks a short-lived copy, which never starts, and stops it", async () => {
		const control = { launches: 0 };
		let killed = 0;
		const launcher = inProcess(
			() => ({
				...weatherPlugin(),
				probe: async ({ credentials }) =>
					credentials.token === "good"
						? { ok: true }
						: { ok: false, code: "auth", message: "refused" },
			}),
			control,
		);
		const core = makeCore({
			pluginLauncher: (c) => {
				const conn = launcher(c);
				return { ...conn, kill: () => (killed++, conn.kill()) };
			},
		});
		vi.useRealTimers();
		const probe = (token: string) =>
			core.plugins.probe({ ...config(), credentials: { token } });
		expect(await probe("good")).toEqual({ ok: true });
		expect(await probe("bad")).toEqual({
			ok: false,
			code: "auth",
			message: "refused",
		});
		expect(control.launches).toBe(2);
		expect(killed).toBe(2);
		// It never joined the hub.
		expect(core.plugins.instanceIds()).toEqual([]);
		expect(core.state.get("plugins.capabilities.weather.current")).toBeFalsy();
	});

	it("reports not-supported and timeouts", async () => {
		const core = makeCore({
			pluginLauncher: inProcess(weatherPlugin, { launches: 0 }),
		});
		vi.useRealTimers();
		expect(await core.plugins.probe(config())).toMatchObject({
			ok: false,
			code: "not-supported",
		});
		const hung = makeCore({
			pluginLauncher: inProcess(weatherPlugin, { launches: 0, hang: true }),
		});
		vi.useRealTimers();
		expect(await hung.plugins.probe(config(), 20)).toMatchObject({
			code: "timeout",
		});
	});
});

describe("Settings choices (lookup, ADR-031)", () => {
	it("asks a short-lived copy and passes on only bounded, well-formed items", async () => {
		const seen: unknown[] = [];
		const core = makeCore({
			pluginLauncher: inProcess(
				() => ({
					...weatherPlugin(),
					lookup: async (params) => {
						seen.push(params);
						return {
							ok: true,
							items: [
								{ id: "nr:ECR", name: "East Croydon", detail: "ECR" },
								{ id: "", name: "no id" },
								{ id: "x", name: "n".repeat(500) },
								"junk",
							],
							notice: "Add a key",
						} as never;
					},
				}),
				{ launches: 0 },
			),
		});
		vi.useRealTimers();
		const r = await core.plugins.lookup(config(), {
			kind: "stations",
			query: "croy",
			settings: {},
			credentials: {},
			dataDir: "/d",
		});
		expect(r).toEqual({
			ok: true,
			items: [
				{ id: "nr:ECR", name: "East Croydon", detail: "ECR" },
				{ id: "x", name: "n".repeat(200) },
			],
			notice: "Add a key",
		});
		expect(seen).toEqual([
			{
				kind: "stations",
				query: "croy",
				settings: {},
				credentials: {},
				dataDir: "/d",
			},
		]);
		expect(core.plugins.instanceIds()).toEqual([]);
	});

	it("reports a plugin without lookups as not-supported", async () => {
		const core = makeCore({
			pluginLauncher: inProcess(weatherPlugin, { launches: 0 }),
		});
		vi.useRealTimers();
		expect(
			await core.plugins.lookup(config(), {
				kind: "x",
				settings: {},
				credentials: {},
				dataDir: "/d",
			}),
		).toMatchObject({ ok: false, code: "not-supported" });
	});
});

describe("notify.raise grants by urgency (design 4.1)", () => {
	it("allows info and notice with notify.raise, and interrupt only with notify.raise:interrupt", async () => {
		const host = makeCore().plugins;
		host.add({ ...config(["notify.raise"]), instanceId: "a", entry: "x" });
		expect(host.isGranted("a", "notify.raise", { urgency: "notice" })).toBe(
			true,
		);
		expect(host.isGranted("a", "notify.raise", { urgency: "interrupt" })).toBe(
			false,
		);
		host.add({
			...config(["notify.raise:interrupt"]),
			instanceId: "b",
			entry: "x",
		});
		expect(host.isGranted("b", "notify.raise", { urgency: "interrupt" })).toBe(
			true,
		);
		expect(host.isGranted("b", "notify.raise", { urgency: "alarm" })).toBe(
			false,
		);
	});
});
