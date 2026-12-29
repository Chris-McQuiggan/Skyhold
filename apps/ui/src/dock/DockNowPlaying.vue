<script setup lang="ts">
/**
 * Now playing in the dock (design 4.3, ADR-021 D4): shown when the layout does not show the
 * now-playing element within reach. Artwork (or the music icon), title, the player and progress,
 * with previous, play or pause and next on the effective player. Previous and next show when
 * its source can go there. Tapping the text opens the app that is playing (`useMediaApp`).
 *
 * Given `web` instead, it shows a web widget's media (ADR-033): its title, the app,
 * and its controls by id (`web.media`).
 *
 * Given `hub` (the hub player, ADR-030) or `cast` (an audio cast, `cast.media`), it controls the
 * hub's own media. A cast opens the app of the provider streaming it, or nothing when it comes
 * from elsewhere; with that provider's queue behind it, it is skipped there, for every speaker
 * that plays it (ADR-021).
 *
 * For the hub's own sound (the hub player, a cast, a web widget) the speaker button shows the
 * Media volume slider (ADR-036), with a mute while it plays. Muted, the button turns the sound on
 * again. A speaker elsewhere keeps its own volume in the Music app.
 */
import type {
	CastSession,
	HubItem,
	HubPlayerState,
	NowPlaying,
	WebNowPlaying,
} from "@skyhold/core";
import { SkyIcon, SkySlider } from "@skyhold/ui-kit";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useInvoke } from "../bridge/useCore";
import MediaMuteButton from "../MediaMuteButton.vue";
import { useMediaVolume } from "../mediaVolume";
import { useSettings } from "../settings";
import { useNow } from "../time";
import { useCastControls } from "../widgets/cast/useCastControls";
import { useMediaApp } from "../widgets/music/useMediaApp";
import { clock, livePosition } from "../widgets/music/usePlayers";

const props = defineProps<{
	playing?: NowPlaying;
	web?: WebNowPlaying;
	cast?: CastSession;
	hub?: { h: HubPlayerState; item: HubItem; positionSec: number };
}>();
const { t } = useI18n();
const settings = useSettings();
/** A book or episode is skipped within, where music goes to another track (ADR-030). */
const spoken = computed(
	() => !props.web && !props.cast && props.hub?.item.spoken === true,
);
const skipBack = computed(() => settings.value.skipBackSec ?? 10);
const skipForward = computed(() => settings.value.skipForwardSec ?? 30);
const skip = (seconds: number) => {
	const h = props.hub;
	if (!h) return;
	const to = Math.max(0, h.positionSec + seconds);
	return invoke("media.seek", {
		player: "hub",
		seconds: h.item.durationSec ? Math.min(to, h.item.durationSec) : to,
		relative: seconds,
	});
};
const invoke = useInvoke();
const now = useNow();
const castControls = useCastControls(() => props.cast);
/** Send a button's action to what is shown, whatever else plays or is paused. */
function control(action: "play" | "pause" | "next" | "previous") {
	if (props.web)
		return invoke("web.media", { widgetId: props.web.widgetId, action });
	if (props.cast) return castControls.control(action);
	return invoke(`media.${action}`, {
		player: props.hub ? "hub" : props.playing?.player,
	});
}
const state = computed(
	() =>
		props.web?.state ??
		props.cast?.desired ??
		props.hub?.h.desired ??
		props.playing?.state,
);
const toggle = () => control(state.value === "playing" ? "pause" : "play");
/** Take what is paused out of Now playing; its app still has its place. */
const clear = () =>
	invoke("media.clear", {
		source: props.web
			? "web"
			: props.cast
				? "cast"
				: props.hub
					? "hub"
					: "player",
	});
