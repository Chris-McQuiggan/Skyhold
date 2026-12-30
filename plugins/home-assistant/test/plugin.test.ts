import { toHealthReasons, type HealthWhy } from "@skyhold/sdk";
import type { PluginContext, PluginDefinition } from "@skyhold/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A fake Home Assistant WebSocket connection: answers, subscriptions and listeners by name. */
class FakeConnection {
	haVersion = "2026.12.0";
	connected = true;
	listeners = new Map<string, (c: unknown, e?: unknown) => void>();
	/** Answers to `sendMessagePromise`, by message type; an Error is thrown. */
	answers: Record<string, unknown> = {
		"config/entity_registry/list": [
			{ entity_id: "light.kitchen", device_id: "d1" },
		],
		"config/area_registry/list": [{ area_id: "kitchen", name: "Kitchen" }],
		"config/device_registry/list": [{ id: "d1", area_id: "kitchen" }],
		get_states: [
			{
				entity_id: "calendar.family",
				attributes: { friendly_name: "Family" },
			},
		],
	};
	subscriptions = new Map<string, (event: unknown) => void>();
	failSubscribe = new Set<string>();
	addEventListener(name: string, fn: (c: unknown, e?: unknown) => void) {
		this.listeners.set(name, fn);
	}
	ping = vi.fn(async () => {});
	reconnect = vi.fn();
	close = vi.fn();
	sendMessagePromise = vi.fn(async (msg: { type: string }) => {
		const a = this.answers[msg.type];
		if (a instanceof Error) throw a;
		return a;
	});
	subscribeMessage = vi.fn(
		async (
			cb: (event: unknown) => void,
			msg: { type: string; entity_id: string; forecast_type?: string },
		) => {
			const key = `${msg.type}:${msg.entity_id}${msg.forecast_type ? `:${msg.forecast_type}` : ""}`;
			if (this.failSubscribe.has(key)) throw new Error("not supported");
			this.subscriptions.set(key, cb);
			return () => {};
		},
	);
	subscribeEvents = vi.fn(
		async (cb: (event: unknown) => void, type: string) => {
			if (this.failSubscribe.has(type)) throw new Error("not supported");
			this.subscriptions.set(type, cb);
			return () => {};
		},
	);
}

const ws = vi.hoisted(() => ({
	connection: null as unknown,
	failure: null as unknown,
	onEntities: null as ((e: Record<string, unknown>) => void) | null,
	callService: null as unknown as ReturnType<typeof import("vitest").vi.fn>,
}));
vi.mock("home-assistant-js-websocket", async () => {
	const { vi } = await import("vitest");
	ws.callService = vi.fn(async () => {});
	return {
		ERR_INVALID_AUTH: 2,
		createLongLivedTokenAuth: (url: string, token: string) => ({ url, token }),
		createSocket: vi.fn(),
		createConnection: vi.fn(
			async (o: { createSocket: (x: unknown) => unknown }) => {
				if (ws.failure !== null) throw ws.failure;
				// Every connection goes through the network check.
				o.createSocket({});
				return ws.connection;
			},
		),
		subscribeEntities: (
			_c: unknown,
			cb: (e: Record<string, unknown>) => void,
		) => {
			ws.onEntities = cb;
		},
		callService: (...args: unknown[]) =>
			(ws.callService as (...a: unknown[]) => unknown)(...args),
	};
});

const URL_BASE = "http://ha.test:8123";
const settle = () => vi.advanceTimersByTimeAsync(0);

const state = (
	entity_id: string,
	s: string,
	attributes: Record<string, unknown> = {},
) => ({
	entity_id,
	state: s,
	attributes,
	last_changed: "2026-12-11T08:00:00Z",
	last_updated: "2026-12-11T08:00:00Z",
	context: { id: "c" },
});

