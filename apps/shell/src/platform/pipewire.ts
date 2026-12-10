/**
 * Audio outputs through PipeWire's own tools (design 7.2), run as the kiosk user: `pw-dump` lists
 * them and `wpctl` sets the default. An output is known by its node name, which stays the same
 * over restarts; PipeWire's numeric ids do not.
 *
 * A sound card has one output at a time, by its profile: a laptop's speakers and its HDMI are two
 * profiles of one card, and PipeWire makes a node only for the active one. So the card's other
 * available profiles are listed too, by the node name PipeWire gives that output
 * (`alsa_output.<card>.<output>`), and choosing one switches the card's profile first.
 */
import { execFile } from "node:child_process";
import type { AudioSink, PlatformAdapter } from "@skyhold/core";

export type Run = (command: string, args: string[]) => Promise<string>;

const run: Run = (command, args) =>
	new Promise((resolve, reject) =>
		execFile(
			command,
			args,
			{ timeout: 10_000, maxBuffer: 16 * 1024 * 1024 },
			(error, stdout) => (error ? reject(error) : resolve(stdout)),
		),
	);

interface DumpProfile {
	index?: number;
	name?: string;
	description?: string;
	available?: string;
}

interface DumpObject {
	id?: number;
	type?: string;
	info?: {
		props?: Record<string, unknown>;
		params?: { EnumProfile?: DumpProfile[]; Profile?: DumpProfile[] };
	};
	props?: Record<string, unknown>;
	metadata?: Array<{ subject?: number; key?: string; value?: unknown }>;
}

/** An output, and how to reach it: its node, or the card profile that makes it. */
export type DumpSink = AudioSink & {
	node?: number;
	profile?: { device: number; index: number };
};

/** `output:hdmi-stereo+input:analog-stereo` → `["hdmi-stereo"]`. */
const outputsOf = (profile: string) =>
	profile
		.split("+")
		.filter((part) => part.startsWith("output:"))
		.map((part) => part.slice("output:".length));
const inputsOf = (profile: string) =>
	profile
		.split("+")
		.filter((part) => part.startsWith("input:"))
		.join("+");

export function parseDump(text: string): DumpSink[] {
	const objects = JSON.parse(text) as DumpObject[];
	if (!Array.isArray(objects)) throw new Error("pw-dump gave no list");
	let current: string | undefined;
	for (const o of objects)
		if (o.props?.["metadata.name"] === "default")
			for (const m of o.metadata ?? [])
				if (m.key === "default.audio.sink") {
					const name = (m.value as { name?: unknown } | null)?.name;
					if (typeof name === "string") current = name;
				}
	const sinks: DumpSink[] = [];
	for (const o of objects) {
		const p = o.info?.props;
		if (
			o.type !== "PipeWire:Interface:Node" ||
			p?.["media.class"] !== "Audio/Sink"
		)
			continue;
		const id = p["node.name"];
		// PipeWire's stand-in while there is no real output.
		if (typeof id !== "string" || !id || id === "auto_null") continue;
		if (typeof o.id !== "number") continue;
		const label = p["node.description"] ?? p["node.nick"];
		sinks.push({
			id,
			name: typeof label === "string" && label ? label : id,
			isDefault: id === current,
			node: o.id,
		});
	}
	for (const o of objects) {
		const p = o.info?.props;
		const card = p?.["device.name"];
		if (
			o.type !== "PipeWire:Interface:Device" ||
			p?.["media.class"] !== "Audio/Device" ||
			typeof card !== "string" ||
			!card.startsWith("alsa_card.") ||
			typeof o.id !== "number"
		)
			continue;
		const device = o.id;
		const active = o.info?.params?.Profile?.[0]?.name ?? "";
		const label =
			typeof p["device.description"] === "string"
				? p["device.description"]
				: card;
		const profiles = (o.info?.params?.EnumProfile ?? []).filter(
			(x): x is Required<DumpProfile> =>
				typeof x.name === "string" &&
				typeof x.index === "number" &&
				x.available !== "no" &&
				outputsOf(x.name).length === 1,
		);
		for (const output of new Set(profiles.flatMap((x) => outputsOf(x.name)))) {
			const id = `alsa_output.${card.slice("alsa_card.".length)}.${output}`;
			if (sinks.some((sink) => sink.id === id)) continue;
			const options = profiles.filter((x) => outputsOf(x.name)[0] === output);
			// Keep the card's input as it is, if a profile can.
			const choice =
				options.find((x) => inputsOf(x.name) === inputsOf(active)) ??
				options[0]!;
			const alone = options.find((x) => !inputsOf(x.name)) ?? choice;
			sinks.push({
				id,
				name: `${label} ${(alone.description || output).replace(/ Output$/, "")}`,
				isDefault: false,
				profile: { device, index: choice.index },
			});
		}
	}
	return sinks;
}

const PROFILE_POLL_MS = 150;

export function pipewireAudio(
	exec: Run = run,
	pause: (ms: number) => Promise<void> = (ms) =>
		new Promise((resolve) => setTimeout(resolve, ms)),
): PlatformAdapter["audio"] {
	const list = async () => parseDump(await exec("pw-dump", []));
	return {
		listSinks: async () =>
			(await list()).map(({ id, name, isDefault }) => ({
				id,
				name,
				isDefault,
			})),
		setDefault: async (id) => {
			let sink = (await list()).find((s) => s.id === id);
			if (!sink) throw new Error("No such audio output");
			if (sink.node === undefined && sink.profile) {
				// Switch the card, then wait for PipeWire to make the output's node.
				await exec("wpctl", [
					"set-profile",
					String(sink.profile.device),
					String(sink.profile.index),
				]);
				for (let i = 0; i < 20 && sink?.node === undefined; i++) {
					await pause(PROFILE_POLL_MS);
					sink = (await list()).find((s) => s.id === id);
				}
				if (sink?.node === undefined)
					throw new Error("The audio output did not start");
			}
			await exec("wpctl", ["set-default", String(sink.node)]);
		},
		// 0 is the default audio sink among WirePlumber's configured defaults.
		clearDefault: async () => {
			await exec("wpctl", ["clear-default", "0"]);
		},
		getVolume: async () => {
			const output = await exec("wpctl", [
				"get-volume",
				"@DEFAULT_AUDIO_SINK@",
			]);
			const match = /Volume:\s*(\d+(?:\.\d+)?)/.exec(output);
			if (!match) throw new Error("wpctl gave no valid volume");
			const volume = Number(match[1]) * 100;
			if (!Number.isFinite(volume))
				throw new Error("wpctl gave no valid volume");
			return Math.min(100, Math.max(0, Math.round(volume)));
		},
		setVolume: async (pct) => {
			if (!(pct >= 0 && pct <= 100))
				throw new RangeError("Volume must be 0-100");
			await exec("wpctl", [
				"set-volume",
				"@DEFAULT_AUDIO_SINK@",
				`${Math.round(pct)}%`,
			]);
		},
	};
}
