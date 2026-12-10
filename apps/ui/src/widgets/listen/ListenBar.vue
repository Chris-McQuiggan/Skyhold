<script setup lang="ts">
/**
 * The Listen widget's player bar (D7): the hub player's item from this library, at the bottom
 * within reach. The item is on top; the progress and the main buttons share the line below: skip
 * back and forward (Settings › Media lengths) and play or pause. Previous and next chapter, the
 * speed and the item's history are behind More, laid over the bar.
 */
import type { HubItem, HubPlayerState } from "@skyhold/core";
import { SkyButton, SkyDialog } from "@skyhold/ui-kit";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useSettings } from "../../settings";
import SeekBar from "../music/SeekBar.vue";
import { chapterAt, RATES } from "./model";
import { useDuration, useHubControl } from "./useListen";

const props = defineProps<{
	/** The hub player, and its item from this library. */
	current: { h: HubPlayerState; item: HubItem };
	/** Where the item is, in seconds, moving on while it plays. */
	position: number;
	/** Its provider keeps the item's listening history. */
	canHistory: boolean;
}>();
defineEmits<{ history: [] }>();

const { t, locale } = useI18n();
const settings = useSettings();
const duration = useDuration();
const control = useHubControl();

const playing = computed(() => props.current.h.desired === "playing");
const cannotPlay = computed(
	() =>
		props.current.h.reason === "cannot-play" && !!props.current.item.unplayable,
);
const skipBack = computed(() => settings.value.skipBackSec ?? 10);
const skipForward = computed(() => settings.value.skipForwardSec ?? 30);
function skip(seconds: number) {
	const max = props.current.item.durationSec ?? Number.MAX_SAFE_INTEGER;
	void control("media.seek", {
		seconds: Math.min(max, Math.max(0, Math.floor(props.position + seconds))),
		relative: seconds,
	});
}
const chapter = computed(() =>
	chapterAt(props.current.item.chapters, props.position),
);
/** The bar is the chapter, when there are chapters; the whole item otherwise. */
const span = computed(() => {
	const c = chapter.value?.chapter;
	if (c) return { start: c.startSec, length: c.endSec - c.startSec };
	return { start: 0, length: props.current.item.durationSec ?? 0 };
});
const bookFraction = computed(() => {
	const d = props.current.item.durationSec;
	return d ? Math.min(1, props.position / d) : 0;
});

/** The less used controls, laid over the bar; a press elsewhere hides them. */
const moreOpen = ref(false);
const morePanel = ref<HTMLElement | null>(null);
const outsideMore = (e: PointerEvent) => {
	if (morePanel.value && !morePanel.value.contains(e.target as Node))
		moreOpen.value = false;
};
watch(moreOpen, (on) => {
	if (on) document.addEventListener("pointerdown", outsideMore, true);
	else document.removeEventListener("pointerdown", outsideMore, true);
});
onBeforeUnmount(() =>
	document.removeEventListener("pointerdown", outsideMore, true),
);

const choosingRate = ref(false);
const rateLabel = (rate: number) =>
	t("widgets.listenView.rate", {
		rate: new Intl.NumberFormat(locale.value, {
			maximumFractionDigits: 2,
		}).format(rate),
	});
function setRate(rate: number) {
	choosingRate.value = false;
	void control("media.rate", { rate });
}
</script>