function context(
	settings: Record<string, unknown> = {},
	credentials: Record<string, string> = { token: "t0ken" },
) {
	const published: Array<[string, unknown]> = [];
	const health: Array<[string, string | undefined]> = [];
	/** What each report of a degraded state said is out of date; undefined is everything. */
	const outOfDate: Array<string[] | undefined> = [];
	const logs: Array<[string, string, unknown]> = [];
	const invoke = vi.fn(async () => ({ status: "shown" }) as unknown);
	const ctx = {
		instanceId: "ha",
		settings: { url: URL_BASE, ...settings },
		credentials,
		dataDir: "",
		publish: (c: string, d: unknown) => published.push([c, d]),
		// The English text of each reason, as the hub logs it (ADR-043).
		health: (s: string, r?: HealthWhy, _?: string, stale?: string[]) => {
			health.push([s, r === undefined ? undefined : toHealthReasons(r).text]);
			if (s === "degraded") outOfDate.push(stale);
		},
		log: (l: string, m: string, d?: unknown) => logs.push([l, m, d]),
		suggestTimer: () => {},
		invoke,
		cast: {} as PluginContext["cast"],
	} as unknown as PluginContext;
	const latest = (capability: string) =>
		published.filter(([c]) => c === capability).at(-1)?.[1] as
			Record<string, unknown> | undefined;
	return { ctx, published, health, outOfDate, logs, invoke, latest };
}

