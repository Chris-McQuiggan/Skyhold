/**
 * The alarm sound (design 4.5). The shipped tones are synthesised in-house with Web Audio
 * (`tones.ts`), so no sound asset is bundled. A sound chosen from the user's sounds folder is
 * fetched from `/_sounds/<file>` and decoded; when it is missing or cannot be decoded, the default
 * tone plays instead. Either escalates in volume while any alarm is active, scaled by its category's volume
 * (ADR-036): Alarms for a finished timer, Notifications for the doorbell and other alarms. At 0 it
 * is silent and the alarm still shows. Remote speakers are v2.
 */
import { watch, type Ref } from "vue";
import { isTone, playTone } from "./tones";

export const SOUNDS_PATH = "/_sounds/";

export function soundUrl(id: string): string {
	return `${SOUNDS_PATH}${encodeURIComponent(id)}`;
}

/** Decode a sound file; null when it cannot be fetched or decoded. */
export async function decodeSound(
	ctx: BaseAudioContext,
	url: string,
): Promise<AudioBuffer | null> {
	try {
		const res = await fetch(url);
		if (!res.ok) return null;
		return await ctx.decodeAudioData(await res.arrayBuffer());
	} catch {
		return null;
	}
}

export function useAlarm(
	active: Ref<boolean>,
	sound?: Ref<string | null>,
	/** The category's volume, 0 to 1. */
	level?: Ref<number>,
): void {
	let ctx: AudioContext | null = null;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let ringing = false;
	/** Counts starts and stops, so a ring that waited for its sound across either one ends. */
	let run = 0;
	let round = 0;
	const buffers = new Map<string, AudioBuffer | null>();
	let playing: AudioBufferSourceNode | null = null;
	/** Where a tone plays: disconnected to silence it at once. */
	let toneBus: GainNode | null = null;

	async function chosen(): Promise<AudioBuffer | null> {
		const id = sound?.value;
		if (!id || isTone(id) || !ctx) return null;
		if (!buffers.has(id)) buffers.set(id, await decodeSound(ctx, soundUrl(id)));
		return buffers.get(id) ?? null;
	}

	async function ring(mine: number) {
		if (!ctx) return;
		const volume =
			Math.min(0.8, 0.2 + round * 0.05) *
			Math.min(1, Math.max(0, level?.value ?? 1));
		const buffer = await chosen();
		if (mine !== run) return;
		let gap: number;
		if (buffer) {
			const source = ctx.createBufferSource();
			const gain = ctx.createGain();
			gain.gain.value = volume;
			source.buffer = buffer;
			source.connect(gain).connect(ctx.destination);
			source.start();
			playing = source;
			gap = Math.max(2000, Math.min(30_000, buffer.duration * 1000 + 500));
		} else {
			const id = sound?.value;
			const bus = ctx.createGain();
			bus.connect(ctx.destination);
			toneBus = bus;
			const length = playTone(
				ctx,
				isTone(id) ? id : "default",
				ctx.currentTime + 0.05,
				volume,
				bus,
			);
			gap = Math.max(2000, Math.min(30_000, length * 1000 + 700));
		}
		round++;
		timer = setTimeout(() => void ring(mine), gap);
	}

	watch(
		active,
		(on) => {
			if (on && !ringing) {
				try {
					ctx ??= new AudioContext();
					void ctx.resume();
				} catch {
					return; // No audio output: the visual alarm still shows.
				}
				ringing = true;
				round = 0;
				void ring(++run);
			} else if (!on && ringing) {
				ringing = false;
				run++;
				clearTimeout(timer);
				try {
					playing?.stop();
				} catch {
					// already ended
				}
				playing = null;
				toneBus?.disconnect();
				toneBus = null;
			}
		},
		{ immediate: true },
	);
	// A newly chosen sound is decoded again.
	if (sound) watch(sound, () => buffers.clear());
}
