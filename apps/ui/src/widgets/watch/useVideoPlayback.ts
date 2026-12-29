/**
 * Plays the hub's native video session (`media.video`) in the Watch widget's `<video>` element
 * and reports back with the UI-only `video.report`. The element follows what the core asks for:
 * the stream (by generation), play or pause, seeks within a ranged stream and mute. Its loudness is
 * the Media volume and the item's library instance's level adjustment (ADR-036). The
 * core owns everything else: restarting a transcode to seek, freeing a tuner on pause, the
 * doorbell and the other hub sources (ADR-022).
 */
import type { VideoSession } from "@skyhold/core";
import { computed, onBeforeUnmount, watch, type Ref } from "vue";
import { useCoreState, useInvoke } from "../../bridge/useCore";
import { instanceOf, useMediaSound } from "../../mediaSound";

export function useVideoSession() {
	return useCoreState<VideoSession | null>("media.video", null);
}

export function useVideoPlayback(
	element: Ref<HTMLVideoElement | null>,
	widgetId: Ref<string>,
) {
	const session = useVideoSession();
	const invoke = useInvoke();
	const mine = computed(() =>
		session.value && session.value.widgetId === widgetId.value
			? session.value
			: null,
	);
	useMediaSound(element, () => instanceOf(mine.value?.id));
	let generation = -1;
	let seekSeq = 0;
	let lastReport = 0;

	const report = (event: string) => {
		const el = element.value;
		const s = mine.value;
		if (!el || !s || s.generation !== generation) return;
		lastReport = Date.now();
		void invoke("video.report", {
			generation,
			event,
			positionSec: Number.isFinite(el.currentTime)
				? Math.max(0, el.currentTime)
				: 0,
			...(Number.isFinite(el.duration) && el.duration > 0
				? { durationSec: el.duration }
				: {}),
		});
	};

	const apply = () => {
		const el = element.value;
		const s = mine.value;
		if (!el) return;
		if (!s || !s.src || s.desired === "stopped") {
			if (!el.paused) el.pause();
			if (generation >= 0 && (!s || !s.src)) {
				el.removeAttribute("src");
				el.load();
				generation = -1;
			}
			return;
		}
		if (s.generation !== generation) {
			generation = s.generation;
			seekSeq = 0;
			el.src = s.src.url;
			el.load();
		}
		el.muted = s.muted;
		if (s.seek && s.seek.seq !== seekSeq) {
			seekSeq = s.seek.seq;
			el.currentTime = s.seek.seconds;
		}
		if (s.desired === "playing" && el.paused)
			void el.play().catch(() => report("error"));
		if (s.desired === "paused" && !el.paused) el.pause();
	};
	watch([mine, element], apply, { immediate: true, deep: true });

	const listen = (el: HTMLVideoElement) => {
		el.addEventListener("playing", () => report("playing"));
		el.addEventListener("waiting", () => report("waiting"));
		el.addEventListener("pause", () => {
			if (!el.ended) report("paused");
		});
		el.addEventListener("ended", () => report("ended"));
		el.addEventListener("error", () => {
			// An element without a source is not a failure.
			if (el.getAttribute("src")) report("error");
		});
		el.addEventListener("timeupdate", () => {
			if (Date.now() - lastReport >= 5000) report("position");
		});
	};
	const stop = watch(element, (el) => el && listen(el), { immediate: true });
	onBeforeUnmount(() => {
		stop();
		element.value?.pause();
	});
	return { session: mine };
}
