/**
 * The voice satellite's sound, joined to the hub's (ADR-048). The satellite has a sound service of
 * its own with one speaker and one microphone; the hub takes what comes out of the one and gives what
 * it hears to the other. The satellite reaches nothing of the hub's.
 *
 * Two small PipeWire processes of the hub's do it: one for the voice, and one for the microphone with
 * echo cancellation. Without the second one the satellite hears nothing, so switching the microphone
 * off ends it. A connection that was lost does not come back by itself, so then they start again.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SatelliteSettings } from "@skyhold/core";
import { SPEECH_RATE, speechDetector } from "./speech";

/** What the satellite's sound service calls them (packaging/satellite/sound.conf). */
const THEIR_SPEAKER = "hub_speaker.monitor";
const THEIR_MICROPHONE = "hub_hears";
const VOICE = "skyhold.assistant.voice";
const EARS = "skyhold.assistant.ears";
const HEARD = "skyhold.assistant.heard";
const MIC = "skyhold.assistant.mic";

/** A name that means nothing in PipeWire's configuration. */
const NODE_NAME = /^[A-Za-z0-9_.:-]{1,200}$/;
export const isMicrophone = (name: string) => NODE_NAME.test(name);

const COMMON = `context.properties = { support.dbus = false }
context.spa-libs = {
	audio.convert.* = audioconvert/libspa-audioconvert
	support.* = support/libspa-support
}
`;
const modules = (...own: string[]) => `${COMMON}context.modules = [
	{ name = libpipewire-module-rt args = { nice.level = -11 } flags = [ ifexists nofail ] }
	{ name = libpipewire-module-protocol-native }
	{ name = libpipewire-module-client-node }
	{ name = libpipewire-module-adapter }
${own.map((m) => `	${m}\n`).join("")}]
`;
const tunnel = (args: string) =>
	`{ name = libpipewire-module-pulse-tunnel args = { ${args} } }`;

/** What the satellite says, to the hub's chosen output. */
export const voiceConfig = (server: string) =>
	modules(
		tunnel(
			`tunnel.mode = source pulse.server.address = "unix:${server}" pulse.latency = 40 target.object = "${THEIR_SPEAKER}" audio.format = S16LE audio.rate = 48000 audio.channels = 2 audio.position = [ FL FR ] stream.props = { node.name = "${VOICE}" node.description = "Voice assistant" media.class = "Stream/Output/Audio" }`,
		),
	);

/**
 * What this microphone hears, to the satellite. It is named, and nothing takes its place: without a
 * microphone PipeWire would give what the hub's speaker plays.
 */
export function microphoneConfig(
	server: string,
	microphone: string,
	echoCancel: boolean,
): string {
	const target = `target.object = "${microphone}" node.dont-fallback = true `;
	const own: string[] = [];
	if (echoCancel)
		own.push(
			`{ name = libpipewire-module-echo-cancel args = { library.name = aec/libspa-aec-webrtc monitor.mode = true audio.rate = 48000 audio.channels = 1 capture.props = { node.name = "${EARS}" ${target}node.passive = true } source.props = { node.name = "${HEARD}" node.description = "Microphone without echo" } } }`,
		);
	own.push(
		tunnel(
			`tunnel.mode = sink pulse.server.address = "unix:${server}" pulse.latency = 40 target.object = "${THEIR_MICROPHONE}" audio.format = S16LE audio.rate = 16000 audio.channels = 1 audio.position = [ MONO ] stream.props = { node.name = "${MIC}" media.class = "Stream/Input/Audio" ${echoCancel ? `target.object = "${HEARD}" node.dont-fallback = true ` : target}}`,
		),
	);
	return modules(...own);
}

interface DumpNode {
	id?: number;
	type?: string;
	info?: { props?: Record<string, unknown> };
	metadata?: Array<{ key?: string; value?: unknown }>;
}

export interface Microphone {
	id: string;
	name: string;
}

