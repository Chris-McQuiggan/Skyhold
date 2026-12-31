/**
 * How loud each category of the hub's sound plays now, 0 to 1. The core works it out from the
 * category's volume (ADR-036) and from whether a voice assistant listens or speaks (ADR-048), at
 * `settings.loudness`. Whatever sounds on the panel follows it, also in the middle of a sound.
 */
import type { Loudness } from "@skyhold/core";
import { watch, type Ref } from "vue";
import { useCoreState } from "./bridge/useCore";

export const useLoudness = () =>
	useCoreState<Loudness>("settings.loudness", {
		media: 1,
		alarms: 1,
		notifications: 1,
		assistant: 1,
	});

/** Smoothing for a changed level, so a change does not click. */
export const RAMP_S = 0.05;

/**
 * For sounds of a context of their own: where they play to, at `level` as it is and as it
 * changes. A new context gets a new one.
 */
export function useLevelled(level: Ref<number> | undefined) {
	let output: { ctx: AudioContext; gain: GainNode } | null = null;
	const now = () => Math.min(1, Math.max(0, level?.value ?? 1));
	if (level)
		watch(level, () => {
			if (!output || output.ctx.state === "closed") return;
			const { ctx, gain } = output;
			gain.gain.setTargetAtTime(now(), ctx.currentTime, RAMP_S);
		});
	return (ctx: AudioContext): GainNode => {
		if (output?.ctx !== ctx) {
			const gain = ctx.createGain();
			gain.gain.value = now();
			gain.connect(ctx.destination);
			output = { ctx, gain };
		}
		return output.gain;
	};
}