const can = (side: "next" | "previous") => {
	if (props.web) return props.web[side] === true;
	if (props.cast) return castControls.can(side);
	if (props.hub) return !props.hub.item.spoken;
	return !!props.playing && props.playing.controls?.[side] !== false;
};
const position = computed(() =>
	props.cast
		? null
		: props.hub
			? props.hub.positionSec
			: props.playing
				? livePosition(props.playing, now)
				: null,
);
const duration = computed(() =>
	props.cast
		? undefined
		: (props.hub?.item.durationSec ?? props.playing?.item?.durationSec),
);
const progress = computed(() =>
	duration.value && position.value !== null
		? Math.min(1, position.value / duration.value)
		: null,
);
const artwork = computed(() =>
	props.cast
		? props.cast.artworkUrl
		: (props.hub?.item.artworkUrl ?? props.playing?.item?.artwork?.small),
);
const artBroken = ref(false);
watch(artwork, () => (artBroken.value = false));
const title = computed(() => {
	const item = props.hub?.item;
	if (item?.owner)
		return t("widgets.listenView.titleOwner", {
			title: item.title,
			owner: item.owner,
		});
	if (props.cast) return props.cast.title ?? t("widgets.media.nothing");
	return (
		props.web?.title ??
		item?.title ??
		props.playing?.item?.title ??
		t("widgets.media.nothing")
	);
});
const detail = computed(() =>
	props.cast
		? t("widgets.castView.from", { sender: props.cast.sender })
		: props.hub
			? t("widgets.media.thisHub")
			: (props.web?.name ?? props.playing?.name),
);
/** The hub's own sound has the Media volume; a speaker elsewhere has its own. */
const hubSound = computed(() => !!(props.web || props.cast || props.hub));
const mediaVolume = useMediaVolume();
const { muted } = mediaVolume;
const volumeOpen = ref(false);
/** One touch ends a mute; otherwise it shows the slider, or puts it away. */
function volume() {
	if (muted.value) void mediaVolume.mute(false);
	else volumeOpen.value = !volumeOpen.value;
}
const root = ref<HTMLElement | null>(null);
/** A press anywhere else closes the slider. */
const outside = (e: PointerEvent) => {
	if (root.value && !root.value.contains(e.target as Node))
		volumeOpen.value = false;
};
watch(volumeOpen, (open) => {
	if (open) document.addEventListener("pointerdown", outside, true);
	else document.removeEventListener("pointerdown", outside, true);
});
watch(hubSound, (h) => {
	if (!h) volumeOpen.value = false;
});
onBeforeUnmount(() =>
	document.removeEventListener("pointerdown", outside, true),
);
const { appForWeb, appForHub, appForPlayer, appForCast, openApp } =
	useMediaApp();
/** The app playing it, which the text opens. */
const app = computed(() =>
	props.web
		? appForWeb(props.web)
		: props.hub
			? appForHub(props.hub.item)
			: props.cast
				? appForCast()
				: props.playing
					? appForPlayer(props.playing)
					: null,
);
</script>

<template>
	<div ref="root" class="dock-np" data-dock="now-playing">
		<component
			:is="app ? 'button' : 'div'"
			:type="app ? 'button' : undefined"
			class="dock-np__open"
			:aria-label="
				app ? t('widgets.webNow.open', { app: app.name }) : undefined
			"
			@click="app && openApp(app)"
		>
			<span v-if="web" class="dock-np__art dock-np__art--none"
				><SkyIcon :name="web.icon" :size="32"
			/></span>
			<img
				v-else-if="artwork && !artBroken"
				class="dock-np__art"
				:src="artwork"
				alt=""
				@error="artBroken = true"
			/>
			<span v-else class="dock-np__art dock-np__art--none"
				><SkyIcon name="music" :size="32"
			/></span>
			<span class="dock-np__text">
				<span class="dock-np__title">{{ title }}</span>
				<small class="dock-np__muted">
					<template v-if="position !== null && duration"
						>{{ clock(position) }} / {{ clock(duration) }} ·
					</template>
					{{ detail }}
				</small>
				<span v-if="progress !== null" class="dock-np__bar" aria-hidden="true"
					><span :style="{ inlineSize: `${progress * 100}%` }"
				/></span>
			</span>
		</component>
		<button
			v-if="spoken"
			type="button"
			class="dock-np__control"
			:aria-label="t('widgets.media.skipBack', { seconds: skipBack })"
			data-dock-skip="back"
			@click="skip(-skipBack)"
		>
			<SkyIcon name="skipBack" />
		</button>
		<button
			v-if="can('previous')"
			type="button"
			class="dock-np__control"
			:aria-label="t('widgets.media.previous')"
			data-dock-previous
			@click="control('previous')"
		>
			<SkyIcon name="previous" />
		</button>
		<button
			type="button"
			class="dock-np__control dock-np__control--main"
			:aria-label="
				state === 'playing' ? t('widgets.media.pause') : t('widgets.media.play')
			"
			@click="toggle"
		>
			<SkyIcon :name="state === 'playing' ? 'pause' : 'play'" />
		</button>
		<button
			v-if="spoken"
			type="button"
			class="dock-np__control"
			:aria-label="t('widgets.media.skipForward', { seconds: skipForward })"
			data-dock-skip="forward"
			@click="skip(skipForward)"
		>
			<SkyIcon name="skipForward" />
		</button>
		<button
			v-if="can('next')"
			type="button"
			class="dock-np__control"
			:aria-label="t('widgets.media.next')"
			data-dock-next
			@click="control('next')"
		>
			<SkyIcon name="next" />
		</button>
		<button
			v-if="hubSound"
			type="button"
			class="dock-np__control"
			:aria-label="
				muted ? t('widgets.media.unmute') : t('settings.audioOutput.media')
			"
			:aria-expanded="muted ? undefined : volumeOpen"
			data-dock-volume
			@click="volume"
		>
			<SkyIcon :name="muted ? 'speakerOff' : 'speaker'" />
		</button>
		<div v-if="volumeOpen" class="dock-np__volume" data-dock-volume-panel>
			<MediaMuteButton
				v-if="muted || state === 'playing'"
				:muted="muted"
				@mute="volumeOpen = false"
			/>
			<SkySlider
				class="dock-np__slider"
				:value="mediaVolume.level.value"
				:label="t('settings.audioOutput.media')"
				:format="(value) => t('settings.audioOutput.percent', { value })"
				@change="(value) => void mediaVolume.set(value)"
			/>
		</div>
		<!-- Clear is offered only while paused, but keeps its place, so nothing moves. -->
		<button
			type="button"
			class="dock-np__control"
			:class="{ 'dock-np__control--idle': state === 'playing' }"
			:disabled="state === 'playing'"
			:aria-hidden="state === 'playing' || undefined"
			:aria-label="t('widgets.media.clear')"
			data-now-playing-clear
			@click="clear"
		>
			<SkyIcon name="close" />
		</button>
	</div>
