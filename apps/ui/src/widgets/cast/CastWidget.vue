<script setup lang="ts">
/**
 * The Media widget for a cast video or picture (DLNA plugin, "Media widget, cast view"): the
 * video or picture, the title and "Playing from <sender>", play and pause, mute, and Stop
 * (`cast.media`). While a video plays it holds the view (design 4.7).
 */
import { SkyButton } from "@skyhold/ui-kit";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useInvoke } from "../../bridge/useCore";
import SeekBar from "../music/SeekBar.vue";
import { useWidget } from "../context";
import { useCastPlayback, useCastSession } from "./useCastPlayback";
import MediaMuteButton from "../../MediaMuteButton.vue";
import { useMediaVolume } from "../../mediaVolume";

const { t } = useI18n();
const invoke = useInvoke();
const { instance, setHold } = useWidget();
const cast = useCastSession();
const video = ref<HTMLVideoElement | null>(null);
useCastPlayback(
	video,
	(s) => s.mediaClass === "video" && s.widgetId === instance.value.id,
);

const mine = computed(() =>
	cast.value && cast.value.widgetId === instance.value.id ? cast.value : null,
);
/** Only a length the player knows can be seeked: a live stream has none. */
const duration = computed(() => mine.value?.reported.durationSec ?? 0);
// The hub's Media volume (ADR-036); the panel may go above the cap a sender is held to.
const media = useMediaVolume();
const playing = computed(() => mine.value?.desired === "playing");
watch(
	() => mine.value?.mediaClass === "video" && playing.value,
	(holds) => {
		if (holds !== instance.value.holds) setHold(holds);
	},
	{ immediate: true },
);
</script>

<template>
	<div class="cast" data-cast-widget>
		<div class="cast__stage">
			<video
				v-if="mine?.mediaClass === 'video'"
				ref="video"
				class="cast__media"
				playsinline
			/>
			<img
				v-else-if="mine?.mediaClass === 'image'"
				class="cast__media"
				:src="mine.url"
				:alt="mine.title ?? ''"
			/>
		</div>
		<div
			v-if="mine?.mediaClass === 'video' && duration > 0"
			class="cast__seek"
			data-cast-seek
		>
			<SeekBar
				:position="mine.reported.positionSec"
				:duration="duration"
				seekable
				times
				@seek="invoke('cast.media', { action: 'seek', seconds: $event })"
			/>
		</div>
		<div v-if="mine" class="cast__bar">
			<div class="cast__text">
				<strong v-if="mine.title">{{ mine.title }}</strong>
				<span>{{ t("widgets.castView.from", { sender: mine.sender }) }}</span>
				<span v-if="mine.error" class="cast__error">{{
					t("widgets.castView.error", { sender: mine.sender })
				}}</span>
				<span v-else-if="mine.pauseReason === 'doorbell'">{{
					t("widgets.castView.pausedDoorbell")
				}}</span>
			</div>
			<SkyButton
				v-if="mine.mediaClass === 'video'"
				:icon="playing ? 'pause' : 'play'"
				:label="
					playing ? t('widgets.castView.pause') : t('widgets.castView.play')
				"
				@click="invoke('cast.media', { action: playing ? 'pause' : 'play' })"
			/>
			<MediaMuteButton
				v-if="mine.mediaClass === 'video' && (playing || mine.muted)"
				:muted="mine.muted"
			/>
			<input
				v-if="mine.mediaClass === 'video'"
				class="cast__volume"
				type="range"
				min="0"
				max="100"
				:value="media.level.value"
				:aria-label="t('widgets.castView.volume')"
				data-cast-volume
				@input="media.onInput"
			/>
			<SkyButton
				icon="stop"
				:label="t('widgets.castView.stop')"
				@click="invoke('cast.media', { action: 'stop' })"
			/>
		</div>
	</div>
</template>

<style scoped>
.cast {
	display: flex;
	flex-direction: column;
	block-size: 100%;
	background: #000;
	color: #fff;
}
.cast__stage {
	flex: 1;
	min-block-size: 0;
	display: grid;
	place-items: center;
}
.cast__media {
	max-inline-size: 100%;
	max-block-size: 100%;
	object-fit: contain;
}
.cast__bar {
	display: flex;
	align-items: center;
	gap: var(--sky-space-2);
	padding: var(--sky-space-2);
	background: var(--sky-surface);
	color: var(--sky-text);
}
.cast__seek {
	padding-inline: var(--sky-space-2);
	background: var(--sky-surface);
	color: var(--sky-text);
}
.cast__volume {
	inline-size: 10rem;
	block-size: var(--sky-hit-min);
}
.cast__text {
	flex: 1;
	display: flex;
	flex-direction: column;
	min-inline-size: 0;
}
.cast__error {
	color: var(--sky-danger);
}
</style>
