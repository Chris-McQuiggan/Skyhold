import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createCore,
	type Core,
	type SatelliteReport,
	type SatelliteSettings,
} from "@skyhold/core";
import type { SatelliteStatus } from "@skyhold/system/protocol";
import { hubSatellite } from "../src/satellite";
import {
	satelliteInterface,
	type InterfaceEvents,
	type SatelliteInterface,
} from "../src/satellite/interface";
import { latestRelease } from "../src/satellite/releases";
import {
	microphoneConfig,
	microphonesIn,
	satelliteSound,
	usualMicrophone,
	voiceConfig,
	type SatelliteSound,
} from "../src/satellite/sound";
import { speechDetector, SPEECH_RATE } from "../src/satellite/speech";
import { frame, frameReader } from "../src/satellite/websocket";
import { HelperCallError } from "../src/system/helper-client";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "sky-sat-"));
});
afterEach(() => {
	vi.useRealTimers();
	rmSync(dir, { recursive: true, force: true });
});

/** A frame as a server sends it. */
const served = (text: string, opcode = 1, last = true) => {
	const body = Buffer.from(text);
	const head =
		body.length > 125
			? [126, body.length >> 8, body.length & 0xff]
			: [body.length];
	return Buffer.concat([
		Buffer.from([(last ? 0x80 : 0) | opcode, ...head]),
		body,
	]);
};
/** What a client's frame says. */
function unmasked(f: Buffer): { opcode: number; text: string } {
	const long = (f[1]! & 0x7f) === 126;
	const at = long ? 4 : 2;
	const mask = f.subarray(at, at + 4);
	const body = Buffer.from(f.subarray(at + 4));
	for (let i = 0; i < body.length; i++) body[i]! ^= mask[i % 4]!;
	return { opcode: f[0]! & 0x0f, text: body.toString() };
}

describe("the WebSocket frames", () => {
	it("are masked, and read back in any pieces", () => {
		for (const text of ["hi", "x".repeat(300)])
			expect(unmasked(frame(1, Buffer.from(text)))).toEqual({
				opcode: 1,
				text,
			});
		const read = frameReader();
		const whole = Buffer.concat([served("one"), served("y".repeat(500))]);
		const got = [...whole].flatMap((b) => read(Buffer.from([b])));
		expect(got.map((f) => f.payload.toString())).toEqual([
			"one",
			"y".repeat(500),
		]);
	});

	it("are refused when too long, or not a server's", () => {
		const long = Buffer.alloc(10);
		long[0] = 0x81;
		long[1] = 127;
		long.writeBigUInt64BE(1n << 40n, 2);
		expect(() => frameReader()(long)).toThrow("too long");
		expect(() => frameReader()(frame(1, Buffer.from("x")))).toThrow();
	});
});