<template>
	<div class="listen__bar" data-listen-bar>
		<div class="listen__bar-top">
			<img
				v-if="current.item.artworkUrl"
				class="listen__bar-art"
				:src="current.item.artworkUrl"
				alt=""
			/>
			<div class="listen__bar-text">
				<strong>{{
					current.item.owner
						? t("widgets.listenView.titleOwner", {
								title: current.item.title,
								owner: current.item.owner,
							})
						: current.item.title
				}}</strong>
				<small v-if="cannotPlay" class="listen__muted">{{
					t("widgets.listenView.cannotPlay")
				}}</small>
				<small v-else-if="chapter" class="listen__muted">{{
					t("widgets.listenView.chapterLeft", {
						chapter: chapter.chapter.title,
						time: duration(chapter.chapter.endSec - position),
					})
				}}</small>
			</div>
		</div>
		<div class="listen__bar-seek">
			<SeekBar
				v-if="span.length > 0"
				:position="position - span.start"
				:duration="span.length"
				:seekable="!cannotPlay"
				times
				compact
				@seek="(s) => control('media.seek', { seconds: span.start + s })"
			/>
			<div
				v-if="chapter"
				class="listen__book"
				role="progressbar"
				:aria-label="t('widgets.listenView.bookProgress')"
				:aria-valuenow="Math.round(bookFraction * 100)"
				aria-valuemin="0"
				aria-valuemax="100"
			>
				<span :style="{ inlineSize: `${bookFraction * 100}%` }" />
			</div>
		</div>
		<div class="listen__controls">
			<SkyButton
				icon="skipBack"
				icon-only
				:label="t('widgets.media.skipBack', { seconds: skipBack })"
				data-skip="back"
				@click="skip(-skipBack)"
			/>
			<SkyButton
				variant="shared"
				icon-only
				round
				:icon="playing ? 'pause' : 'play'"
				:label="
					playing ? t('widgets.listenView.pause') : t('widgets.listenView.play')
				"
				:disabled="cannotPlay"
				@click="control(playing ? 'media.pause' : 'media.play')"
			/>
			<SkyButton
				icon="skipForward"
				icon-only
				:label="t('widgets.media.skipForward', { seconds: skipForward })"
				data-skip="forward"
				@click="skip(skipForward)"
			/>
			<SkyButton
				icon="moreHorizontal"
				icon-only
				:label="t('widgets.listenView.moreControls')"
				:aria-expanded="moreOpen"
				data-listen-more
				@click.stop="moreOpen = !moreOpen"
			/>
		</div>
		<div
			v-if="moreOpen"
			ref="morePanel"
			class="listen__more-panel"
			data-listen-more-panel
			@click.stop
		>
			<SkyButton
				icon="previous"
				icon-only
				:label="t('widgets.listenView.previousChapter')"
				:disabled="!current.item.chapters?.length"
				@click="control('media.previous')"
			/>
			<SkyButton
				icon="next"
				icon-only
				:label="t('widgets.listenView.nextChapter')"
				:disabled="!current.item.chapters?.length"
				@click="control('media.next')"
			/>
			<SkyButton
				:label="rateLabel(current.item.rate)"
				data-rate
				@click="
					moreOpen = false;
					choosingRate = true;
				"
			/>
			<SkyButton
				v-if="canHistory"
				icon="history"
				icon-only
				:label="t('widgets.listenView.history.title')"
				data-bar-history
				@click="
					moreOpen = false;
					$emit('history');
				"
			/>
			<SkyButton
				class="listen__more-close"
				icon-only
				icon="close"
				:label="t('common.close')"
				@click.stop="moreOpen = false"
			/>
		</div>
	</div>
	<SkyDialog
		:open="choosingRate"
		:title="t('widgets.listenView.speed')"
		@close="choosingRate = false"
	>
		<div class="listen__rates">
			<SkyButton
				v-for="r in RATES"
				:key="r"
				:label="rateLabel(r)"
				:pressed="current.item.rate === r"
				@click="setRate(r)"
			/>
		</div>
	</SkyDialog>
</template>

<style scoped>
.listen__bar {
	position: relative;
	display: grid;
	grid-template:
		"top top" auto
		"seek controls" auto / minmax(0, 1fr) auto;
	align-items: center;
	gap: var(--sky-space-1) var(--sky-space-2);
	padding: var(--sky-space-1);
	border-radius: var(--sky-radius-m);
	background: var(--sky-surface-muted);
}
.listen__bar-top {
	grid-area: top;
	display: flex;
	align-items: center;
	gap: var(--sky-space-1);
}
.listen__bar-art {
	inline-size: 48px;
	block-size: 48px;
	border-radius: var(--sky-radius-s);
	object-fit: cover;
}
.listen__bar-text {
	display: flex;
	flex: 1;
	flex-direction: column;
	min-inline-size: 0;
	font-size: var(--sky-text-body);
}
.listen__muted {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
.listen__book {
	block-size: 4px;
	border-radius: 2px;
	background: var(--sky-border);
}
.listen__book span {
	display: block;
	block-size: 100%;
	border-radius: 2px;
	background: var(--sky-text-muted);
}
.listen__bar-seek {
	grid-area: seek;
	display: flex;
	flex-direction: column;
	gap: 2px;
	min-inline-size: 0;
}
.listen__controls {
	grid-area: controls;
	display: flex;
	align-items: center;
	gap: var(--sky-space-1);
}
/* Too narrow for the progress beside the buttons: each has a line. The widget is the container. */
@container listen (inline-size < 460px) {
	.listen__bar {
		grid-template:
			"top" auto
			"seek" auto
			"controls" auto / minmax(0, 1fr);
	}
	.listen__controls {
		justify-content: center;
	}
}
/* Over the whole bar, so it fits however narrow the bar is. */
.listen__more-panel {
	position: absolute;
	inset: 0;
	z-index: 1;
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	align-content: center;
	justify-content: center;
	gap: var(--sky-space-1);
	padding: var(--sky-space-1);
	border-radius: inherit;
	background: var(--sky-surface-muted);
}
.listen__more-close {
	margin-inline-start: auto;
}
.listen__rates {
	display: grid;
	grid-template-columns: repeat(3, 1fr);
	gap: var(--sky-hit-gap);
}
</style>