/** The microphones in what `pw-dump` says, without those that the hub makes itself. */
export function microphonesIn(dump: string): Microphone[] {
	return (JSON.parse(dump) as DumpNode[]).flatMap((o) => {
		const p = o.info?.props;
		const id = p?.["node.name"];
		if (
			o.type !== "PipeWire:Interface:Node" ||
			p?.["media.class"] !== "Audio/Source" ||
			typeof id !== "string" ||
			!isMicrophone(id) ||
			id.startsWith("skyhold.")
		)
			return [];
		const name = p["node.description"] ?? p["node.nick"];
		return [{ id, name: typeof name === "string" && name ? name : id }];
	});
}

/** The one to use where none was chosen: the hub's usual one, if that is a microphone at all. */
export function usualMicrophone(dump: string): string | null {
	const there = microphonesIn(dump).map((m) => m.id);
	const usual = (JSON.parse(dump) as DumpNode[])
		.flatMap((o) => o.metadata ?? [])
		.find((m) => m.key === "default.audio.source")?.value as
		{ name?: string } | undefined;
	return there.find((id) => id === usual?.name) ?? there[0] ?? null;
}

const nodeIn = (dump: string, name: string) =>
	(JSON.parse(dump) as DumpNode[]).find(
		(o) =>
			o.type === "PipeWire:Interface:Node" &&
			o.info?.props?.["node.name"] === name,
	)?.id;

/** What PipeWire says when it has lost the satellite's side, or never had it. */
const LOST = /pulse-tunnel.*(fail|error|refused|terminated|disconnect|lost)/i;
const RESTART_MS = 2_000;
const SLOWER_MS = 15_000;
/** One that ran for this long was well. */
const STEADY_MS = 60_000;
/** How often to look whether the microphone was plugged in or taken away. */
const LOOK_MS = 10_000;
/** Until its stream is there to set the volume of. */
const VOLUME_TRIES = 20;

export type Run = (command: string, args: string[]) => Promise<string>;
export type Start = (command: string, args: string[]) => ChildProcess;

const run: Run = (command, args) =>
	new Promise((resolve, reject) =>
		execFile(
			command,
			args,
			{ timeout: 10_000, maxBuffer: 16 * 1024 * 1024 },
			(error, stdout) => (error ? reject(error) : resolve(stdout)),
		),
	);
const start: Start = (command, args) =>
	spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });

/** One of the two, kept running for as long as it is wanted. */
class Piece {
	private child: ChildProcess | null = null;
	private config: string | null = null;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private failures = 0;

	constructor(
		private readonly path: string,
		private readonly start: Start,
		private readonly up: () => void,
		private readonly log: (message: string) => void,
	) {}

	/** Run with this configuration, or not at all. */
	want(config: string | null): void {
		if (config === this.config) return;
		this.config = config;
		this.afresh();
	}

	/** Start again at once, whatever went wrong before. */
	afresh(): void {
		this.failures = 0;
		this.again();
	}

	private again(afterMs = 0): void {
		clearTimeout(this.timer);
		this.child?.kill();
		this.child = null;
		if (this.config === null) return;
		if (afterMs) this.timer = setTimeout(() => this.begin(), afterMs);
		else this.begin();
	}

	private begin(): void {
		writeFileSync(this.path, this.config!, { mode: 0o600 });
		const began = Date.now();
		const child = this.start("pipewire", ["-c", this.path]);
		this.child = child;
		const lost = (why: string) => {
			if (this.child !== child) return;
			if (Date.now() - began > STEADY_MS) this.failures = 0;
			// Said once, however long the satellite is away.
			if (!this.failures++) this.log(why);
			this.again(this.failures > 5 ? SLOWER_MS : RESTART_MS);
		};
		child.stdout?.resume();
		child.stderr?.setEncoding("utf8");
		child.stderr?.on("data", (text: string) => {
			const line = text.split("\n").find((l) => LOST.test(l));
			if (line) lost(line.trim().slice(0, 200));
		});
		child.on("error", (error) => lost(error.message));
		child.on("exit", (code) => lost(`pipewire ended (${code})`));
		this.up();
	}
}

