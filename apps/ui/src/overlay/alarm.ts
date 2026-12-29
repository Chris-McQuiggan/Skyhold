/**
 * The alarm sound (design 4.5). The shipped tones are synthesised in-house with Web Audio
 * (`tones.ts`), so no sound asset is bundled. A sound chosen from the user's sounds folder is
 * fetched from `/_sounds/<file>` and decoded; when it is missing or cannot be decoded, the default
 * tone plays instead. Either escalates in volume while an alarm rings, scaled by its category's
 * loudness (ADR-036): Alarms for a finished timer, Notifications for other alarms. At 0 it is silent
 * and the alarm still shows. The core says when it rings (`notifications.ringing`, ADR-044).
 * Remote speakers are v2.
 *
 * The sound output can go and come back while it rings, as a display's own sound does with the
 * display. A context opened on the old output may then stay silent, so the next round opens a new
 * one when the outputs changed or the context's clock stopped.
 */
import { onScopeDispose, watch, type Ref } from "vue";
import { useLevelled } from "../loudness";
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
	/** The category's loudness, 0 to 1, followed while it rings. */
	level?: Ref<number>,
): void {
	const output = useLevelled(level);
	let ctx: AudioContext | null = null;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let ringing = false;
	/** Counts starts and stops, so a ring that waited for its sound across either one ends. */
	let run = 0;
	let round = 0;
	/** The context's clock at the last round: one that has not moved since plays nothing. */
	let lastTime = -1;
	let outputsChanged = false;
	const buffers = new Map<string, AudioBuffer | null>();
	let playing: AudioBufferSourceNode | null = null;
	/** Where a tone plays: disconnected to silence it at once. */
	let toneBus: GainNode | null = null;

	async function chosen(ctx: AudioContext): Promise<AudioBuffer | null> {
		const id = sound?.value;
		if (!id || isTone(id)) return null;
		if (!buffers.has(id)) buffers.set(id, await decodeSound(ctx, soundUrl(id)));
		return buffers.get(id) ?? null;
	}

	/** A context that can be heard; null when there is no audio output at all. */
	function open(): AudioContext | null {
		if (ctx && (outputsChanged || ctx.currentTime <= lastTime)) {
			void ctx.close().catch(() => {});
			ctx = null;
		}
		if (!ctx) {
			try {
				ctx = new AudioContext();
			} catch {
				return null;
			}
			lastTime = -1;
			outputsChanged = false;
		}
		// Refused while there is no output; the stopped clock is noticed next round.
		void ctx.resume().catch(() => {});
		return ctx;
	}

	async function ring(mine: number) {
		const ctx = open();
		if (!ctx) {
			// The visual alarm still shows; an output may come back.
			timer = setTimeout(() => void ring(mine), 2000);
			return;
		}
		lastTime = ctx.currentTime;
		const volume = Math.min(0.8, 0.2 + round * 0.05);
		const buffer = await chosen(ctx);
		if (mine !== run) return;
		let gap: number;
		if (buffer) {
			const source = ctx.createBufferSource();
			const gain = ctx.createGain();
			gain.gain.value = volume;
			source.buffer = buffer;
			source.connect(gain).connect(output(ctx));
			source.start();
			playing = source;
			gap = Math.max(2000, Math.min(30_000, buffer.duration * 1000 + 500));
		} else {
			const id = sound?.value;
			const bus = ctx.createGain();
			bus.connect(output(ctx));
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
				ringing = true;
				round = 0;
				// Idle since the last alarm, perhaps on an output that has gone: start afresh.
				outputsChanged = true;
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
	const changed = () => {
		outputsChanged = true;
	};
	const devices = navigator.mediaDevices as MediaDevices | undefined;
	devices?.addEventListener?.("devicechange", changed);
	onScopeDispose(() => devices?.removeEventListener?.("devicechange", changed));
	// A newly chosen sound is decoded again.
	if (sound) watch(sound, () => buffers.clear());
}
