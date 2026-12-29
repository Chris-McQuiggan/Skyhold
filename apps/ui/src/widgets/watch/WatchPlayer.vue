<script setup lang="ts">
/**
 * The Watch widget's player (docs/plugins/jellyfin.md, "Watch widget: playing"): the video inside
 * the widget with a control bar at the bottom: play or pause, back 10 s, forward 30 s, a seek bar,
 * audio track, subtitles, mute and volume; for live TV, channel up and down and the guide instead of
 * the seek bar. The controls hide after a few seconds of playing and come back on touch; while the
 * sound is muted, the button that turns it on stays. Text subtitles are `<track>` elements
 * (ADR-019); image subtitles are drawn into a new stream by the provider. The buttons are for this
 * widget's video (`video.media`), whatever else plays.
 */
import { SkyButton, SkyDialog } from "@skyhold/ui-kit";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useInvoke } from "../../bridge/useCore";
import { useNow } from "../../time";
import { useToast } from "../../toast";
import SeekBar from "../music/SeekBar.vue";
import { useWidget } from "../context";
import { useVideoPlayback } from "./useVideoPlayback";
import MediaMuteButton from "../../MediaMuteButton.vue";
import { useMediaVolume } from "../../mediaVolume";

defineProps<{
	/** Larger targets for the kids presentation; no track menus. */
	kids?: boolean;
}>();
const emit = defineEmits<{
	close: [];
	guide: [];
	retry: [];
	tracks: [choice: { audioTrack?: number; subtitle?: number }];
}>();

const { t } = useI18n();
const invoke = useInvoke();
const now = useNow();
const toast = useToast();
const { instance } = useWidget();
const video = ref<HTMLVideoElement | null>(null);
const { session } = useVideoPlayback(
	video,
	computed(() => instance.value.id),
);

const playing = computed(() => session.value?.desired === "playing");
const live = computed(() => session.value?.live === true);
const position = computed(() => {
	const s = session.value;
	if (!s) return 0;
	const elapsed =
		s.state === "playing"
			? (now.value.epochMilliseconds - s.measuredAt) / 1000
			: 0;
	return Math.max(0, s.positionSec + elapsed);
});

// ---- Controls that hide -------------------------------------------------------------------

const visible = ref(true);
let hideTimer: ReturnType<typeof setTimeout> | undefined;
function poke() {
	visible.value = true;
	clearTimeout(hideTimer);
	if (playing.value)
		hideTimer = setTimeout(() => (visible.value = false), 4000);
}
watch(playing, poke, { immediate: true });
onBeforeUnmount(() => clearTimeout(hideTimer));

async function control(
	action: "play" | "pause" | "stop" | "seek" | "next" | "previous",
	more: { seconds?: number } = {},
) {
	poke();
	const r = await invoke("video.media", {
		widgetId: instance.value.id,
		action,
		...more,
	});
	// What could not be started says so itself, in this player.
	if (
		r.status !== "ok" &&
		(action === "next" || action === "previous") &&
		session.value?.state !== "error"
	)
		toast(t("widgets.media.failed"), "watch");
}
const skip = (seconds: number) =>
	control("seek", { seconds: Math.max(0, position.value + seconds) });

// ---- Tracks -------------------------------------------------------------------------------

const choosing = ref<"audio" | "subtitles" | null>(null);
/** The text track shown, by provider index; null for none. */
const shownText = ref<number | null>(null);
watch(
	() => session.value?.src?.textTracks,
	(tracks) => {
		const preferred = tracks?.find((x) => x.default && x.ref);
		shownText.value = preferred ? preferred.index : null;
	},
	{ immediate: true },
);
watch(
	[shownText, video, () => session.value?.generation],
	() => {
		const el = video.value;
		if (!el) return;
		for (const track of Array.from(el.textTracks)) {
			const index = Number(track.id.replace("t", ""));
			track.mode = index === shownText.value ? "showing" : "hidden";
		}
	},
	{ flush: "post" },
);
function chooseText(index: number | null) {
	choosing.value = null;
	const track = session.value?.src?.textTracks.find((x) => x.index === index);
	if (index === null || track?.ref) {
		shownText.value = index;
		// A burned-in track is turned off by asking for a clean stream.
		if (session.value?.src?.subtitle !== undefined)
			emit("tracks", { subtitle: undefined });
		return;
	}
	emit("tracks", { subtitle: index });
}
function chooseAudio(index: number) {
	choosing.value = null;
	emit("tracks", { audioTrack: index });
}

