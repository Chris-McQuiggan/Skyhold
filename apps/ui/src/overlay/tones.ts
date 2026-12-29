/**
 * The alarm tones Skyhold ships (design 4.5), synthesised in-house with Web Audio, so no sound
 * asset is bundled. Each schedules its notes on a context from a start time, through one output
 * node, and returns its length in seconds. `default` is the original three beeps; the rest range
 * from calm to silly. Their ids never end in `.mp3`, so they cannot clash with a file in the
 * sounds folder. The chime of an interrupt, `doorbell`, is made the same way but is not offered as a
 * timer sound, so nobody takes one for the other.
 */

import { ALARM_TONES } from "@skyhold/core";

/** The ids live in the core, so the admin remote offers the same ones. */
export const TONES = ALARM_TONES;
export type ToneId = (typeof TONES)[number];
type ScoreId = ToneId | "doorbell";

export const isTone = (id: string | null | undefined): id is ToneId =>
	!!id && (TONES as readonly string[]).includes(id);

interface Note {
	/** Hz. */
	f: number;
	/** Start, in seconds from the tone's start. */
	t: number;
	/** Length, in seconds, to silence. */
	d: number;
	type?: OscillatorType;
	/** Peak gain before the tone's volume. */
	v?: number;
	/** Attack in seconds; then an exponential decay to the end. */
	attack?: number;
	/** Overtones as [ratio, relative gain]; the fundamental is [1, 1]. */
	partials?: ReadonlyArray<readonly [number, number]>;
	/** Vibrato depth in Hz, at 6 Hz. */
	vibrato?: number;
	/** A low-pass filter's cut-off, softening bright waveforms. */
	lowpass?: number;
}

const BELL = [
	[1, 1],
	[2.76, 0.35],
	[5.4, 0.12],
] as const;
const WOOD = [
	[1, 1],
	[3.9, 0.25],
] as const;
const METAL = [
	[1, 1],
	[2.41, 0.5],
	[3.87, 0.3],
] as const;

const C5 = 523.25;
const E5 = 659.25;
const G4 = 392;
const G5 = 783.99;
const C6 = 1046.5;
const E6 = 1318.51;
const G6 = 1567.98;
const C7 = 2093;

const SCORES: Record<ScoreId, Note[]> = {
	// Three short beeps, as Skyhold has always rung.
	default: [0, 0.35, 0.7].map((t) => ({ f: 880, t, d: 0.25, attack: 0.02 })),
	// A rising bell arpeggio that rings on.
	chime: [C6, E6, G6, C7].map((f, i) => ({
		f,
		t: i * 0.18,
		d: 1.6,
		v: 0.65,
		attack: 0.005,
		partials: BELL,
	})),
	// A bright wooden pattern, up and back down.
	marimba: [G5, C6, E6, G6, E6, C6].map((f, i) => ({
		f,
		t: i * 0.14,
		d: 0.45,
		v: 0.8,
		attack: 0.004,
		partials: WOOD,
	})),
	// A wind-up kitchen timer's bell, struck fast.
	kitchen: Array.from({ length: 10 }, (_, i) => ({
		f: C7,
		t: i * 0.065,
		d: 0.6,
		v: 0.45,
		attack: 0.002,
		partials: METAL,
	})),
	// Cuck-oo, twice.
	cuckoo: [0, 0.9].flatMap((t) => [
		{ f: E5, t, d: 0.25, type: "triangle" as const, v: 0.9, attack: 0.03 },
		{
			f: C5,
			t: t + 0.3,
			d: 0.4,
			type: "triangle" as const,
			v: 0.9,
			attack: 0.03,
		},
	]),
	// Ta-ta-ta-taaa.
	fanfare: [
		{ f: G4, t: 0, d: 0.13 },
		{ f: G4, t: 0.15, d: 0.13 },
		{ f: G4, t: 0.3, d: 0.13 },
		{ f: C5, t: 0.45, d: 0.75, vibrato: 6 },
	].map((n) => ({
		...n,
		type: "sawtooth" as const,
		v: 1,
		attack: 0.02,
		lowpass: 3200,
		partials: [
			[1, 1],
			[1.5, 0.3],
		] as const,
	})),
	// Ding-dong.
	doorbell: [E5, C5].map((f, i) => ({
		f,
		t: i * 0.55,
		d: 1.8,
		attack: 0.005,
		partials: BELL,
	})),
};

/** The tone's length in seconds. */
export function toneLength(id: ScoreId): number {
	return Math.max(...SCORES[id].map((n) => n.t + n.d));
}

/**
 * Schedule `id` from `at` (the context's time) at `volume` (0 to 1) into `out`; returns its
 * length in seconds.
 */
export function playTone(
	ctx: BaseAudioContext,
	id: ScoreId,
	at: number,
	volume: number,
	out: AudioNode = ctx.destination,
): number {
	for (const n of SCORES[id]) {
		const start = at + n.t;
		const end = start + n.d;
		const peak = Math.max(0.0002, volume * (n.v ?? 1));
		const env = ctx.createGain();
		env.gain.setValueAtTime(0.0001, start);
		env.gain.linearRampToValueAtTime(peak, start + (n.attack ?? 0.01));
		env.gain.exponentialRampToValueAtTime(0.0001, end);
		let into: AudioNode = env;
		if (n.lowpass) {
			const filter = ctx.createBiquadFilter();
			filter.type = "lowpass";
			filter.frequency.value = n.lowpass;
			filter.connect(env);
			into = filter;
		}
		env.connect(out);
		const partials = n.partials ?? [[1, 1] as const];
		const total = partials.reduce((sum, [, g]) => sum + g, 0);
		for (const [ratio, g] of partials) {
			const osc = ctx.createOscillator();
			osc.type = n.type ?? "sine";
			osc.frequency.value = n.f * ratio;
			let src: AudioNode = osc;
			if (g !== total) {
				const level = ctx.createGain();
				level.gain.value = g / total;
				osc.connect(level);
				src = level;
			}
			if (n.vibrato) {
				const lfo = ctx.createOscillator();
				const depth = ctx.createGain();
				lfo.frequency.value = 6;
				depth.gain.value = n.vibrato * ratio;
				lfo.connect(depth).connect(osc.frequency);
				lfo.start(start);
				lfo.stop(end + 0.05);
			}
			src.connect(into);
			osc.start(start);
			osc.stop(end + 0.05);
		}
	}
	return toneLength(id);
}
