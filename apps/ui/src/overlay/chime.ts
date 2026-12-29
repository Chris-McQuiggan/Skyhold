/**
 * The chime of an interrupt, such as the doorbell (design 4.4), at the Notifications loudness
 * (ADR-036). The core says when: `notifications.chime`, again each time its `seq` changes, and null
 * once it is over or the interrupt has ended, which silences it at once.
 *
 * Each chime opens a context of its own, on the output there is just then.
 */
import type { Chime } from "@skyhold/core";
import { onScopeDispose, watch, type Ref } from "vue";
import { useLevelled } from "../loudness";
import { playTone } from "./tones";

/** Loud enough to be heard in a room where something was playing. */
const PEAK = 0.7;

export function useChime(
	chime: Ref<Chime | null>,
	/** The category's loudness, 0 to 1, followed while it sounds. */
	level: Ref<number>,
): void {
	const output = useLevelled(level);
	let ctx: AudioContext | null = null;

	function stop() {
		void ctx?.close().catch(() => {});
		ctx = null;
	}

	watch(
		() => chime.value?.seq,
		(seq) => {
			stop();
			if (seq === undefined || level.value === 0) return;
			try {
				ctx = new AudioContext();
			} catch {
				// No sound output: the interrupt shows all the same.
				return;
			}
			void ctx.resume().catch(() => {});
			playTone(ctx, "doorbell", ctx.currentTime + 0.05, PEAK, output(ctx));
		},
		{ immediate: true },
	);
	onScopeDispose(stop);
}