</template>

<style scoped>
.dock-np__control--idle {
	visibility: hidden;
}
/* Not positioned: the Media slider is placed against the dock itself, above it, because the
   dock's row clips what overflows it. */
.dock-np {
	display: flex;
	flex: 1 1 520px;
	align-items: stretch;
	gap: 4px;
	min-inline-size: 0;
	max-inline-size: 640px;
	/* At the end of the row, whether or not timers are beside it. */
	margin-inline-start: auto;
	border-radius: var(--sky-radius-m);
	background: var(--sky-dock-item);
	color: var(--sky-dock-text);
}
.dock-np > button {
	border: 0;
	background: none;
	color: inherit;
	font: inherit;
	cursor: pointer;
	touch-action: manipulation;
}
.dock-np__open {
	display: flex;
	flex: 1;
	align-items: center;
	gap: var(--sky-space-1);
	min-inline-size: 0;
	padding: 4px;
	text-align: start;
}
.dock-np__art {
	flex: none;
	inline-size: 56px;
	block-size: 56px;
	border-radius: var(--sky-radius-s);
	object-fit: cover;
}
.dock-np__art--none {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	background: var(--sky-dock-bg);
}
.dock-np__text {
	display: flex;
	flex: 1;
	flex-direction: column;
	gap: 2px;
	min-inline-size: 0;
}
.dock-np__title,
.dock-np__muted {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.dock-np__title {
	font-size: var(--sky-text-small);
	font-weight: var(--sky-weight-medium);
}
.dock-np__muted {
	opacity: 0.75;
	font-size: 15px;
	font-variant-numeric: tabular-nums;
}
.dock-np__bar {
	display: block;
	block-size: 4px;
	border-radius: 2px;
	background: var(--sky-dock-bg);
	overflow: hidden;
}
.dock-np__bar span {
	display: block;
	block-size: 100%;
	background: var(--sky-shared);
}
.dock-np__control {
	display: inline-flex;
	flex: none;
	align-items: center;
	justify-content: center;
	inline-size: var(--sky-hit-min);
	border-radius: var(--sky-radius-m);
}
.dock-np__volume {
	position: absolute;
	inset-inline: var(--sky-space-3);
	inset-block-end: calc(100% + var(--sky-space-1));
	z-index: 1;
	display: flex;
	align-items: center;
	gap: var(--sky-space-2);
	padding: var(--sky-space-2);
	border-radius: var(--sky-radius-m);
	/* A surface of the panel, not the dock's own dark: the slider's text is for one. */
	background: var(--sky-surface);
	color: var(--sky-text);
	box-shadow: var(--sky-elevation-2);
}
.dock-np__slider {
	flex: 1;
	min-inline-size: 0;
}
/* Play and pause is round, as everywhere media plays. */
.dock-np__control--main {
	align-self: center;
	block-size: var(--sky-hit-min);
	border-radius: 50%;
	background: var(--sky-shared) !important;
	color: var(--sky-shared-text) !important;
}
</style>
