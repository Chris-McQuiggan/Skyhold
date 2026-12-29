/**
 * The chime of an interrupt, such as the doorbell (design 4.4), at the Notifications volume
 * (ADR-036). The core says when: `notifications.chime`, again each time its `seq` changes, and null
 * once it is over or the interrupt has ended, which silences it at once.
 *
 * Each chime opens a context of its own, on the output there is just then.
 */
import type { Chime } from "@skyhold/core";
import { onScopeDispose, watch, type Ref } from "vue";
import { playTone } from "./tones";

/** Loud enough to be heard in a room where something was playing. */
const PEAK = 0.7;

export function useChime(
	chime: Ref<Chime | null>,
	/** The category's volume, 0 to 1. */
	level: Ref<number>,
): void {
	let ctx: AudioContext | null = null;

	function stop() {
		void ctx?.close().catch(() => {});
		ctx = null;
	}

	watch(
		() => chime.value?.seq,
		(seq) => {
			stop();
			const volume = PEAK * Math.min(1, Math.max(0, level.value));
			if (seq === undefined || volume === 0) return;
			try {
				ctx = new AudioContext();
			} catch {
				// No sound output: the interrupt shows all the same.
				return;
			}
			void ctx.resume().catch(() => {});
			playTone(ctx, "doorbell", ctx.currentTime + 0.05, volume);
		},
		{ immediate: true },
	);
	onScopeDispose(stop);
}