/** The satellite's interface as the hub finds it: a WebSocket on a Unix socket. */
function fakeSatellite(path: string) {
	const sockets: Socket[] = [];
	const got: string[] = [];
	const server: Server = createServer((_, r) => r.writeHead(404).end());
	server.on("upgrade", (req, socket: Socket) => {
		const accept = createHash("sha1")
			.update(
				`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`,
			)
			.digest("base64");
		socket.write(
			`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
		);
		socket.on("data", (d: Buffer) => {
			// Several short frames may arrive together.
			for (let at = 0; at < d.length;) {
				const end = at + 6 + (d[at + 1]! & 0x7f);
				const { opcode, text } = unmasked(d.subarray(at, end));
				got.push(
					opcode === 1 ? JSON.parse(text).command : `(${opcode}) ${text}`,
				);
				at = end;
			}
		});
		socket.on("error", () => {});
		sockets.push(socket);
		tell("snapshot", { muted: false, ha_connected: true });
	});
	const tell = (event: string, data?: object) =>
		sockets.at(-1)!.write(served(JSON.stringify({ event, data })));
	return {
		listen: () => new Promise<void>((r) => server.listen(path, r)),
		tell,
		raw: (b: Buffer) => sockets.at(-1)!.write(b),
		got,
		sockets,
		close: () => {
			for (const s of sockets) s.destroy();
			server.close();
		},
	};
}

describe("what the satellite's interface says", () => {
	let satellite: ReturnType<typeof fakeSatellite>;
	let face: SatelliteInterface;
	let last: SatelliteReport;
	let on: InterfaceEvents;
	beforeEach(async () => {
		last = { ready: false, muted: false, state: "idle", ringing: false };
		const path = join(dir, "s");
		satellite = fakeSatellite(path);
		await satellite.listen();
		on = {
			report: vi.fn((r) => void (last = r)),
			stopped: vi.fn(),
			connected: vi.fn(),
			lost: vi.fn(),
		};
		face = satelliteInterface(path, on);
		await vi.waitFor(() => expect(last?.ready).toBe(true));
	});
	afterEach(() => {
		face.close();
		satellite.close();
	});
	const after = async (...events: Array<[string, object?]>) => {
		for (const [event, data] of events) satellite.tell(event, data);
		// A ping is answered only after everything before it was read.
		const id = String(Math.random());
		satellite.raw(served(id, 9));
		await vi.waitFor(() => expect(satellite.got).toContain(`(10) ${id}`));
		return last;
	};
	const IDLE = { ready: true, muted: false, state: "idle", ringing: false };

	it("follows a request from the wake word to the reply", async () => {
		expect(last).toEqual(IDLE);
		expect(
			await after(["wake_word_detected", { wake_word_id: "x" }], ["listening"]),
		).toEqual({ ...IDLE, state: "listening" });
		expect(
			await after(["thinking"], ["stt_text", { text: " lights on " }]),
		).toEqual({ ...IDLE, state: "thinking", heard: "lights on" });
		const both = { heard: "lights on", said: "Which room?" };
		expect(
			await after(["tts_text", { text: "Which room?" }], ["tts_speaking"]),
		).toEqual({ ...IDLE, state: "speaking", ...both });
		// It listens again by itself, and what was asked stays to be read.
		expect(await after(["tts_finished"], ["listening"])).toEqual({
			...IDLE,
			state: "listening",
			again: true,
			said: "Which room?",
		});
		face.speech(false);
		expect(last.speech).toBe(false);
		expect(await after(["idle"])).toEqual({ ...IDLE, said: "Which room?" });
		face.speech(true);
		expect(last.speech).toBeUndefined();
		// The next one starts with nothing of this.
		expect(await after(["wake_word_detected"])).toEqual({
			...IDLE,
			state: "listening",
		});
	});

	it("answers a touch at once, before the satellite does", async () => {
		face.listen();
		expect(last.state).toBe("listening");
		expect(last.again).toBeUndefined();
		await after(["listening"]);
		expect(last.again).toBeUndefined();
		face.send("stop_pipeline");
		face.mute(true);
		await after(["muted", { muted: true }]);
		expect(last).toEqual({ ...IDLE, muted: true });
		face.listen();
		expect(last.state).toBe("idle");
		await after();
		expect(satellite.got.filter((c) => !c.startsWith("("))).toEqual([
			"start_listening",
			"stop_pipeline",
			"mute_mic",
			"start_listening",
		]);
	});

	it("knows when someone stops it ringing", async () => {
		expect((await after(["timer_ringing", {}])).ringing).toBe(true);
		expect((await after(["idle"])).ringing).toBe(false);
		expect(on.stopped).toHaveBeenCalledTimes(1);
	});

	it("does not take these for a stop: a reply that ends, nobody coming, or the wake word", async () => {
		await after(["tts_speaking"], ["timer_ringing", {}], ["tts_finished"]);
		expect((await after(["idle"])).ringing).toBe(true);
		await after(["timer_auto_stopped", { seconds: 900 }], ["idle"]);
		expect(last.ringing).toBe(false);
		await after(["timer_ringing", {}], ["wake_word_detected"], ["idle"]);
		expect(last.ringing).toBe(false);
		expect(on.stopped).not.toHaveBeenCalled();
	});

	it("says when Home Assistant is gone and is back", async () => {
		await after(["tts_speaking"], ["disconnected"]);
		expect(last).toEqual({ ...IDLE, ready: false });
		await after(["lva_status", { status: "connected" }]);
		expect(last.ready).toBe(true);
	});

	it("connects again when it was lost, and bears nonsense", async () => {
		satellite.raw(served("not json"));
		await after(["never_heard_of", { a: 1 }]);
		expect(last).toEqual(IDLE);
		satellite.sockets[0]!.destroy();
		await vi.waitFor(() => expect(on.lost).toHaveBeenCalled());
		expect(last.ready).toBe(false);
		await vi.waitFor(() => expect(last.ready).toBe(true), 3_000);
		expect(on.connected).toHaveBeenCalledTimes(2);
	});
});

describe("whether someone begins to speak", () => {
	/** Seconds of noise at a level, as 16-bit samples. */
	const noise = (seconds: number, level: number) => {
		const n = Math.round(seconds * SPEECH_RATE);
		const b = Buffer.alloc(n * 2);
		for (let i = 0; i < n; i++)
			b.writeInt16LE(
				Math.round((((i * 7919) % 200) / 100 - 1) * level * 32767),
				i * 2,
			);
		return b;
	};

	it("is told from the room, however loud that is", () => {
		for (const room of [0.0001, 0.01, 0.1]) {
			const began = speechDetector();
			expect(began(noise(4, room))).toBe(false);
			expect(began(noise(0.3, Math.max(0.01, room * 4)))).toBe(true);
			// It stays so.
			expect(began(noise(1, room))).toBe(true);
		}
	});

	it("takes more than a click", () => {
		const began = speechDetector();
		began(noise(1, 0.002));
		expect(began(noise(0.05, 0.5))).toBe(false);
		expect(began(noise(1, 0.002))).toBe(false);
	});

	it("reads samples in uneven pieces", () => {
		const began = speechDetector();
		const all = Buffer.concat([noise(1, 0.001), noise(0.5, 0.1)]);
		let is = false;
		for (let i = 0; i < all.length; i += 333)
			is = began(all.subarray(i, i + 333));
		expect(is).toBe(true);
	});
});

const node = (id: number, name: string, cls: string, description?: string) => ({
	id,
	type: "PipeWire:Interface:Node",
	info: {
		props: {
			"node.name": name,
			"media.class": cls,
			...(description ? { "node.description": description } : {}),
		},
	},
});
const DUMP = JSON.stringify([
	node(40, "alsa_input.usb-desk", "Audio/Source", "Desk microphone"),
	node(41, "alsa_output.hdmi", "Audio/Sink", "Display"),
	node(42, "skyhold.assistant.heard", "Audio/Source"),
	node(43, "skyhold.assistant.voice", "Stream/Output/Audio"),
	node(44, 'odd" name', "Audio/Source"),
]);

describe("the satellite's sound", () => {
	const settings: SatelliteSettings = {
		microphone: null,
		echoCancel: true,
		muted: false,
	};
	/** A process that a test ends. */
	const child = () =>
		Object.assign(new EventEmitter(), {
			stdout: Object.assign(new EventEmitter(), { resume() {} }),
			stderr: Object.assign(new EventEmitter(), {
				resume() {},
				setEncoding() {},
			}),
			kill: vi.fn(),
		});
	function setup() {
		const started: Array<{
			command: string;
			args: string[];
			child: ReturnType<typeof child>;
		}> = [];
		const ran: string[] = [];
		let there = true;
		const sound = satelliteSound({
			server: "/run/s",
			dir: join(dir, "sound"),
			log: vi.fn(),
			run: async (command, args) => {
				ran.push([command, ...args].join(" "));
				return there ? DUMP : "[]";
			},
			start: (command, args) => {
				const c = child();
				started.push({ command, args, child: c });
				return c as never;
			},
			pause: async () => {},
		});
		const files = () => started.map((s) => s.args.at(-1)!.split("/").at(-1));
		const plug = (is: boolean) => void (there = is);
		return { sound, started, ran, files, plug };
	}

	it("uses the chosen microphone, with or without echo cancellation", () => {
		expect(voiceConfig("/run/s")).toContain('"unix:/run/s"');
		const desk = 'target.object = "alsa_input.usb-desk" node.dont-fallback';
		const without = microphoneConfig("/run/s", "alsa_input.usb-desk", true);
		expect(without).toContain("module-echo-cancel");
		expect(without).toContain(desk);
		const own = microphoneConfig("/run/s", "alsa_input.usb-desk", false);
		expect(own).not.toContain("module-echo-cancel");
		expect(own).toContain(desk);
	});

	it("lists the microphones, without those the hub makes", () => {
		expect(microphonesIn(DUMP)).toEqual([
			{ id: "alsa_input.usb-desk", name: "Desk microphone" },
		]);
	});

	it("takes the usual microphone, and never the speaker in its place", () => {
		const node = (name: string) => ({
			type: "PipeWire:Interface:Node",
			info: { props: { "node.name": name, "media.class": "Audio/Source" } },
		});
		const usual = (name: string) => ({
			metadata: [{ key: "default.audio.source", value: { name } }],
		});
		const of = (...all: unknown[]) => usualMicrophone(JSON.stringify(all));
		expect(of(node("a"), node("b"), usual("b"))).toBe("b");
		expect(of(node("a"), node("b"), usual("speaker"))).toBe("a");
		expect(of(usual("speaker"))).toBeNull();
	});

	it("follows a microphone that is taken away and plugged in again", async () => {
		vi.useFakeTimers();
		const { sound, files, started, plug } = setup();
		plug(false);
		sound.apply({ ...settings, microphone: "alsa_input.usb-desk" });
		await vi.advanceTimersByTimeAsync(10_000);
		expect(files()).toEqual(["voice.conf"]);
		const on = { began: vi.fn(), ended: vi.fn() };
		sound.listenForSpeech(on);
		await vi.advanceTimersByTimeAsync(1);
		expect(on.ended).toHaveBeenCalledTimes(1);
		plug(true);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(files()).toEqual(["voice.conf", "microphone.conf"]);
		await vi.advanceTimersByTimeAsync(20_000);
		expect(files()).toHaveLength(2);
		plug(false);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(started[1]!.child.kill).toHaveBeenCalled();
		sound.close();
	});

	it("gives the satellite nothing to hear while the microphone is off", async () => {
		const { sound, started, files } = setup();
		sound.apply(settings);
		await vi.waitFor(() => expect(files()).toHaveLength(2));
		expect(files()).toEqual(["voice.conf", "microphone.conf"]);
		sound.apply({ ...settings, muted: true });
		expect(started[1]!.child.kill).toHaveBeenCalled();
		expect(started[0]!.child.kill).not.toHaveBeenCalled();
		sound.apply(settings);
		await vi.waitFor(() => expect(files()).toHaveLength(3));
		expect(files()).toEqual([
			"voice.conf",
			"microphone.conf",
			"microphone.conf",
		]);
		expect(
			readFileSync(join(dir, "sound", "microphone.conf"), "utf8"),
		).toContain("hub_hears");
		sound.close();
		expect(started[2]!.child.kill).toHaveBeenCalled();
	});

	it("sets the volume as it is heard, once its stream is there", async () => {
		const { sound, ran } = setup();
		sound.apply(settings);
		sound.volume(0.125);
		await vi.waitFor(() => expect(ran).toContain("wpctl set-volume 43 0.500"));
		sound.close();
	});

	it("joins again after it was lost", async () => {
		vi.useFakeTimers();
		const { sound, started, files } = setup();
		sound.apply({ ...settings, muted: true });
		started[0]!.child.stderr.emit("data", "[I] all is well\n");
		started[0]!.child.stderr.emit(
			"data",
			"[E] mod.pulse-tunnel | connection failed: Connection terminated\n",
		);
		expect(started[0]!.child.kill).toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(2_000);
		expect(files()).toHaveLength(2);
		started[1]!.child.emit("exit", 1);
		await vi.advanceTimersByTimeAsync(2_000);
		expect(files()).toHaveLength(3);
		sound.rejoin();
		expect(files()).toHaveLength(4);
		sound.close();
		await vi.advanceTimersByTimeAsync(20_000);
		expect(files()).toHaveLength(4);
	});

	it("listens for speech until it is told not to, or cannot", async () => {
		const { sound, started, files } = setup();
		sound.apply(settings);
		await vi.waitFor(() => expect(files()).toHaveLength(2));
		const on = { began: vi.fn(), ended: vi.fn() };
		const loud = Buffer.alloc(SPEECH_RATE);
		for (let i = 0; i < loud.length; i += 2)
			loud.writeInt16LE(i % 4 ? 9000 : -9000, i);
		sound.listenForSpeech(on);
		const { command, args, child: rec } = started.at(-1)!;
		expect([command, ...args.slice(0, 2)]).toEqual([
			"pw-record",
			"--target",
			"skyhold.assistant.heard",
		]);
		rec.stdout.emit("data", Buffer.alloc(SPEECH_RATE * 2));
		expect(on.began).not.toHaveBeenCalled();
		rec.stdout.emit("data", loud);
		expect(on.began).toHaveBeenCalledTimes(1);
		rec.emit("exit", 0);
		expect(on.ended).not.toHaveBeenCalled();
		sound.listenForSpeech(on);
		started.at(-1)!.child.emit("exit", 1);
		expect(on.ended).toHaveBeenCalledTimes(1);
		sound.listenForSpeech(on)();
		started.at(-1)!.child.emit("exit", 0);
		expect(on.ended).toHaveBeenCalledTimes(1);
		sound.close();
	});
});

describe("the newest release", () => {
	const answer = (body: object, status = 200) =>
		(async () =>
			new Response(JSON.stringify(body), { status })) as typeof fetch;

	it("is read from its makers' project", async () => {
		expect(await latestRelease(answer({ tag_name: "v2.3.0" }))).toBe("2.3.0");
		expect(await latestRelease(answer({ tag_name: "nightly" }))).toBeNull();
		await expect(latestRelease(answer({}, 403))).rejects.toThrow("403");
	});
});

describe("the hub with its satellite", () => {
	let core: Core;
	let status: SatelliteStatus;
	let installs: () => Promise<void>;
	const none: SatelliteStatus = {
		release: null,
		previous: null,
		name: null,
		running: false,
		busy: false,
		last: null,
	};
	const called: string[] = [];
	const face = {
		send: vi.fn(),
		listen: vi.fn(),
		mute: vi.fn(),
		speech: vi.fn(),
		close: vi.fn(),
	};
	const sound = {
		apply: vi.fn(),
		volume: vi.fn(),
		rejoin: vi.fn(),
		listenForSpeech: vi.fn((_: { began(): void; ended(): void }) => vi.fn()),
		microphones: vi.fn(async () => [{ id: "desk", name: "Desk" }]),
		close: vi.fn(),
	} satisfies SatelliteSound;
	let events: InterfaceEvents;
	const make = () =>
		hubSatellite({
			core,
			dir,
			helper: {
				path: "",
				call: async (op: string, args?: Record<string, unknown>) => {
					called.push(op);
					if (op === "satellite.install") {
						await installs();
						status = {
							...none,
							release: args!.release as string,
							name: (args!.name as string) ?? status.name,
							running: true,
						};
					}
					if (op === "satellite.rename")
						status = { ...status, name: args!.name as string };
					if (op === "satellite.remove") status = none;
					if (op === "satellite.key") return { key: "secret" } as never;
					return status as never;
				},
			},
			connect: (_path, on) => {
				events = on;
				return face;
			},
			sound: () => sound,
			fetch: (async () =>
				new Response('{"tag_name":"v2.3.0"}')) as typeof fetch,
			now: () => 7,
		});
	const idle: SatelliteReport = {
		ready: true,
		muted: false,
		state: "idle",
		ringing: false,
	};
	beforeEach(() => {
		vi.clearAllMocks();
		called.length = 0;
		status = none;
		installs = async () => {};
		core = createCore({ instanceId: "test", logSink: () => {} });
	});
	afterEach(() => core.stop());

	it("does nothing without one", async () => {
		const s = make();
		await s.start();
		expect(core.state.get("presence.satellite")).toBeNull();
		expect(sound.apply).not.toHaveBeenCalled();
		expect(await s.read()).toMatchObject({
			release: null,
			tested: "2.2.1",
			latest: null,
			microphones: [],
		});
		s.stop();
	});

	it("installs one in the background, and joins it", async () => {
		let go = () => {};
		installs = () => new Promise((r) => (go = r));
		const s = make();
		await s.start();
		expect(await s.install("2.2.1", "Kitchen")).toMatchObject({
			working: "installing",
		});
		await expect(s.install("2.2.1")).rejects.toMatchObject({ code: "busy" });
		await expect(s.remove()).rejects.toMatchObject({ code: "busy" });
		go();
		await vi.waitFor(async () =>
			expect(await s.read()).toMatchObject({
				working: null,
				release: "2.2.1",
				name: "Kitchen",
				connected: false,
				microphones: [{ id: "desk", name: "Desk" }],
			}),
		);
		expect(sound.apply).toHaveBeenCalledWith(
			expect.objectContaining({ echoCancel: true, muted: false }),
		);
		events.connected();
		events.report(idle);
		expect(sound.rejoin).toHaveBeenCalled();
		expect(await s.read()).toMatchObject({
			connected: true,
			microphoneOn: true,
		});
		expect(await s.check()).toMatchObject({ newer: "2.3.0", checkedAt: 7 });
		expect(await s.key()).toEqual({ key: "secret" });

		expect(await s.remove()).toMatchObject({ release: null });
		expect(face.close).toHaveBeenCalled();
		expect(sound.close).toHaveBeenCalled();
		expect(core.state.get("presence.satellite")).toBeNull();
		s.stop();
	});

	it("says why an installation failed", async () => {
		installs = async () => {
			throw new HelperCallError("fetch-failed", "nothing there");
		};
		const s = make();
		await s.install("9.9.9", "Hub");
		await vi.waitFor(async () =>
			expect((await s.read()).problem).toMatchObject({
				key: "api.helper.fetch-failed",
			}),
		);
		s.stop();
	});

	it("does not disturb an alarm", async () => {
		core.state.set("notifications.ringing", { category: "alarms" });
		const s = make();
		await expect(s.install("2.2.1", "Hub")).rejects.toMatchObject({
			code: "alarm-ringing",
		});
		expect(called).toEqual([]);
		s.stop();
	});

	it("changes what is set, and hears no sooner than it may", async () => {
		status = { ...none, release: "2.2.1", name: "Hub", running: true };
		const s = make();
		await s.start();
		await expect(s.change({ microphone: "a b" })).rejects.toMatchObject({
			code: "unknown-microphone",
		});
		expect(
			await s.change({
				name: "Hall",
				microphone: "desk",
				echoCancel: false,
				volume: 40,
			}),
		).toMatchObject({
			name: "Hall",
			microphone: "desk",
			echoCancel: false,
			volume: 40,
		});
		expect(sound.volume).toHaveBeenLastCalledWith(0.4 ** 3);
		expect(sound.apply).toHaveBeenLastCalledWith({
			microphone: "desk",
			echoCancel: false,
			muted: false,
		});
		s.stop();
	});

	it("listens for speech only while it waits for someone to go on", async () => {
		status = { ...none, release: "2.2.1", name: "Hub", running: true };
		const s = make();
		await s.start();
		events.report({ ...idle, state: "listening" });
		expect(sound.listenForSpeech).not.toHaveBeenCalled();
		events.report({ ...idle, state: "listening", again: true });
		events.report({ ...idle, state: "listening", again: true });
		expect(sound.listenForSpeech).toHaveBeenCalledTimes(1);
		await Promise.resolve();
		expect(face.speech).toHaveBeenLastCalledWith(false);
		sound.listenForSpeech.mock.calls[0]![0].began();
		expect(face.speech).toHaveBeenLastCalledWith(true);
		events.report({ ...idle, state: "thinking" });
		expect(sound.listenForSpeech.mock.results[0]!.value).toHaveBeenCalled();
		s.stop();
	});

	it("tells the health page when it has been away for a while", async () => {
		vi.useFakeTimers();
		status = { ...none, release: "2.2.1", name: "Hub", running: true };
		const s = make();
		await s.start();
		const health = () => core.state.get("health.items").satellite?.status;
		await vi.advanceTimersByTimeAsync(59_000);
		expect(health()).toBeUndefined();
		await vi.advanceTimersByTimeAsync(2_000);
		expect(health()).toBe("degraded");
		events.connected();
		expect(health()).toBe("ok");
		s.stop();
		expect(health()).toBeUndefined();
	});
});
