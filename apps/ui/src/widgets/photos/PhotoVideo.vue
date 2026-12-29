<script setup lang="ts">
/**
 * A video among the photos, played as the hub's video session (design 4.6): the doorbell pauses
 * it, it takes turns with the hub's other sound, and Now playing shows it, as any other video. Its
 * title there is only "Video", because the session's title leaves the hub and photo details do not.
 */
import type { PhotoDetail } from "@skyhold/sdk";
import { SkyButton } from "@skyhold/ui-kit";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useInvoke } from "../../bridge/useCore";
import { useNow } from "../../time";
import { useWidget } from "../context";
import SeekBar from "../music/SeekBar.vue";
import { useVideoPlayback } from "../watch/useVideoPlayback";
import MediaMuteButton from "../../MediaMuteButton.vue";
import { useMediaVolume } from "../../mediaVolume";

const props = defineProps<{ photo: PhotoDetail }>();
const emit = defineEmits<{ playing: [boolean] }>();
const { t } = useI18n();
const invoke = useInvoke();
const now = useNow();
const { instance } = useWidget();
const video = ref<HTMLVideoElement | null>(null);
const { session: own } = useVideoPlayback(
	video,
	computed(() => instance.value.id),
);
/** This video's session: the widget may have played another one before. */
const session = computed(() =>
	own.value?.id === props.photo.id && own.value.photo ? own.value : null,
);
const started = computed(
	() =>
		!!session.value &&
		session.value.desired !== "stopped" &&
		session.value.state !== "ended",
);
const playing = computed(
	() => started.value && session.value?.desired === "playing",
);
watch(playing, (p) => emit("playing", p), { immediate: true });
const duration = computed(
	() =>
		session.value?.durationSec ??
		(props.photo.durationMs ? props.photo.durationMs / 1000 : 0),
);
const position = computed(() => {
	const s = session.value;
	if (!s) return 0;
	const since =
		s.state === "playing"
			? Math.max(0, (now.value.epochMilliseconds - s.measuredAt) / 1000)
			: 0;
	return Math.min(duration.value, s.positionSec + since);
});
/** For this video, whatever else plays. */
const control = (
	action: "play" | "pause" | "stop" | "seek",
	more: { seconds?: number } = {},
) =>
	void invoke("video.media", { widgetId: instance.value.id, action, ...more });
function toggle() {
	if (playing.value) return control("pause");
	if (started.value) return control("play");
	void invoke("video.play", {
		widgetId: instance.value.id,
		id: props.photo.id,
		photo: true,
		title: t("widgets.photo.video"),
	});
}
/** The hub's Media volume (ADR-036). */
const media = useMediaVolume();
// Going on to another photo, or away, ends it.
onBeforeUnmount(() => {
	if (started.value) control("stop");
	emit("playing", false);
});
</script>

<template>
	<div class="clip" data-photo-video>
		<div class="clip__stage" @click="toggle">
			<video
				ref="video"
				class="clip__video"
				:poster="photo.image.screen"
				playsinline
			/>
		</div>
		<p v-if="session?.state === 'error'" class="clip__error" role="alert">
			{{ t("widgets.photo.videoFailed") }}
		</p>
		<div class="clip__bar">
			<SkyButton
				:icon="playing ? 'pause' : 'play'"
				:label="playing ? t('widgets.photo.pause') : t('widgets.photo.play')"
				data-photo-play
				@click="toggle"
			/>
			<SeekBar
				v-if="duration > 0"
				class="clip__seek"
				:position="position"
				:duration="duration"
				:seekable="started"
				times
				@seek="(seconds) => control('seek', { seconds })"
			/>
			<MediaMuteButton
				v-if="playing || (started && session?.muted)"
				:muted="session?.muted === true"
			/>
			<input
				v-if="started"
				class="clip__volume"
				type="range"
				min="0"
				max="100"
				:value="media.level.value"
				:aria-label="t('widgets.photo.volume')"
				@input="media.onInput"
			/>
		</div>
	</div>
</template>

<style scoped>
.clip {
	position: absolute;
	inset: 0;
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
}
.clip__stage {
	position: relative;
	flex: 1;
	min-block-size: 0;
	border-radius: var(--sky-radius-m);
	background: #000;
	overflow: hidden;
}
.clip__video {
	position: absolute;
	inset: 0;
	inline-size: 100%;
	block-size: 100%;
	object-fit: contain;
}
.clip__bar {
	display: flex;
	align-items: center;
	gap: var(--sky-space-2);
}
.clip__seek {
	flex: 1;
}
.clip__volume {
	inline-size: 8rem;
	block-size: var(--sky-hit-min);
}
.clip__error {
	margin: 0;
	color: var(--sky-danger);
}
</style>
