<script lang="ts">
import type { InjectionKey } from "vue";

/** Accessible names for the scroll controls, provided once by the app in its language. */
export interface ScrollLabels {
	up: string;
	down: string;
}
export const FH_SCROLL_LABELS: InjectionKey<() => ScrollLabels> =
	Symbol("sky-scroll-labels");
</script>

<script setup lang="ts">
/**
 * The one way content scrolls vertically (ADR-024). Dragging is the expected way to scroll;
 * there is no scrollbar. Where there is more content, that edge fades and a small up or down
 * control shows over it, only in a direction that can scroll, so scrolling is never a hidden
 * gesture (design 8). Each control has a full-size hit target, drawn as a small chip.
 *
 * Put the content's own layout (grid, gaps, padding) on an element in the slot; size this
 * component as the scrolling box (for example `flex: 1; min-block-size: 0`).
 */
import { inject, onBeforeUnmount, onMounted, ref } from "vue";
import SkyIcon from "./SkyIcon.vue";

const emit = defineEmits<{ scroll: [] }>();
const labels = inject(FH_SCROLL_LABELS, null);
const viewport = ref<HTMLElement | null>(null);
const canUp = ref(false);
const canDown = ref(false);
let resize: ResizeObserver | undefined;
let children: MutationObserver | undefined;

function measure() {
	const el = viewport.value;
	canUp.value = !!el && el.scrollTop > 1;
	canDown.value = !!el && el.scrollTop + el.clientHeight < el.scrollHeight - 1;
}
function observe() {
	const el = viewport.value;
	if (!el || !resize) return measure();
	resize.disconnect();
	resize.observe(el);
	for (const child of el.children) resize.observe(child);
	measure();
}
function onScroll() {
	measure();
	emit("scroll");
}
function scrollBy(direction: 1 | -1) {
	const el = viewport.value;
	el?.scrollBy({ top: direction * el.clientHeight * 0.8, behavior: "smooth" });
}

onMounted(() => {
	if (typeof ResizeObserver !== "undefined")
		resize = new ResizeObserver(measure);
	// Slot content comes and goes with the data; observe whatever is there now.
	if (typeof MutationObserver !== "undefined" && viewport.value) {
		children = new MutationObserver(observe);
		children.observe(viewport.value, { childList: true });
	}
	observe();
});
onBeforeUnmount(() => {
	resize?.disconnect();
	children?.disconnect();
});

/** The scrolling element, for scrolling to a place (`scrollTop`) and measuring. */
defineExpose({ viewport, measure });
</script>

<template>
	<div class="sky-scroll">
		<div
			ref="viewport"
			class="sky-scroll__viewport"
			:class="{
				'sky-scroll__viewport--more-up': canUp,
				'sky-scroll__viewport--more-down': canDown,
			}"
			@scroll.passive="onScroll"
		>
			<slot />
		</div>
		<button
			v-if="canUp"
			type="button"
			class="sky-scroll__nudge sky-scroll__nudge--up"
			:aria-label="labels?.().up"
			:aria-hidden="labels ? undefined : 'true'"
			:tabindex="labels ? undefined : -1"
			data-scroll-up
			@click.stop="scrollBy(-1)"
		>
			<span class="sky-scroll__chip"
				><SkyIcon name="chevronUp" :size="24"
			/></span>
		</button>
		<button
			v-if="canDown"
			type="button"
			class="sky-scroll__nudge sky-scroll__nudge--down"
			:aria-label="labels?.().down"
			:aria-hidden="labels ? undefined : 'true'"
			:tabindex="labels ? undefined : -1"
			data-scroll-down
			@click.stop="scrollBy(1)"
		>
			<span class="sky-scroll__chip"
				><SkyIcon name="chevronDown" :size="24"
			/></span>
		</button>
	</div>
</template>

<style scoped>
.sky-scroll {
	position: relative;
	display: flex;
	flex-direction: column;
	min-block-size: 0;
	min-inline-size: 0;
}
.sky-scroll__viewport {
	--fade-up: 0px;
	--fade-down: 0px;
	flex: 1;
	min-block-size: 0;
	overflow-x: hidden;
	overflow-y: auto;
	overscroll-behavior: contain;
	scrollbar-width: none;
	mask-image: linear-gradient(
		to bottom,
		transparent,
		black var(--fade-up),
		black calc(100% - var(--fade-down)),
		transparent
	);
}
.sky-scroll__viewport::-webkit-scrollbar {
	display: none;
}
.sky-scroll__viewport--more-up {
	--fade-up: 48px;
}
.sky-scroll__viewport--more-down {
	--fade-down: 48px;
}
.sky-scroll__nudge {
	position: absolute;
	inset-inline: 0;
	margin-inline: auto;
	display: flex;
	justify-content: center;
	inline-size: calc(var(--sky-hit-min) * 1.5);
	max-inline-size: 100%;
	block-size: var(--sky-hit-min);
	padding: 0;
	border: 0;
	background: none;
	color: var(--sky-text);
	cursor: pointer;
	touch-action: manipulation;
}
.sky-scroll__nudge--up {
	inset-block-start: 0;
	align-items: flex-start;
}
.sky-scroll__nudge--down {
	inset-block-end: 0;
	align-items: flex-end;
}
.sky-scroll__chip {
	display: grid;
	place-items: center;
	margin-block: var(--sky-space-1);
	inline-size: 44px;
	block-size: 28px;
	border-radius: 999px;
	background: color-mix(in srgb, var(--sky-surface-muted) 85%, transparent);
	box-shadow: var(--sky-elevation-1);
}
.sky-scroll__nudge:focus-visible {
	outline: none;
}
.sky-scroll__nudge:focus-visible .sky-scroll__chip {
	outline: 4px solid var(--sky-focus);
	outline-offset: 2px;
}
</style>