/** The hub's Media volume (ADR-036). */
const mediaVolume = useMediaVolume();

// ---- The end of an episode --------------------------------------------------------------

/** The next episode, offered with a countdown when this one ends. */
const nextEpisode = computed(() =>
	live.value ? undefined : session.value?.next,
);
const countdown = ref<number | null>(null);
let countTimer: ReturnType<typeof setInterval> | undefined;
watch(
	() => session.value?.state === "ended" && !!nextEpisode.value,
	(ended) => {
		clearInterval(countTimer);
		countdown.value = null;
		if (!ended) return;
		// The next episode never starts without the countdown being shown.
		countdown.value = 10;
		countTimer = setInterval(() => {
			if (countdown.value === null) return;
			countdown.value--;
			if (countdown.value <= 0) {
				clearInterval(countTimer);
				countdown.value = null;
				control("next");
			}
		}, 1000);
	},
);
onBeforeUnmount(() => clearInterval(countTimer));
function cancelNext() {
	clearInterval(countTimer);
	countdown.value = null;
}

const errorText = computed(() => {
	const s = session.value;
	if (!s || s.state !== "error") return null;
	return t(`widgets.watchView.errors.${s.error ?? "failed"}`);
});
</script>

<template>
	<div
		class="player"
		:class="{ 'player--kids': kids, 'player--bare': !visible }"
		data-watch-player
		@pointerdown="poke"
	>
		<div class="player__stage">
			<video
				ref="video"
				class="player__video"
				playsinline
				:aria-label="session?.title"
			>
				<track
					v-for="x in session?.src?.textTracks.filter((y) => y.ref) ?? []"
					:id="`t${x.index}`"
					:key="`${session?.generation}-${x.index}`"
					:kind="x.kind"
					:label="x.label"
					:srclang="x.language"
					:src="x.ref"
				/>
			</video>
			<p v-if="session?.state === 'loading'" class="player__note">
				{{ t("widgets.watchView.loading") }}
			</p>
			<div v-if="errorText" class="player__note" data-watch-error>
				<p>{{ errorText }}</p>
				<SkyButton
					v-if="session?.error !== 'not-allowed'"
					icon="retry"
					:label="t('widgets.watchView.tryAgain')"
					@click="emit('retry')"
				/>
			</div>
			<div v-if="countdown !== null && nextEpisode" class="player__note">
				<p>
					{{
						t("widgets.watchView.nextIn", {
							title: nextEpisode.title,
							seconds: countdown,
						})
					}}
				</p>
				<div class="player__row">
					<SkyButton
						variant="primary"
						icon="play"
						:label="t('widgets.watchView.playNow')"
						@click="
							cancelNext();
							control('next');
						"
					/>
					<SkyButton
						:label="t('widgets.watchView.cancel')"
						@click="cancelNext"
					/>
				</div>
			</div>
			<p v-if="session?.pauseReason === 'doorbell'" class="player__badge">
				{{ t("widgets.castView.pausedDoorbell") }}
			</p>
			<MediaMuteButton
				v-if="session?.muted && playing && !visible"
				class="player__muted"
				muted
			/>
		</div>
		<div v-show="visible || !playing" class="player__bar">
			<div class="player__text">
				<strong>{{ session?.title }}</strong>
				<small v-if="session?.detail">{{ session.detail }}</small>
			</div>
			<SeekBar
				v-if="!live && session?.durationSec"
				class="player__seek"
				:position="position"
				:duration="session.durationSec"
				:seekable="!!session.src"
				times
				@seek="(seconds) => control('seek', { seconds })"
			/>
			<div class="player__row">
				<SkyButton
					v-if="live && session?.previous"
					icon="previous"
					icon-only
					:label="t('widgets.watchView.channelDown')"
					data-watch="channel-down"
					@click="control('previous')"
				/>
				<SkyButton
					v-if="!live"
					icon="previous"
					icon-only
					:label="t('widgets.watchView.back10')"
					:disabled="!session?.src"
					@click="skip(-10)"
				/>
				<SkyButton
					variant="shared"
					:size="kids ? 'large' : 'normal'"
					icon-only
					round
					:icon="playing ? 'pause' : 'play'"
					:label="
						playing ? t('widgets.watchView.pause') : t('widgets.watchView.play')
					"
					data-watch="toggle"
					@click="control(playing ? 'pause' : 'play')"
				/>
				<SkyButton
					v-if="!live"
					icon="next"
					icon-only
					:label="t('widgets.watchView.forward30')"
					:disabled="!session?.src"
					@click="skip(30)"
				/>
				<SkyButton
					v-if="live && session?.next"
					icon="next"
					icon-only
					:label="t('widgets.watchView.channelUp')"
					data-watch="channel-up"
					@click="control('next')"
				/>
				<SkyButton
					v-if="live && !kids"
					icon="list"
					:label="t('widgets.watchView.guide')"
					@click="emit('guide')"
				/>
				<template v-if="!kids">
					<SkyButton
						v-if="(session?.src?.audioTracks.length ?? 0) > 1"
						icon="speaker"
						:label="t('widgets.watchView.audio')"
						@click="choosing = 'audio'"
					/>
					<SkyButton
						v-if="session?.src?.textTracks.length"
						icon="note"
						:label="t('widgets.watchView.subtitles')"
						@click="choosing = 'subtitles'"
					/>
				</template>
				<MediaMuteButton
					v-if="playing || session?.muted"
					:muted="session?.muted === true"
				/>
				<input
					class="player__volume"
					type="range"
					min="0"
					max="100"
					:value="mediaVolume.level.value"
					:aria-label="t('widgets.watchView.volume')"
					@input="mediaVolume.onInput"
				/>
				<SkyButton
					icon="stop"
					:size="kids ? 'large' : 'normal'"
					:label="t('widgets.watchView.stop')"
					data-watch="stop"
					@click="
						control('stop');
						emit('close');
					"
				/>
			</div>
		</div>
		<SkyDialog
			:open="choosing === 'audio'"
			:title="t('widgets.watchView.audio')"
			@close="choosing = null"
		>
			<div class="player__choices">
				<SkyButton
					v-for="a in session?.src?.audioTracks ?? []"
					:key="a.index"
					:label="a.label"
					:pressed="a.index === session?.src?.audioTrack"
					@click="chooseAudio(a.index)"
				/>
			</div>
		</SkyDialog>
		<SkyDialog
			:open="choosing === 'subtitles'"
			:title="t('widgets.watchView.subtitles')"
			@close="choosing = null"
		>
			<div class="player__choices">
				<SkyButton
					:label="t('widgets.watchView.subtitlesOff')"
					:pressed="shownText === null && session?.src?.subtitle === undefined"
					@click="chooseText(null)"
				/>
				<SkyButton
					v-for="x in session?.src?.textTracks ?? []"
					:key="x.index"
					:label="x.label"
					:pressed="x.index === shownText || x.index === session?.src?.subtitle"
					@click="chooseText(x.index)"
				/>
			</div>
		</SkyDialog>
	</div>
