import { afterEach, describe, expect, it, vi } from "vitest";
import {
	isSafeResponseTopic,
	MqttBridge,
	type MqttClientLike,
	type MqttMessagePacket,
	type MqttPublishOptions,
	topicProblem,
	topicRoot,
} from "../src/mqtt/bridge";
import { makeCore, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

type MessageListener = (
	topic: string,
	payload: Buffer,
	packet: MqttMessagePacket,
) => void;

class FakeClient implements MqttClientLike {
	connected = true;
	published: Array<{
		topic: string;
		payload: string;
		options: MqttPublishOptions;
	}> = [];
	subscriptions: string[] = [];
	private listeners: Record<string, Array<(...args: never[]) => void>> = {};
	publish(topic: string, payload: string, options: MqttPublishOptions) {
		this.published.push({ topic, payload, options });
	}
	subscribe(topic: string | string[]) {
		this.subscriptions.push(...(Array.isArray(topic) ? topic : [topic]));
	}
	on(event: string, listener: (...args: never[]) => void) {
		(this.listeners[event] ??= []).push(listener);
	}
	end(_force?: boolean, _options?: object, done?: () => void) {
		this.connected = false;
		done?.();
	}
	/** Deliver a message as the broker would, and wait for the bridge to answer. */
	async send(topic: string, payload: unknown, packet: MqttMessagePacket = {}) {
		const text =
			typeof payload === "string" ? payload : JSON.stringify(payload);
		for (const l of (this.listeners.message ?? []) as MessageListener[])
			l(topic, Buffer.from(text), packet);
		await vi.advanceTimersByTimeAsync(0);
	}
	last(topic: string) {
		return [...this.published].reverse().find((p) => p.topic === topic);
	}
}

function setup(
	options: Partial<ConstructorParameters<typeof MqttBridge>[0]> = {},
) {
	const core = makeCore({ instanceId: "kitchen" });
	const client = new FakeClient();
	const bridge = new MqttBridge({
		instanceId: "kitchen",
		client,
		state: core.state,
		events: core.events,
		commands: core.commands,
		log: core.log,
		now: () => Date.now(),
		...options,
	});
	bridge.start();
	return { core, client, bridge };
}

const reply = (topic = "client/reply", id = "c1") => ({
	properties: { responseTopic: topic, correlationData: Buffer.from(id) },
});

describe("MQTT bridge", () => {
	it("announces itself retained and subscribes to its command topics", () => {
		const { client } = setup();
		expect(client.last("skyhold/kitchen/status")).toMatchObject({
			payload: "online",
			options: { retain: true },
		});
		expect(client.subscriptions).toEqual([
			"skyhold/kitchen/cmd/+",
			"skyhold/kitchen/notify",
			"skyhold/kitchen/from/+/cmd/+",
			"skyhold/kitchen/from/+/notify",
			"skyhold/kitchen/ha/+/+",
			"homeassistant/status",
		]);
		expect(MqttBridge.will("kitchen")).toEqual({
			topic: "skyhold/kitchen/status",
			payload: "offline",
			retain: true,
			qos: 1,
		});
	});

	it("runs exposed commands and answers on the response topic with the correlation data", async () => {
		const { client, core } = setup();
		await client.send(
			"skyhold/kitchen/cmd/widget.open",
			{ type: "recipes" },
			reply(),
		);
		const answer = client.last("client/reply")!;
		expect(JSON.parse(answer.payload)).toMatchObject({
			status: "ok",
			value: { bandId: "app-adult" },
		});
		expect(answer.options.properties?.correlationData?.toString()).toBe("c1");
		expect(core.state.get("layout.current.templateId")).toBe("ambient");
	});

	it("rejects UI-only commands, bad JSON, oversized payloads and floods", async () => {
		const { client } = setup({
			maxPayloadBytes: 100,
			rateLimit: { requests: 4, windowMs: 10_000 },
		});
		await client.send(
			"skyhold/kitchen/cmd/layout.edit",
			{ active: true },
			reply(),
		);
		expect(JSON.parse(client.last("client/reply")!.payload)).toMatchObject({
			reason: "not-exposed",
		});
		await client.send("skyhold/kitchen/cmd/timer.start", "{nope", reply());
		expect(JSON.parse(client.last("client/reply")!.payload)).toMatchObject({
			reason: "invalid-args",
		});
		await client.send(
			"skyhold/kitchen/cmd/timer.start",
			{ durationMs: 1000, label: "x".repeat(200) },
			reply(),
		);
		expect(JSON.parse(client.last("client/reply")!.payload)).toMatchObject({
			message: "Payload too large",
		});
		await client.send("skyhold/kitchen/cmd/display.wake", {}, reply());
		await client.send("skyhold/kitchen/cmd/display.wake", {}, reply());
		expect(JSON.parse(client.last("client/reply")!.payload)).toMatchObject({
			reason: "rate-limited",
		});
	});

	it("adapts /notify to notify.raise, refusing alarms from unidentified clients", async () => {
		const { client, core } = setup();
		await client.send(
			"skyhold/kitchen/notify",
			{ urgency: "notice", title: "Post" },
			reply(),
		);
		expect(JSON.parse(client.last("client/reply")!.payload)).toMatchObject({
			status: "ok",
		});
		core.notifications.setPolicy({ mqttAlarmAllowlist: ["mqtt:ha"] });
		await client.send(
			"skyhold/kitchen/notify",
			{ urgency: "interrupt", title: "Doorbell" },
			reply(),
		);
		expect(JSON.parse(client.last("client/reply")!.payload)).toMatchObject({
			code: "not-allowlisted",
		});
	});

	it("identifies clients on from/<client>/ topics for the alarm allowlist (ADR-018)", async () => {
		const { client, core } = setup();
		core.notifications.setPolicy({
			mqttAlarmAllowlist: ["mqtt:homeassistant"],
		});
		const doorbell = { urgency: "interrupt", title: "Doorbell" };
		await client.send("skyhold/kitchen/from/other/notify", doorbell, reply());
		expect(JSON.parse(client.last("client/reply")!.payload)).toMatchObject({
			code: "not-allowlisted",
		});
		await client.send(
			"skyhold/kitchen/from/homeassistant/notify",
			doorbell,
			reply(),
		);
		expect(JSON.parse(client.last("client/reply")!.payload)).toMatchObject({
			status: "ok",
		});
		expect(core.state.get("notifications.presented")).toMatchObject({
			interrupt: { source: "mqtt:homeassistant" },
		});
	});

	it("allows unidentified alarms only when configured", async () => {
		const { client, core } = setup();
		await client.send(
			"skyhold/kitchen/notify",
			{ urgency: "alarm", title: "Leak" },
			reply(),
		);
		expect(JSON.parse(client.last("client/reply")!.payload)).toMatchObject({
			code: "not-allowlisted",
		});
		core.notifications.setPolicy({ allowUnidentifiedAlarms: true });
		await client.send(
			"skyhold/kitchen/notify",
			{ urgency: "alarm", title: "Leak" },
			reply(),
		);
		expect(JSON.parse(client.last("client/reply")!.payload)).toMatchObject({
			status: "ok",
		});
	});

	it("rate-limits each identified client separately", async () => {
		const { client } = setup({ rateLimit: { requests: 1, windowMs: 10_000 } });
		await client.send(
			"skyhold/kitchen/from/a/cmd/display.wake",
			{},
			reply("client/a"),
		);
		await client.send(
			"skyhold/kitchen/from/a/cmd/display.wake",
			{},
			reply("client/a"),
		);
		await client.send(
			"skyhold/kitchen/from/b/cmd/display.wake",
			{},
			reply("client/b"),
		);
		expect(JSON.parse(client.last("client/a")!.payload)).toMatchObject({
			reason: "rate-limited",
		});
		expect(JSON.parse(client.last("client/b")!.payload)).toMatchObject({
			status: "ok",
		});
	});

	it("publishes timers retained and clears them with an empty payload", async () => {
		const { client, core } = setup();
		const r = (await core.invoke(
			"timer.start",
			{ durationMs: 60_000, label: "Pasta" },
			ui,
		)) as { value: { timerId: string } };
		const topic = `skyhold/kitchen/timers/${r.value.timerId}`;
		expect(JSON.parse(client.last(topic)!.payload)).toMatchObject({
			label: "Pasta",
			state: "running",
		});
		expect(client.last(topic)!.options.retain).toBe(true);
		await core.invoke("timer.cancel", { timerId: r.value.timerId }, ui);
		expect(client.last(topic)).toMatchObject({
			payload: "",
			options: { retain: true },
		});
	});

	it("mirrors allowlisted state and publishes selected events", async () => {
		const { client, core } = setup();
		await core.invoke("display.sleep", {}, ui);
		expect(
			JSON.parse(client.last("skyhold/kitchen/state/display")!.payload),
		).toMatchObject({ power: "off" });
		expect(client.last("skyhold/kitchen/event/display.slept")).toBeDefined();
		await core.invoke(
			"widget.open",
			{ type: "draw", target: { zone: "shared" } },
			ui,
		);
		expect(
			client.last("skyhold/kitchen/event/widget.opened")!.options.retain,
		).toBeFalsy();
		expect(
			client.published.some((p) => p.topic.includes("state/widgets")),
		).toBe(false);
	});

	it("sends a pending request's final result once it is confirmed on the device", async () => {
		const { client, core } = setup();
		core.commands.register({
			commandId: "test.unlock",
			exposure: ["ui", "mqtt"],
			args: {},
			requiresLocalConfirmation: true,
			handler: () => "unlocked",
		});
		await client.send("skyhold/kitchen/cmd/test.unlock", {}, reply());
		const pending = JSON.parse(client.last("client/reply")!.payload);
		expect(pending.status).toBe("pending");
		await core.invoke(
			"confirmation.approve",
			{ requestId: pending.requestId },
			ui,
		);
		expect(JSON.parse(client.last("client/reply")!.payload)).toEqual({
			status: "ok",
			value: "unlocked",
			requestId: pending.requestId,
		});
	});

	it("refuses response topics that point into its own or Home Assistant's trees", async () => {
		const root = "skyhold/kitchen";
		expect(isSafeResponseTopic("client/reply", root)).toBe(true);
		expect(isSafeResponseTopic("skyhold/kitchen/reply/abc", root)).toBe(true);
		for (const bad of [
			"skyhold/kitchen/status",
			"skyhold/other/timers/x",
			"homeassistant/switch/x/config",
			"a/+/b",
			"a/#",
			"$SYS/x",
		])
			expect(isSafeResponseTopic(bad, root), bad).toBe(false);
		const { client } = setup();
		await client.send(
			"skyhold/kitchen/cmd/display.wake",
			{},
			reply("skyhold/kitchen/status"),
		);
		expect(client.last("skyhold/kitchen/status")!.payload).toBe("online");
	});

	it("uses the configured base topic and discovery prefix", async () => {
		const { client } = setup({
			baseTopic: "home/hubs",
			homeAssistant: { prefix: "ha" },
		});
		expect(
			client.published.every((p) =>
				/^(home\/hubs\/kitchen|ha)\//.test(p.topic),
			),
		).toBe(true);
		expect(client.subscriptions).toContain("home/hubs/kitchen/cmd/+");
		expect(client.subscriptions).toContain("ha/status");
		const device = JSON.parse(
			client.last("ha/device/skyhold_kitchen/config")!.payload,
		);
		expect(device.avty_t).toBe("home/hubs/kitchen/status");
		expect(MqttBridge.will("kitchen", "home/hubs").topic).toBe(
			"home/hubs/kitchen/status",
		);
		for (const bad of [
			"home/hubs/other/status",
			"ha/x/config",
			"skyhold/a",
			"homeassistant/a",
		]) {
			const before = client.published.length;
			await client.send("home/hubs/kitchen/cmd/nope.nope", {}, reply(bad));
			expect(client.published.length, bad).toBe(before);
		}
	});

	it("clears what it leaves behind when its topics change", () => {
		const { client, bridge } = setup();
		client.published = [];
		bridge.stop({ baseTopic: "hubs", discoveryPrefix: "ha" });
		const cleared = client.published.map((p) => p.topic);
		expect(cleared).toEqual(
			expect.arrayContaining([
				"homeassistant/device/skyhold_kitchen/config",
				"skyhold/kitchen/ha/state",
				"skyhold/kitchen/state/display",
				"skyhold/kitchen/status",
			]),
		);
		expect(
			client.published.every((p) => p.payload === "" && p.options.retain),
		).toBe(true);
		expect(client.connected).toBe(false);
	});

	it("clears only discovery when that is turned off, and nothing when nothing moves", () => {
		const off = setup();
		off.client.published = [];
		off.bridge.stop({ discoveryPrefix: null });
		expect(off.client.published.map((p) => [p.topic, p.payload])).toEqual([
			["homeassistant/device/skyhold_kitchen/config", ""],
			["skyhold/kitchen/ha/state", ""],
			["skyhold/kitchen/status", "offline"],
		]);
		const same = setup();
		same.client.published = [];
		same.bridge.stop({});
		expect(same.client.published.map((p) => p.payload)).toEqual(["offline"]);
	});

	it("refuses unusable base topics and overlapping prefixes", () => {
		for (const bad of ["", "a/+", "#", "/a", "a/", "$SYS", "a b"])
			expect(() => topicRoot("kitchen", bad), bad).toThrow();
		expect(topicProblem()).toBeUndefined();
		expect(topicProblem("home", "homeassistant")).toBeUndefined();
		expect(topicProblem("homeassistant")).toBeDefined();
		expect(topicProblem("homeassistant/hubs")).toBeDefined();
		expect(topicProblem("home", "home/ha")).toBeDefined();
	});

	it("goes offline cleanly", () => {
		const { client, bridge } = setup();
		bridge.stop();
		expect(client.published.at(-1)).toMatchObject({
			topic: "skyhold/kitchen/status",
			payload: "offline",
		});
		expect(client.connected).toBe(false);
	});
});

describe("Home Assistant discovery", () => {
	it("publishes one retained device with its entities, and republishes on the birth message", async () => {
		const { client } = setup({ version: "0.1.0" });
		const topic = "homeassistant/device/skyhold_kitchen/config";
		const config = JSON.parse(client.last(topic)!.payload);
		expect(client.last(topic)!.options.retain).toBe(true);
		expect(config).toMatchObject({
			dev: { ids: ["skyhold_kitchen"] },
			o: { name: "Skyhold" },
			avty_t: "skyhold/kitchen/status",
		});
		expect(Object.keys(config.cmps).sort()).toEqual([
			"dismiss",
			"display",
			"notify",
			"playing",
			"timers",
			"volume",
			"wake",
			"widget",
		]);
		for (const c of Object.values(config.cmps) as Array<{ uniq_id: string }>)
			expect(c.uniq_id).toMatch(/^skyhold_kitchen_/);
		const before = client.published.filter((p) => p.topic === topic).length;
		await client.send("homeassistant/status", "online");
		expect(client.published.filter((p) => p.topic === topic).length).toBe(
			before + 1,
		);
	});

	it("keeps the summary current and maps switches and buttons to exposed commands", async () => {
		const { client, core } = setup();
		await core.invoke("timer.start", { durationMs: 60_000 }, ui);
		expect(
			JSON.parse(client.last("skyhold/kitchen/ha/state")!.payload),
		).toEqual({
			timers: 1,
			widget: "none",
			display: "ON",
			playing: "idle",
			volume: 100,
		});
		await client.send("skyhold/kitchen/ha/display/set", "OFF");
		expect(core.state.get("display")).toMatchObject({ power: "off" });
		expect(
			JSON.parse(client.last("skyhold/kitchen/ha/state")!.payload).display,
		).toBe("OFF");
		await client.send("skyhold/kitchen/ha/wake/press", "PRESS");
		expect(core.state.get("display")).toMatchObject({ power: "on" });

		await core.invoke("notify.raise", { urgency: "notice", title: "Post" }, ui);
		await client.send("skyhold/kitchen/ha/dismiss/press", "PRESS");
		expect(core.state.get("notifications.active")).toEqual([]);
	});

	it("can be turned off", () => {
		const { client } = setup({ homeAssistant: { enabled: false } });
		expect(
			client.published.some((p) => p.topic.startsWith("homeassistant/")),
		).toBe(false);
		expect(client.subscriptions).not.toContain("homeassistant/status");
	});
});

describe("now playing and volume for Home Assistant", () => {
	const cast = (core: ReturnType<typeof setup>["core"], title: string) => {
		core.cast.receive("dlna", "cast.load", {
			ref: "m1",
			mediaClass: "audio",
			title,
			sender: "Phone",
		});
		core.cast.transport("play", undefined, "sender");
	};
	const states = (client: FakeClient) =>
		client.published
			.filter((p) => p.topic === "skyhold/kitchen/ha/state")
			.map((p) => JSON.parse(p.payload) as { playing: string; volume: number });

	it("publishes only when something shown changes, not with every position", async () => {
		const { client, core } = setup();
		cast(core, "Radio");
		const n = states(client).length;
		for (let i = 1; i <= 5; i++)
			core.cast.report({
				generation: core.cast.current()!.generation,
				state: "playing",
				positionSec: i,
			});
		expect(states(client)).toHaveLength(n);
		expect(states(client).at(-1)).toMatchObject({
			playing: "Radio",
			// The hub's Media volume, known whether or not anything plays (ADR-036).
			volume: 100,
		});
	});

	it("keeps titles off the broker when the admin says so", async () => {
		const { client, core } = setup();
		cast(core, "Radio");
		expect(states(client).at(-1)!.playing).toBe("Radio");
		core.settings.update({ mqttNowPlayingTitles: false });
		expect(states(client).at(-1)!.playing).toBe("playing");
		cast(core, "Another");
		expect(states(client).some((s) => s.playing === "Another")).toBe(false);
		// The panel cannot turn them back on.
		expect(
			(
				await core.invoke(
					"settings.update",
					{ mqttNowPlayingTitles: true },
					{ channel: "ui", source: "ui" },
				)
			).status,
		).not.toBe("ok");
		core.settings.update({ mqttNowPlayingTitles: true });
		expect(states(client).at(-1)!.playing).toBe("Another");
	});

	it("keeps a title within what Home Assistant accepts", () => {
		const { client, core } = setup();
		cast(core, "x".repeat(200));
		expect(states(client).at(-1)!.playing.length).toBeLessThanOrEqual(255);
	});

	it("takes whole volumes from 0 to 100 and nothing else", async () => {
		const { client, core } = setup();
		cast(core, "Radio");
		const set = (v: string) => client.send("skyhold/kitchen/ha/volume/set", v);
		await set("25");
		expect(core.audioOutput.mediaVolume()).toBe(25);
		// Home Assistant may send a number as a decimal.
		await set("40.0");
		expect(core.audioOutput.mediaVolume()).toBe(40);
		for (const bad of ["", "101", "-5", "12.5", "1e1", "loud"]) await set(bad);
		expect(core.audioOutput.mediaVolume()).toBe(40);
	});
});
