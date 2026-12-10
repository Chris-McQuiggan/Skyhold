<script setup lang="ts">
/**
 * Wipe mode (design 7.3): above everything, swallows all input and dims the picture until the
 * countdown ends. A cloth registers like fingers, so finishing early needs something a cloth
 * cannot do: two fingers held for 2 seconds on the labelled control in the shared zone. A
 * visible +30 s extends the countdown.
 */
import { SkyButton } from "@skyhold/ui-kit";
import { computed, onBeforeUnmount, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../bridge/useCore";
import { useNow } from "../time";

const HOLD_MS = 2_000;
const { t } = useI18n();
const invoke = useInvoke();
const now = useNow();
const display = useCoreState<{ wipe?: { until: number } | null } | null>(
	"display",
	null,
);
const wipe = computed(() => display.value?.wipe ?? null);
const left = computed(() =>
	wipe.value
		? Math.max(
				0,
				Math.round((wipe.value.until - now.value.epochMilliseconds) / 1000),
			)
		: 0,
);

/** Pointers resting on the finish control. */
const down = ref(new Set<number>());
const holding = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
function update() {
	const two = down.value.size >= 2;
	if (two && !holding.value) {
		holding.value = true;
		timer = setTimeout(() => void invoke("wipe.end", {}), HOLD_MS);
	} else if (!two && holding.value) {
		holding.value = false;
		clearTimeout(timer);
	}
}
function press(e: PointerEvent) {
	down.value = new Set(down.value).add(e.pointerId);
	update();
}
function release(e: PointerEvent) {
	const next = new Set(down.value);
	next.delete(e.pointerId);
	down.value = next;
	update();
}
onBeforeUnmount(() => clearTimeout(timer));

/**
 * The overlay covers the layout, so touches land on it; anything not on its two controls stops
 * here.
 */
const swallow = (e: Event) => {
	e.preventDefault();
	e.stopPropagation();
};
</script>

<template>
	<div
		v-if="wipe"
		class="wipe"
		data-covers-web
		role="dialog"
		aria-modal="true"
		:aria-label="t('common.wipe.title')"
		@pointerdown="swallow"
		@pointerup="swallow"
		@click="swallow"
		@contextmenu.prevent
	>
		<p class="wipe__title">{{ t("common.wipe.title") }}</p>
		<p class="wipe__count" aria-live="polite">
			{{ t("common.wipe.left", { seconds: left }) }}
		</p>
		<div class="wipe__controls">
			<SkyButton
				variant="secondary"
				size="large"
				:label="t('common.wipe.more')"
				@pointerdown.stop
				@pointerup.stop
				@click.stop="invoke('wipe.extend', {})"
			/>
			<div
				class="wipe__finish"
				:class="{ 'wipe__finish--holding': holding }"
				role="button"
				:aria-label="t('common.wipe.finish')"
				@pointerdown.stop="press"
				@pointerup.stop="release"
				@pointercancel.stop="release"
				@pointerleave="release"
			>
				{{ t("common.wipe.finish") }}
			</div>
		</div>
	</div>
</template>

<style scoped>
.wipe {
	position: absolute;
	inset: 0;
	z-index: 1000;
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: flex-end;
	gap: var(--sky-space-3);
	padding-block-end: 220px;
	background: rgb(0 0 0 / 0.82);
	color: #fff;
	touch-action: none;
}
.wipe__title {
	margin: 0;
	font-size: var(--sky-text-title);
}
.wipe__count {
	margin: 0;
	font-size: var(--sky-text-heading);
}
.wipe__controls {
	display: flex;
	align-items: center;
	gap: var(--sky-space-4);
}
.wipe__finish {
	display: flex;
	align-items: center;
	justify-content: center;
	inline-size: 420px;
	block-size: 160px;
	border: 4px dashed rgb(255 255 255 / 0.7);
	border-radius: var(--sky-radius-l);
	font-size: var(--sky-text-large);
	text-align: center;
	touch-action: none;
}
.wipe__finish--holding {
	border-style: solid;
	background: rgb(255 255 255 / 0.2);
	transition: background var(--sky-motion-medium);
}
</style>