</template>

<style scoped>
.player {
	position: relative;
	display: flex;
	flex-direction: column;
	block-size: 100%;
	min-block-size: 0;
	background: #000;
	color: #fff;
}
.player__stage {
	position: relative;
	flex: 1;
	min-block-size: 0;
	display: grid;
	place-items: center;
}
.player__video {
	inline-size: 100%;
	block-size: 100%;
	object-fit: contain;
}
.player__note {
	position: absolute;
	inset-inline: var(--sky-space-3);
	inset-block-end: var(--sky-space-3);
	margin: 0;
	padding: var(--sky-space-3);
	border-radius: var(--sky-radius-m);
	background: rgb(0 0 0 / 70%);
	text-align: center;
}
.player__badge {
	position: absolute;
	inset-block-start: var(--sky-space-2);
	inset-inline-start: var(--sky-space-2);
	margin: 0;
	padding: var(--sky-space-1) var(--sky-space-2);
	border-radius: var(--sky-radius-m);
	background: rgb(0 0 0 / 70%);
}
.player__muted {
	position: absolute;
	inset-block-start: var(--sky-space-2);
	inset-inline-end: var(--sky-space-2);
}
.player__bar {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
	padding: var(--sky-space-2);
	background: var(--sky-surface);
	color: var(--sky-text);
}
.player__text {
	display: flex;
	flex-direction: column;
	min-inline-size: 0;
}
.player__row {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: center;
	gap: var(--sky-hit-gap);
}
.player__volume {
	inline-size: 8rem;
}
.player__choices {
	display: flex;
	flex-direction: column;
	gap: var(--sky-hit-gap);
}
</style>
