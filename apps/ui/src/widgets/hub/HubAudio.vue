<script setup lang="ts">
/**
 * The hub player's one `<audio>` element (ADR-030), mounted in the application root for the life
 * of the page, outside every widget. It follows `media.hubPlayer` (stream, seeks, play or pause,
 * mute, speed with pitch preserved; its loudness is the Media volume and the item's instance's
 * level adjustment, ADR-036) and reports what it does with the UI-only `media.report`, at
 * each change and every 5 s while playing. After a reload it resumes from the last reported
 * position, paused. It also says when an item moved to where it was listened to elsewhere.
 */
import type { HubPlayerState } from "@skyhold/core";
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../../bridge/useCore";
import { useToast } from "../../toast";
import { clock } from "../music/usePlayers";
import { instanceOf, useMediaSound } from "../../mediaSound";

const player = useCoreState<HubPlayerState | null>("media.hubPlayer", null);
const invoke = useInvoke();
const audio = ref<HTMLAudioElement | null>(null);
useMediaSound(audio, () =>
	instanceOf(player.value?.queue[player.value.index]?.id),
);
let generation = -1;
let offset = 0;
let seekSeq = 0;
let timer: ReturnType<typeof setInterval> | null = null;

const position = () => {
	const el = audio.value;
	return offset + (el && Number.isFinite(el.currentTime) ? el.currentTime : 0);
};
const report = (event: string) => {
	if (generation < 0) return;
	void invoke("media.report", {
		generation,
		event,
		positionSec: Math.max(0, position()),
	});
};

function apply() {
	const el = audio.value;
	const p = player.value;
	if (!el) return;
	if (!p?.src) {
		if (!el.paused) el.pause();
		if (generation >= 0) {
			el.removeAttribute("src");
			generation = -1;
		}
		return;
	}
	if (p.src.generation !== generation) {
		generation = p.src.generation;
		seekSeq = p.seek?.seq ?? 0;
		// A ranged stream seeks itself; a restarted stream already begins at startSec. A track of a
		// multi-file book begins at its offset in the book, and positions are in book time.
		offset = p.src.seek === "restart" ? p.src.startSec : (p.src.offsetSec ?? 0);
		el.src = p.src.url;
		el.load();
		if (p.src.seek === "range" && p.src.startSec - offset > 0)
			el.currentTime = p.src.startSec - offset;
	}
	if (p.seek && p.seek.seq !== seekSeq) {
		seekSeq = p.seek.seq;
		el.currentTime = Math.max(0, p.seek.seconds - offset);
	}
	const item = p.queue[p.index];
	el.preservesPitch = true;
	el.playbackRate = item?.spoken ? (item.rate ?? 1) : 1;
	el.muted = p.muted;
	if (p.desired === "playing" && el.paused)
		void el.play().catch(() => report("error"));
	if (p.desired === "paused" && !el.paused) el.pause();
}

watch([player, audio], apply, { deep: true, immediate: true });

const { t } = useI18n();
const toast = useToast();
let told: number | null = null;
watch(
	player,
	(p) => {
		if (!p) return;
		const seq = p.caughtUp?.seq ?? 0;
		// What the page loads with is old news.
		if (told !== null && seq !== told && p.caughtUp)
			toast(
				t(
					p.caughtUp.by === "play"
						? "widgets.listenView.caughtUpPlay"
						: "widgets.listenView.caughtUp",
					{ time: clock(p.caughtUp.positionSec) },
				),
				"listen",
			);
		told = seq;
	},
	{ immediate: true },
);

onMounted(() => {
	const el = audio.value!;
	el.addEventListener("loadedmetadata", () => report("loaded"));
	el.addEventListener("playing", () => report("playing"));
	el.addEventListener("pause", () => {
		if (!el.ended) report("paused");
	});
	el.addEventListener("ended", () => report("ended"));
	el.addEventListener("error", () => report("error"));
	timer = setInterval(() => {
		if (!el.paused) report("position");
	}, 5000);
});
onBeforeUnmount(() => {
	if (timer) clearInterval(timer);
	audio.value?.pause();
});
</script>

<template>
	<audio ref="audio" class="hub-audio" preload="auto" data-hub-audio />
</template>

<style scoped>
.hub-audio {
	display: none;
}
</style>