let plugin: PluginDefinition;
let conn: FakeConnection;
let fetched: string[];
let fetchAnswer: (url: string) => Response | Promise<Response>;

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"] });
	vi.setSystemTime(new Date("2026-12-11T09:00:00Z"));
	vi.resetModules();
	conn = new FakeConnection();
	ws.connection = conn;
	ws.failure = null;
	ws.onEntities = null;
	fetched = [];
	fetchAnswer = () => Response.json([]);
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string) => {
			fetched.push(String(url));
			return fetchAnswer(String(url));
		}),
	);
	const { createHomeAssistantPlugin } = await import("../src/plugin");
	plugin = createHomeAssistantPlugin();
});
afterEach(() => {
	plugin.stop?.();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("Home Assistant plugin start", () => {
	it("reports bad settings and a missing token as down, without connecting", async () => {
		const bad = context({ url: "ftp://nope" });
		await plugin.start!(bad.ctx);
		expect(bad.health).toEqual([
			["down", "Settings: settings.url must be an http(s) URL"],
		]);
		const noToken = context({}, {});
		await plugin.start!(noToken.ctx);
		expect(noToken.health).toEqual([["down", "No access token configured"]]);
	});

	it("reports a rejected token as down and does not retry", async () => {
		ws.failure = 2;
		const c = context();
		await plugin.start!(c.ctx);
		expect(c.health).toEqual([
			["down", "Home Assistant rejected the access token"],
		]);
		expect(c.logs[0]?.[0]).toBe("error");
	});

	it("exits for a restart with backoff when Home Assistant cannot be reached", async () => {
		ws.failure = 1;
		const exit = vi
			.spyOn(process, "exit")
			.mockImplementation((() => {}) as never);
		const c = context();
		await plugin.start!(c.ctx);
		expect(c.health).toEqual([["down", "Home Assistant unavailable"]]);
		expect(exit).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(30_000);
		expect(exit).toHaveBeenCalledWith(1);
		exit.mockRestore();
	});

	it("follows the connection's health through disconnects and reconnects", async () => {
		const c = context();
		await plugin.start!(c.ctx);
		expect(c.health).toEqual([["ok", undefined]]);
		conn.listeners.get("disconnected")!(conn);
		conn.listeners.get("reconnect-error")!(conn, 1);
		conn.listeners.get("reconnect-error")!(conn, 2);
		conn.listeners.get("ready")!(conn);
		expect(c.health.slice(1)).toEqual([
			["degraded", "Reconnecting to Home Assistant"],
			["down", "Home Assistant rejected the access token"],
			["ok", undefined],
		]);
	});

	it("publishes included entities with their device's area, once per change", async () => {
		const c = context({ entities: { include: ["light"] } });
		await plugin.start!(c.ctx);
		const entities = {
			"light.kitchen": state("light.kitchen", "on", {
				friendly_name: "Kitchen",
				supported_color_modes: ["onoff"],
			}),
			"sensor.other": state("sensor.other", "1"),
		};
		ws.onEntities!(entities);
		ws.onEntities!({ ...entities });
		const pubs = c.published.filter(([cap]) => cap === "entities");
		expect(pubs).toHaveLength(1);
		const list = (
			pubs[0]![1] as { entities: Array<{ id: string; area?: string }> }
		).entities;
		expect(list.map((e) => e.id)).toEqual(["light.kitchen"]);
		expect(list[0]).toMatchObject({ area: "Kitchen" });
	});

	it("shows every included entity when the registry cannot be read", async () => {
		conn.answers["config/entity_registry/list"] = new Error("forbidden");
		const c = context({ entities: { include: ["light"] } });
		await plugin.start!(c.ctx);
		expect(c.logs).toContainEqual([
			"warn",
			"Entity registry unavailable; all included entities are shown",
			{ error: "Error: forbidden" },
		]);
	});

	it("routes entity calls only to published entities, without targeting fields", async () => {
		const c = context({ entities: { include: ["light"] } });
		await plugin.start!(c.ctx);
		ws.onEntities!({
			"light.kitchen": state("light.kitchen", "on", {
				supported_color_modes: ["onoff"],
			}),
		});
		await plugin.commands!["entities.call"]!(
			{
				entity: "light.kitchen",
				action: "turn_off",
				data: { entity_id: "light.other", area_id: "x" },
			},
			{} as never,
		);
		expect(ws.callService).toHaveBeenCalledWith(
			conn,
			"light",
			"turn_off",
			{},
			{ entity_id: "light.kitchen" },
		);
		await expect(
			plugin.commands!["entities.call"]!(
				{ entity: "lock.front", action: "unlock" },
				{} as never,
			),
		).rejects.toThrow("No such entity");
	});

	it("publishes weather from the entity and both forecasts, in Celsius", async () => {
		const c = context({ weather: "weather.home" });
		await plugin.start!(c.ctx);
		ws.onEntities!({
			"weather.home": state("weather.home", "sunny", {
				temperature: 68,
				temperature_unit: "°F",
				humidity: 50,
				supported_features: 3,
			}),
		});
		expect(c.latest("weather.current")).toMatchObject({ temperature: 20 });
		const forecast = [
			{
				datetime: "2026-12-12T00:00:00Z",
				condition: "rainy",
				temperature: 50,
				templow: 41,
			},
		];
		conn.subscriptions.get("weather/subscribe_forecast:weather.home:daily")!({
			type: "daily",
			forecast,
		});
		conn.subscriptions.get("weather/subscribe_forecast:weather.home:hourly")!({
			type: "hourly",
			forecast: null,
		});
		expect(c.latest("weather.forecast")).toMatchObject({
			daily: [{ time: "2026-12-12", temperature: 10, low: 5 }],
			hourly: [],
		});
	});

	it("follows the days and nights of weather without a daily forecast", async () => {
		const c = context({ weather: "weather.home" });
		await plugin.start!(c.ctx);
		const home = (supported_features: number) =>
			ws.onEntities!({
				"weather.home": state("weather.home", "sunny", { supported_features }),
			});
		const followed = () =>
			[...conn.subscriptions.keys()]
				.filter((k) => k.startsWith("weather/"))
				.map((k) => k.split(":").at(-1));
		home(2 | 4);
		await settle();
		expect(followed()).toEqual(["hourly", "twice_daily"]);
		conn.subscriptions.get(
			"weather/subscribe_forecast:weather.home:twice_daily",
		)!({
			type: "twice_daily",
			forecast: [
				{
					datetime: "2026-12-12T06:00:00-05:00",
					is_daytime: true,
					temperature: 7,
				},
				{
					datetime: "2026-12-12T18:00:00-05:00",
					is_daytime: false,
					temperature: 2,
				},
			],
		});
		expect(c.latest("weather.forecast")).toMatchObject({
			daily: [{ time: "2026-12-12T11:00:00Z", temperature: 7, low: 2 }],
		});
		expect(c.logs.filter(([level]) => level === "warn")).toEqual([]);
	});

	it("asks only for a forecast that the entity has, and logs once that there is none", async () => {
		const c = context({ weather: "weather.home" });
		await plugin.start!(c.ctx);
		const home = (s: string) => ({
			"weather.home": state("weather.home", s, { supported_features: 1 | 4 }),
		});
		ws.onEntities!(home("unavailable"));
		expect(c.logs.filter(([level]) => level === "warn")).toEqual([]);
		ws.onEntities!(home("sunny"));
		ws.onEntities!(home("cloudy"));
		await settle();
		expect([...conn.subscriptions.keys()]).toContain(
			"weather/subscribe_forecast:weather.home:daily",
		);
		for (const other of ["hourly", "twice_daily"])
			expect([...conn.subscriptions.keys()]).not.toContain(
				`weather/subscribe_forecast:weather.home:${other}`,
			);
		expect(c.logs.filter(([level]) => level === "warn")).toEqual([
			[
				"warn",
				"Cannot follow the hourly forecast",
				{ entity: "weather.home", error: "Its entity has none" },
			],
		]);
	});

	it("follows the forecasts anew when the weather was loaded again", async () => {
		const c = context({ weather: "weather.home" });
		await plugin.start!(c.ctx);
		const key = "weather/subscribe_forecast:weather.home:daily";
		const home = (s: string) =>
			ws.onEntities!({
				"weather.home": state("weather.home", s, { supported_features: 3 }),
			});
		const day = (temperature: number) => ({
			datetime: "2026-12-12T00:00:00Z",
			condition: "rainy",
			temperature,
		});
		home("sunny");
		await settle();
		const before = conn.subscriptions.get(key)!;
		before({ type: "daily", forecast: [day(5)] });
		home("unavailable");
		home("rainy");
		await settle();
		const after = conn.subscriptions.get(key)!;
		expect(after).not.toBe(before);
		after({ type: "daily", forecast: [day(9)] });
		const daily = () =>
			(
				c.latest("weather.forecast") as {
					daily: Array<{ temperature: number }>;
				}
			).daily[0]!.temperature;
		expect(daily()).toBe(9);
		before({ type: "daily", forecast: [day(1)] });
		expect(daily()).toBe(9);
	});

	it("shows what is moved to another area, renamed or hidden", async () => {
		const c = context({ entities: { include: ["light"] } });
		await plugin.start!(c.ctx);
		const read = () => conn.subscriptions.get("entity_registry_updated")!({});
		// Nothing is told before Home Assistant has told what there is.
		read();
		await vi.advanceTimersByTimeAsync(1_000);
		expect(c.published).toEqual([]);
		ws.onEntities!({ "light.kitchen": state("light.kitchen", "on") });
		const shown = () =>
			(c.latest("entities") as { entities: Array<{ area?: string }> }).entities;
		expect(shown()).toMatchObject([{ area: "Kitchen" }]);
		conn.answers["config/area_registry/list"] = [
			{ area_id: "kitchen", name: "Galley" },
		];
		conn.subscriptions.get("area_registry_updated")!({});
		await vi.advanceTimersByTimeAsync(1_000);
		expect(shown()).toMatchObject([{ area: "Galley" }]);
		conn.answers["config/entity_registry/list"] = [
			{ entity_id: "light.kitchen", device_id: "d1", hidden_by: "user" },
		];
		read();
		await vi.advanceTimersByTimeAsync(1_000);
		expect(shown()).toEqual([]);
		// It may have changed while Home Assistant was away, which tells nobody.
		conn.answers["config/entity_registry/list"] = [];
		conn.listeners.get("disconnected")!(conn);
		conn.listeners.get("ready")!(conn);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(shown()).toHaveLength(1);
	});

	it("publishes presence, travel time and line status", async () => {
		const c = context({
			presence: ["binary_sensor.kitchen_pir"],
			travel: [
				{
					name: "Work",
					entity: "sensor.to_work",
					usualEntity: "sensor.to_work_usual",
				},
			],
			transit: [{ entity: "sensor.victoria_line", name: "Victoria" }],
		});
		await plugin.start!(c.ctx);
		const entities = {
			"binary_sensor.kitchen_pir": state("binary_sensor.kitchen_pir", "on"),
			"sensor.to_work": state("sensor.to_work", "25", {
				unit_of_measurement: "min",
			}),
			"sensor.to_work_usual": state("sensor.to_work_usual", "20"),
			"sensor.victoria_line": state("sensor.victoria_line", "Wibbly wobbly"),
		};
		ws.onEntities!(entities);
		ws.onEntities!({ ...entities });
		expect(c.latest("presence")).toMatchObject({ occupied: true });
		expect(c.latest("travel.time")).toBeDefined();
		expect(c.latest("transit.status")).toBeDefined();
		// Unrecognised wording is logged once per line and wording.
		const unrecognised = c.logs.filter(([, m]) =>
			m.startsWith("Line status wording not recognised"),
		);
		expect(unrecognised).toHaveLength(1);
	});

	it("publishes cameras, with the doorbell's camera, once per change", async () => {
		const c = context({
			cameras: ["camera.garden"],
			doorbells: [
				{ entity: "event.front_door", cameras: ["camera.front_door"] },
			],
		});
		await plugin.start!(c.ctx);
		const entities = {
			"camera.garden": state("camera.garden", "idle"),
			"camera.front_door": state("camera.front_door", "idle"),
		};
		ws.onEntities!(entities);
		ws.onEntities!({ ...entities });
		const pubs = c.published.filter(([cap]) => cap === "camera.stream");
		expect(pubs).toHaveLength(1);
		expect(
			(pubs[0]![1] as { cameras: unknown[] }).cameras.length,
		).toBeGreaterThanOrEqual(2);
	});

	it("keeps a hung connection alive by reconnecting", async () => {
		const c = context();
		await plugin.start!(c.ctx);
		conn.ping.mockImplementation(() => new Promise(() => {}));
		await vi.advanceTimersByTimeAsync(5 * 60_000);
		expect(conn.reconnect).toHaveBeenCalledWith(true);
		expect(c.health).toContainEqual([
			"degraded",
			"Reconnecting to Home Assistant",
		]);
	});
});

describe("Home Assistant doorbell", () => {
	const doorbell = {
		doorbells: [
			{
				entity: "event.front_door",
				title: "Front door",
				cameras: ["camera.front_door"],
			},
		],
	};
	const ring = (s: string) => ({
		"event.front_door": state("event.front_door", s, {
			friendly_name: "Front door",
		}),
		"camera.front_door": state("camera.front_door", "idle"),
	});

	it("fetches the still and raises the interrupt together on a ring", async () => {
		fetchAnswer = () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 1]));
		const c = context(doorbell);
		await plugin.start!(c.ctx);
		ws.onEntities!(ring("2026-12-11T08:59:00Z"));
		ws.onEntities!(ring("2026-12-11T09:00:00Z"));
		await settle();
		expect(c.invoke).toHaveBeenCalledWith(
			"notify.raise",
			expect.objectContaining({}),
		);
		expect(fetched).toEqual([`${URL_BASE}/api/camera_proxy/camera.front_door`]);
		expect(c.logs.map(([, m]) => m)).toEqual(
			expect.arrayContaining([
				"Doorbell still ready",
				"Doorbell notification requested",
			]),
		);
		// The overlay's first picture is served from memory.
		const media = await plugin.media!({
			ref: "camera.front_door:still",
		} as never);
		expect(media).toMatchObject({ contentType: "image/jpeg", maxAge: 0 });
		expect(fetched).toHaveLength(1);
	});

	it("logs a notification the core refuses", async () => {
		const c = context(doorbell);
		c.invoke.mockRejectedValueOnce(new Error("no grant"));
		await plugin.start!(c.ctx);
		ws.onEntities!(ring("a"));
		ws.onEntities!(ring("b"));
		await settle();
		expect(c.logs).toContainEqual([
			"warn",
			"Doorbell notification failed",
			{ error: "Error: no grant" },
		]);
	});

	it("serves a small still, an old one only briefly after a failure, and nothing unknown", async () => {
		fetchAnswer = () => new Response(new Uint8Array([1, 2, 3]));
		const c = context(doorbell);
		await plugin.start!(c.ctx);
		expect(await plugin.media!({ ref: "nonsense" } as never)).toBeNull();
		const small = await plugin.media!({
			ref: "camera.front_door:small",
		} as never);
		expect(small).toMatchObject({ contentType: "image/jpeg" });
		expect(fetched.at(-1)).toBe(
			`${URL_BASE}/api/camera_proxy/camera.front_door?width=960&height=540`,
		);
		fetchAnswer = () => new Response("", { status: 502 });
		await vi.advanceTimersByTimeAsync(1_000);
		expect(
			await plugin.media!({ ref: "camera.front_door:small" } as never),
		).not.toBeNull();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(
			await plugin.media!({ ref: "camera.front_door:small" } as never),
		).toBeNull();
	});

	it("serves no still before it has started", async () => {
		expect(
			await plugin.media!({ ref: "camera.front_door:still" } as never),
		).toBeNull();
	});
});