export interface SatelliteSound {
	/** Join them with these settings. */
	apply(settings: SatelliteSettings): void;
	/** How loud its voice is, 0 to 1. */
	volume(gain: number): void;
	/** The satellite's side may have started again. */
	rejoin(): void;
	/** Listen for someone who begins to speak; `ended` when that can no longer be told. */
	listenForSpeech(on: { began(): void; ended(): void }): () => void;
	microphones(): Promise<Microphone[]>;
	close(): void;
}

export function satelliteSound(d: {
	/** Where the satellite's sound service listens. */
	server: string;
	/** A folder of the hub's own for the configuration. */
	dir: string;
	log(message: string): void;
	run?: Run;
	start?: Start;
	pause?(ms: number): Promise<void>;
}): SatelliteSound {
	const exec = d.run ?? run;
	const begin = d.start ?? start;
	const pause =
		d.pause ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
	mkdirSync(d.dir, { recursive: true, mode: 0o700 });
	let settings: SatelliteSettings | null = null;
	let gain = 1;
	let setting = 0;
	let hears: string | null = null;
	let looking = 0;
	let look: ReturnType<typeof setInterval> | undefined;

	/** wpctl's volumes are cubic, as every slider's here. */
	async function setVolume(): Promise<void> {
		const mine = ++setting;
		for (let i = 0; i < VOLUME_TRIES && mine === setting; i++) {
			try {
				const id = nodeIn(await exec("pw-dump", []), VOICE);
				if (mine !== setting) return;
				if (id !== undefined) {
					await exec("wpctl", [
						"set-volume",
						String(id),
						Math.cbrt(gain).toFixed(3),
					]);
					return;
				}
			} catch (error) {
				d.log(`Could not set the volume: ${(error as Error).message}`);
			}
			await pause(250);
		}
	}

	const voice = new Piece(
		join(d.dir, "voice.conf"),
		begin,
		() => void setVolume(),
		(why) => d.log(`The satellite's voice was lost: ${why}`),
	);
	const microphone = new Piece(
		join(d.dir, "microphone.conf"),
		begin,
		() => {},
		(why) => d.log(`The satellite's microphone was lost: ${why}`),
	);

	/** Give the satellite the microphone there is, or none. */
	async function hear(): Promise<void> {
		const mine = ++looking;
		const now = settings;
		if (!now || now.muted) {
			hears = null;
			microphone.want(null);
			return;
		}
		let dump: string;
		try {
			dump = await exec("pw-dump", []);
		} catch {
			// The hub's own sound is not there at the moment; what was joined stays as it is.
			return;
		}
		if (mine !== looking) return;
		const chosen = now.microphone;
		hears = chosen
			? (microphonesIn(dump).find((m) => m.id === chosen)?.id ?? null)
			: usualMicrophone(dump);
		microphone.want(hears && microphoneConfig(d.server, hears, now.echoCancel));
	}

	return {
		apply: (next) => {
			settings = next;
			voice.want(voiceConfig(d.server));
			void hear();
			look ??= setInterval(() => void hear(), LOOK_MS);
		},
		volume: (next) => {
			if (next === gain) return;
			gain = next;
			void setVolume();
		},
		rejoin: () => {
			if (!settings) return;
			voice.afresh();
			microphone.afresh();
		},
		listenForSpeech: (on) => {
			if (!hears) {
				const none = setTimeout(on.ended);
				return () => clearTimeout(none);
			}
			const child = begin("pw-record", [
				"--target",
				settings?.echoCancel ? HEARD : hears,
				"--rate",
				String(SPEECH_RATE),
				"--channels",
				"1",
				"--format",
				"s16",
				"--latency",
				"40ms",
				"--raw",
				"-",
			]);
			let over = false;
			const end = (then?: () => void) => {
				if (over) return;
				over = true;
				child.kill();
				then?.();
			};
			const began = speechDetector();
			child.stderr?.resume();
			child.stdout?.on("data", (samples: Buffer) => {
				if (!over && began(samples)) end(on.began);
			});
			child.on("error", () => end(on.ended));
			child.on("exit", () => end(on.ended));
			return () => end();
		},
		microphones: async () => microphonesIn(await exec("pw-dump", [])),
		close: () => {
			setting++;
			looking++;
			clearInterval(look);
			voice.want(null);
			microphone.want(null);
		},
	};
}
