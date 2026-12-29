/**
 * The hub's Media volume (ADR-036): one level for every hub source, read from `settings.audio`
 * and set with `audio.volume { category: "media" }`, which needs no PIN. Every media slider on the
 * panel uses this; a remote speaker's own volume is `media.volume` with its player.
 *
 * With it goes the mute of what plays (`media.mute`): at most one source is muted, until its sound
 * is turned on again, the volume is set or something else plays.
 */
import type {
	AudioOutputState,
	CastSession,
	HubPlayerState,
	VideoSession,
	WebNowPlaying,
} from "@skyhold/core";
import { computed } from "vue";
import { useCoreState, useInvoke } from "./bridge/useCore";

/** A slider sends at most this often while it moves. */
const SEND_MS = 150;

export function useMediaVolume() {
	const audio = useCoreState<AudioOutputState | null>("settings.audio", null);
	const sources = [
		useCoreState<HubPlayerState | null>("media.hubPlayer", null),
		useCoreState<CastSession | null>("media.cast", null),
		useCoreState<VideoSession | null>("media.video", null),
		useCoreState<WebNowPlaying | null>("media.web", null),
	];
	const invoke = useInvoke();
	const level = computed(() => audio.value?.volumes?.media ?? 100);
	let timer: ReturnType<typeof setTimeout> | undefined;
	/** Set the Media volume now. */
	const set = (value: number) =>
		invoke("audio.volume", {
			level: Math.round(Math.min(100, Math.max(0, value))),
			category: "media",
		});
	/** From a range input's `input` event: sent once it rests for a moment. */
	const onInput = (event: Event) => {
		const value = Number((event.target as HTMLInputElement).value);
		clearTimeout(timer);
		timer = setTimeout(() => void set(value), SEND_MS);
	};
	// A cast stays muted for a moment after its sender stopped it, though nothing plays.
	const muted = computed(() =>
		sources.some(
			({ value: s }) =>
				s?.muted === true && !("desired" in s && s.desired === "stopped"),
		),
	);
	/** Mute what plays, or turn its sound on again. */
	const mute = (on: boolean) => invoke("media.mute", { muted: on });
	return { level, set, onInput, muted, mute };
}