describe("Home Assistant to-do lists", () => {
	const items = [
		{ uid: "1", summary: "Milk", status: "needs_action" },
		{ uid: "2", summary: "Eggs", status: "completed" },
	];

	it("publishes each list with its name and features, and changes it through todo actions", async () => {
		const c = context({ todo: ["todo.shopping"] });
		await plugin.start!(c.ctx);
		const shopping = (friendly_name: string) =>
			ws.onEntities!({
				"todo.shopping": state("todo.shopping", "1", {
					friendly_name,
					supported_features: 7,
				}),
			});
		shopping("Shopping");
		conn.subscriptions.get("todo/item/subscribe:todo.shopping")!({ items });
		const names = () =>
			(c.latest("lists") as { lists: Array<{ name: string }> }).lists.map(
				(l) => l.name,
			);
		expect(names()).toEqual(["Shopping"]);
		shopping("Food");
		expect(names()).toEqual(["Food"]);
		await plugin.commands!["lists.add"]!(
			{ list: "todo.shopping", text: "Bread" },
			{} as never,
		);
		await plugin.commands!["lists.check"]!(
			{ list: "todo.shopping", item: "1" },
			{} as never,
		);
		expect(ws.callService).toHaveBeenCalledWith(
			conn,
			"todo",
			"add_item",
			{ item: "Bread" },
			{ entity_id: "todo.shopping" },
		);
		expect(ws.callService).toHaveBeenCalledWith(
			conn,
			"todo",
			"update_item",
			{ item: "1", status: "completed" },
			{ entity_id: "todo.shopping" },
		);
		// A list update without items is an empty list.
		conn.subscriptions.get("todo/item/subscribe:todo.shopping")!({});
		expect(JSON.stringify(c.latest("lists"))).not.toContain("Milk");
	});

	const CHORES = "todo/item/subscribe:todo.chores";
	const chores = (s: string) =>
		ws.onEntities!({ "todo.chores": state("todo.chores", s) });
	const texts = (c: ReturnType<typeof context>) =>
		(
			c.latest("lists") as { lists: Array<{ items: Array<{ text: string }> }> }
		).lists[0]!.items.map((i) => i.text);

	it("follows a list anew when what is behind it was loaded again", async () => {
		const c = context({ todo: ["todo.chores"] });
		await plugin.start!(c.ctx);
		chores("2");
		await settle();
		conn.subscriptions.get(CHORES)!({ items });
		conn.subscriptions.delete(CHORES);
		chores("unavailable");
		// It stays on the panel meanwhile.
		expect(texts(c)).toEqual(["Milk", "Eggs"]);
		chores("1");
		await settle();
		conn.subscriptions.get(CHORES)!({ items: items.slice(0, 1) });
		expect(texts(c)).toEqual(["Milk"]);
	});

	it("follows a list anew after Home Assistant was restarted, once it is there", async () => {
		const c = context({ todo: ["todo.chores"] });
		await plugin.start!(c.ctx);
		chores("2");
		await settle();
		conn.subscriptions.delete(CHORES);
		conn.listeners.get("disconnected")!(conn);
		conn.failSubscribe.add(CHORES);
		conn.listeners.get("ready")!(conn);
		await vi.advanceTimersByTimeAsync(5_000);
		conn.failSubscribe.clear();
		await vi.advanceTimersByTimeAsync(5_000);
		conn.subscriptions.get(CHORES)!({ items });
		expect(texts(c)).toEqual(["Milk", "Eggs"]);
		expect(c.logs.filter(([level]) => level === "warn")).toEqual([]);
	});

	it("logs a list that Home Assistant does not have, and one that it keeps refusing", async () => {
		const c = context({ todo: ["todo.chores", "todo.gone"] });
		conn.failSubscribe.add(CHORES);
		await plugin.start!(c.ctx);
		chores("2");
		chores("3");
		await vi.advanceTimersByTimeAsync(60_000);
		const message = "Cannot follow a to-do list";
		expect(c.logs.filter(([level]) => level === "warn")).toEqual([
			[
				"warn",
				message,
				{ entity: "todo.gone", error: "Home Assistant has no such entity" },
			],
			[
				"warn",
				message,
				{ entity: "todo.chores", error: "Error: not supported" },
			],
		]);
	});
});

