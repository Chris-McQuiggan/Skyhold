/**
 * The MQTT bridge against a real Mosquitto (ADR-005, ADR-018), with the ACL the documentation
 * gives. It starts its own broker on a free port and is skipped where Mosquitto is not installed;
 * CI sets SKYHOLD_REQUIRE_MOSQUITTO=1, so there a missing broker fails.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import mqtt, { type MqttClient } from "mqtt";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCore, type Core } from "../src";
import { connectMqttBridge } from "../src/mqtt/connect";
import type { MqttBridge } from "../src/mqtt/bridge";

const DIRS = ["", "/usr/sbin/", "/usr/local/sbin/", "/usr/bin/"];
function find(name: string): string | null {
	for (const dir of [process.env.SKYHOLD_MOSQUITTO_DIR, ...DIRS]) {
		if (dir === undefined) continue;
		const path = dir && !dir.endsWith("/") ? `${dir}/${name}` : `${dir}${name}`;
		try {
			execFileSync(path, ["-h"], { stdio: "ignore" });
			return path;
		} catch (error) {
			// It ran, and its help ends with a failure code.
			if (typeof (error as { status?: unknown }).status === "number")
				return path;
		}
	}
	return null;
}
const broker = find("mosquitto");
const passwd = find("mosquitto_passwd");
const required = process.env.SKYHOLD_REQUIRE_MOSQUITTO === "1";

const USERS = { hub: "hub-pw", homeassistant: "ha-pw", phone: "phone-pw" };
const until = async <T>(get: () => T | undefined | false, what: string) => {
	for (let i = 0; i < 200; i++) {
		const v = get();
		if (v) return v;
		await new Promise((r) => setTimeout(r, 25));
	}
	throw new Error(`Timed out: ${what}`);
};
const freePort = () =>
	new Promise<number>((resolve) => {
		const s = createServer().listen(0, "127.0.0.1", () => {
			const { port } = s.address() as AddressInfo;
			s.close(() => resolve(port));
		});
	});

it.runIf(required)("has Mosquitto, as CI must", () => {
	expect(broker && passwd).toBeTruthy();
});

describe.runIf(broker && passwd)("against a real broker", () => {
	let dir: string;
	let port: number;
	let server: ChildProcess;
	let core: Core;
	let bridge: MqttBridge;
	const open: MqttClient[] = [];

	const client = async (user: keyof typeof USERS) => {
		const c = mqtt.connect(`mqtt://127.0.0.1:${port}`, {
			protocolVersion: 5,
			username: user,
			password: USERS[user],
			reconnectPeriod: 0,
		});
		open.push(c);
		const seen = new Map<string, { text: string; retain: boolean }>();
		c.on("message", (topic, payload, packet) =>
			seen.set(topic, { text: payload.toString(), retain: packet.retain }),
		);
		await new Promise<void>((resolve, reject) => {
			c.once("connect", () => resolve());
			c.once("error", reject);
		});
		return {
			c,
			seen,
			get: (topic: string) =>
				until(() => seen.get(topic), `${user} sees ${topic}`),
		};
	};
	let replies = 0;
	const request = async (
		from: Awaited<ReturnType<typeof client>>,
		topic: string,
		args: object,
	) => {
		const reply = `replies/${++replies}`;
		await from.c.subscribeAsync(reply, { qos: 1 });
		await from.c.publishAsync(topic, JSON.stringify(args), {
			qos: 1,
			properties: { responseTopic: reply },
		});
		return JSON.parse((await from.get(reply)).text) as {
			status: string;
			reason?: string;
			code?: string;
		};
	};
	const connect = (password = USERS.hub, baseTopic?: string) =>
		connectMqttBridge(
			{ url: `mqtt://127.0.0.1:${port}`, username: "hub", password },
			{
				...(baseTopic ? { baseTopic } : {}),
				instanceId: "kitchen",
				state: core.state,
				events: core.events,
				commands: core.commands,
				log: core.log,
			},
		);

	beforeAll(async () => {
		dir = mkdtempSync(join(tmpdir(), "sky-mosquitto-"));
		port = await freePort();
		const at = (f: string) => join(dir, f);
		writeFileSync(at("passwd"), "", { mode: 0o600 });
		for (const [user, pw] of Object.entries(USERS))
			execFileSync(passwd!, ["-b", at("passwd"), user, pw], {
				stdio: "ignore",
			});
		writeFileSync(
			at("acl"),
			[
				"user hub",
				"topic readwrite #",
				"user homeassistant",
				"topic read #",
				"topic write skyhold/+/cmd/#",
				"topic write skyhold/+/ha/#",
				"topic write homeassistant/status",
				"user phone",
				"topic read #",
				"topic write skyhold/+/cmd/#",
				"topic write skyhold/+/notify",
				"pattern write skyhold/+/from/%u/#",
				"",
			].join("\n"),
			{ mode: 0o600 },
		);
		writeFileSync(
			at("mosquitto.conf"),
			[
				`listener ${port} 127.0.0.1`,
				"allow_anonymous false",
				`password_file ${at("passwd")}`,
				`acl_file ${at("acl")}`,
				"persistence false",
				// Started as root, it would otherwise change to a user that cannot read these files.
				`user ${userInfo().username}`,
				"",
			].join("\n"),
		);
		let log = "";
		server = spawn(broker!, ["-c", at("mosquitto.conf"), "-v"], {
			stdio: ["ignore", "pipe", "pipe"],
		});
		server.stderr!.on("data", (d: Buffer) => (log += d.toString()));
		server.stdout!.on("data", (d: Buffer) => (log += d.toString()));
		await until(() => /running/.test(log), `Mosquitto starts: ${log}`);
		core = createCore({
			instanceId: "kitchen",
			logSink: () => {},
			notificationPolicy: { mqttAlarmAllowlist: ["mqtt:homeassistant"] },
		});
		core.start();
		bridge = connect();
	}, 20_000);

	afterAll(async () => {
		bridge?.stop();
		core?.stop();
		for (const c of open) c.end(true);
		server?.kill();
		rmSync(dir, { recursive: true, force: true });
	});

	it("announces itself retained, and publishes a discovery config Home Assistant can read", async () => {
		// Connected after the hub, so what it sees was retained.
		await new Promise((r) => setTimeout(r, 300));
		const ha = await client("homeassistant");
		await ha.c.subscribeAsync("#", { qos: 1 });
		expect(await ha.get("skyhold/kitchen/status")).toEqual({
			text: "online",
			retain: true,
		});
		const config = JSON.parse(
			(await ha.get("homeassistant/device/skyhold_kitchen/config")).text,
		) as { cmps: Record<string, { p: string; stat_t?: string }> };
		expect(config.cmps.playing!.p).toBe("sensor");
		expect(config.cmps.volume!.p).toBe("number");
		expect(
			JSON.parse((await ha.get("skyhold/kitchen/ha/state")).text),
			// The Media volume is always known (ADR-036).
		).toMatchObject({ playing: "idle", volume: 100 });
	});

	it("runs exposed commands and answers on the response topic, and refuses the rest", async () => {
		const ha = await client("homeassistant");
		const cmd = (id: string, args: object) =>
			request(ha, `skyhold/kitchen/cmd/${id}`, args);
		expect(await cmd("timer.start", { durationMs: 60_000 })).toMatchObject({
			status: "ok",
		});
		for (const id of [
			"layout.edit",
			"web.type",
			"cast.answer",
			"media.queue-play",
			// Only a remote speaker's volume now (ADR-036), and that is UI-only.
			"media.volume",
		])
			expect(await cmd(id, {})).toMatchObject({
				status: "rejected",
				reason: "not-exposed",
			});
		// MQTT may set the Media volume only (ADR-036).
		expect(
			await cmd("audio.volume", { level: 20, category: "media" }),
		).toMatchObject({ status: "ok" });
		for (const category of ["master", "alarms", "notifications"])
			expect(await cmd("audio.volume", { level: 20, category })).toMatchObject({
				status: "failed",
				code: "not-allowed",
			});
	});

	it("publishes a timer retained, and removes it", async () => {
		const ha = await client("homeassistant");
		const [timer] = core.timers.list();
		const topic = `skyhold/kitchen/timers/${timer!.id}`;
		await ha.c.subscribeAsync("skyhold/+/timers/+", { qos: 1 });
		expect((await ha.get(topic)).retain).toBe(true);
		await request(ha, "skyhold/kitchen/cmd/timer.cancel", {
			timerId: timer!.id,
		});
		await until(() => ha.seen.get(topic)?.text === "", "the timer goes");
		const later = await client("homeassistant");
		await later.c.subscribeAsync("skyhold/+/timers/+", { qos: 1 });
		await new Promise((r) => setTimeout(r, 200));
		expect(later.seen.has(topic)).toBe(false);
	});

	it("lets only an allowlisted client interrupt, and the broker keeps clients to their own names", async () => {
		const door = { urgency: "interrupt", title: "Door", key: "door" };
		const ha = await client("homeassistant");
		const phone = await client("phone");
		const raise = (who: typeof ha, topic: string, args: object = door) =>
			request(who, `skyhold/kitchen/${topic}`, args);
		expect(await raise(phone, "cmd/notify.raise")).toMatchObject({
			status: "failed",
			code: "not-allowlisted",
		});
		expect(await raise(phone, "from/phone/cmd/notify.raise")).toMatchObject({
			code: "not-allowlisted",
		});
		// Pretending to be Home Assistant: the broker drops it, so it never arrives.
		await phone.c
			.publishAsync(
				"skyhold/kitchen/from/homeassistant/cmd/notify.raise",
				JSON.stringify(door),
				{ qos: 1 },
			)
			.catch(() => {});
		await new Promise((r) => setTimeout(r, 300));
		expect(core.notifications.presented().interrupt).toBeNull();
		expect(
			await raise(ha, "from/homeassistant/cmd/notify.raise"),
		).toMatchObject({ status: "ok" });
		expect(core.notifications.presented().interrupt?.title).toBe("Door");
		core.notifications.dismissKey("door");
	});

	it("shows what plays, and sets the Media volume from Home Assistant whether or not anything does", async () => {
		const ha = await client("homeassistant");
		await ha.c.subscribeAsync("skyhold/kitchen/ha/state", { qos: 1 });
		const state = () =>
			JSON.parse(ha.seen.get("skyhold/kitchen/ha/state")?.text ?? "{}") as {
				playing?: string;
				volume?: number | null;
			};
		core.cast.receive("dlna", "cast.load", {
			ref: "m1",
			mediaClass: "audio",
			title: "Radio",
			sender: "Phone",
			maxVolume: 60,
		});
		core.cast.transport("play", undefined, "sender");
		await until(() => state().playing === "Radio", "now playing");
		const set = (v: string) =>
			ha.c.publishAsync("skyhold/kitchen/ha/volume/set", v, { qos: 1 });
		await set("30");
		await until(() => state().volume === 30, "the volume changes");
		for (const bad of ["101", "-1", "loud", ""]) await set(bad);
		await set("100");
		// The cast's maximum holds back its sender, not Home Assistant (ADR-036).
		await until(() => state().volume === 100, "the volume is not capped");
		core.cast.transport("stop", undefined, "sender");
		await until(() => state().playing === "idle", "it ends");
		expect(state().volume).toBe(100);
		await set("45");
		await until(
			() => state().volume === 45,
			"the volume changes with nothing playing",
		);
	});

	it("goes offline cleanly, and by its last will when it vanishes", async () => {
		const ha = await client("homeassistant");
		await ha.c.subscribeAsync("skyhold/kitchen/status", { qos: 1 });
		const status = (text: string) =>
			until(
				() => ha.seen.get("skyhold/kitchen/status")?.text === text,
				`status ${text}`,
			);
		bridge.stop();
		await status("offline");
		bridge = connect();
		await status("online");
		// The connection is cut with no goodbye.
		const raw = (bridge as unknown as { o: { client: MqttClient } }).o.client;
		raw.options.reconnectPeriod = 0;
		raw.stream.destroy();
		await status("offline");
		raw.end(true);
		bridge = connect();
		await status("online");
	});

	it("moves to another base topic without leaving anything behind", async () => {
		// As the hub does: the next connection, with the same client id, follows at once. The old
		// one must have said goodbye first, or the broker publishes its last will as it hands over.
		await bridge.stop({ baseTopic: "hubs" });
		bridge = connect(USERS.hub, "hubs");
		const ha = await client("homeassistant");
		await ha.c.subscribeAsync(["skyhold/#", "hubs/#"], { qos: 1 });
		await until(
			() => ha.seen.get("hubs/kitchen/status")?.text === "online",
			"online on the new topic",
		);
		await new Promise((r) => setTimeout(r, 300));
		expect([...ha.seen.keys()].filter((t) => t.startsWith("skyhold/"))).toEqual(
			[],
		);
		await bridge.stop({});
		bridge = connect();
	});

	it("does not connect with the wrong password, and keeps the hub running", async () => {
		const wrong = connect("nope");
		await new Promise((r) => setTimeout(r, 500));
		expect(
			(wrong as unknown as { o: { client: MqttClient } }).o.client.connected,
		).toBe(false);
		expect(core.state.get("health.overall")).toBeDefined();
		(wrong as unknown as { o: { client: MqttClient } }).o.client.end(true);
	});
});