describe("Home Assistant timer lists", () => {
	const KEY = "timer_list/item/subscribe:timer_list.kitchen";
	const list = () => ({
		"timer_list.kitchen": state("timer_list.kitchen", "0", {
			friendly_name: "Kitchen Timers",
			supported_features: 63,
		}),
	});

	it("follows the satellites' lists, and changes them through timer list actions", async () => {
		conn.answers["config/entity_registry/list"] = [
			{ entity_id: "timer_list.kitchen", device_id: "d1" },
		];
		conn.answers["config/device_registry/list"] = [
			{ id: "d1", name: "Kitchen", area_id: "kitchen" },
		];
		const c = context();
		await plugin.start!(c.ctx);
		ws.onEntities!(list());
		await settle();
		conn.subscriptions.get(KEY)!({ type: "timers", timers: [] });
		const now = () =>
			(c.latest("timers") as { lists: Array<Record<string, unknown>> })
				.lists[0];
		expect(now()).toMatchObject({
			id: "timer_list.kitchen",
			name: "Kitchen",
			satellite: "d1",
			live: true,
			timers: [],
		});
		ws.callService.mockResolvedValueOnce({
			response: { "timer_list.kitchen": { timer_id: "T1" } },
		});
		expect(
			await plugin.commands!["timers.start"]!(
				{ list: "timer_list.kitchen", durationMs: 60_000, name: "Eggs" },
				{} as never,
			),
		).toEqual({ id: "T1" });
		expect(ws.callService).toHaveBeenCalledWith(
			conn,
			"timer_list",
			"create_timer",
			{ name: "Eggs", duration: { seconds: 60 } },
			{ entity_id: "timer_list.kitchen" },
			true,
		);

		// After a restart it is subscribed to again here, once Home Assistant has it.
		conn.listeners.get("disconnected")!(conn);
		expect(now()).toMatchObject({ live: false });
		conn.failSubscribe.add(KEY);
		conn.listeners.get("ready")!(conn);
		await settle();
		conn.failSubscribe.clear();
		await vi.advanceTimersByTimeAsync(10_000);
		conn.subscriptions.get(KEY)!({ type: "timers", timers: [] });
		expect(now()).toMatchObject({ live: true });
		expect(
			conn.subscribeMessage.mock.calls.map((call) => call.slice(1)),
		).toContainEqual([
			{ type: "timer_list/item/subscribe", entity_id: "timer_list.kitchen" },
			{ resubscribe: false },
		]);
	});

	it("hears when a satellite is given another name", async () => {
		conn.failSubscribe.add("entity_registry_updated");
		const c = context();
		await plugin.start!(c.ctx);
		ws.onEntities!(list());
		conn.answers["config/entity_registry/list"] = [
			{ entity_id: "timer_list.kitchen", device_id: "d1" },
		];
		conn.answers["config/device_registry/list"] = [
			{ id: "d1", name: "Kitchen", name_by_user: "Galley" },
		];
		conn.subscriptions.get("device_registry_updated")!({});
		await vi.advanceTimersByTimeAsync(1_000);
		expect(c.latest("timers")).toMatchObject({ lists: [{ name: "Galley" }] });
		expect(c.logs).toContainEqual([
			"warn",
			"Cannot follow what changes in a registry",
			{ kind: "entity", error: "Error: not supported" },
		]);
	});

	it("says that there are none", async () => {
		const c = context();
		await plugin.start!(c.ctx);
		ws.onEntities!({});
		expect(c.latest("timers")).toEqual({ version: 1, lists: [] });
	});
});

describe("Home Assistant calendars", () => {
	const event = {
		summary: "Dentist",
		start: { dateTime: "2026-12-12T10:00:00Z" },
		end: { dateTime: "2026-12-12T11:00:00Z" },
	};

	it("reads each calendar over REST, named from its entity, and refreshes them", async () => {
		fetchAnswer = () => Response.json([event]);
		const c = context({
			calendars: ["calendar.family", { entity: "calendar.work", name: "Work" }],
		});
		await plugin.start!(c.ctx);
		expect(fetched).toHaveLength(2);
		expect(fetched[0]).toMatch(
			new RegExp(`^${URL_BASE}/api/calendars/calendar.family\\?start=`),
		);
		const cal = c.latest("calendar.events") as {
			calendars: Array<{ id: string; name: string }>;
			events: unknown[];
		};
		expect(cal.calendars).toEqual([
			{ id: "calendar.family", name: "Family" },
			{ id: "calendar.work", name: "Work" },
		]);
		expect(cal.events).toHaveLength(2);
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		expect(fetched).toHaveLength(4);
	});

	it("reports failing calendars as degraded and tries them again soon", async () => {
		fetchAnswer = () => new Response("", { status: 500 });
		const c = context({ calendars: ["calendar.family"] });
		await plugin.start!(c.ctx);
		expect(c.health).toContainEqual([
			"degraded",
			"1 calendar(s) could not be read",
		]);
		// The lights, lists and the rest are as they were.
		expect(c.outOfDate).toEqual([["calendar.events"]]);
		expect(c.latest("calendar.events")).toBeUndefined();
		fetchAnswer = () => Response.json([event]);
		await vi.advanceTimersByTimeAsync(30_000);
		expect(fetched).toHaveLength(2);
		expect(c.health.at(-1)).toEqual(["ok", undefined]);
		expect(c.latest("calendar.events")).toBeDefined();
	});
});

describe("Home Assistant connection test", () => {
	it("checks the settings and token, then asks the API", async () => {
		expect(
			await plugin.probe!({
				settings: { url: "nope" },
				credentials: {},
			} as never),
		).toMatchObject({ ok: false });
		expect(
			await plugin.probe!({
				settings: { url: URL_BASE },
				credentials: {},
			} as never),
		).toMatchObject({ ok: false });
		fetchAnswer = () => Response.json({ message: "API running." });
		vi.useRealTimers();
		const result = await plugin.probe!({
			settings: { url: URL_BASE },
			credentials: { token: "t" },
		} as never);
		expect(result).toMatchObject({ ok: true });
		expect(fetched.at(-1)).toBe(`${URL_BASE}/api/`);
	});
});

describe("Home Assistant without a connection", () => {
	it("refuses routed calls", async () => {
		await expect(
			plugin.commands!["lists.add"]!(
				{ list: "todo.shopping", text: "x" },
				{} as never,
			),
		).rejects.toThrow();
		await expect(
			plugin.commands!["timers.start"]!(
				{ list: "timer_list.kitchen", durationMs: 60_000 },
				{} as never,
			),
		).rejects.toMatchObject({ code: "unavailable" });
	});
});
