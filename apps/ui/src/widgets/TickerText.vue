<script setup lang="ts">
/**
 * One line of text that, when it does not fit, moves along to its end and back, resting at each.
 * Where motion is reduced it wraps instead, so nothing is ever cut short. It rests on a page
 * turned away (`inert`).
 */
import { onBeforeUnmount, onMounted, onUpdated, ref } from "vue";

defineProps<{ text: string }>();

/** Canvas px per second: slow enough to read from across the room. */
const SPEED = 40;
/** The part of each pass spent moving; the rest is resting at the ends (see the keyframes). */
const MOVING = 0.6;

const box = ref<HTMLElement | null>(null);
const inner = ref<HTMLElement | null>(null);
const over = ref(0);
let observer: ResizeObserver | undefined;
const measure = () => {
	const by =
		box.value && inner.value
			? Math.ceil(inner.value.offsetWidth - box.value.clientWidth)
			: 0;
	over.value = by > 1 ? by : 0;
};
onMounted(() => {
	measure();
	if (typeof ResizeObserver === "undefined") return;
	observer = new ResizeObserver(measure);
	for (const el of [box.value, inner.value]) if (el) observer.observe(el);
});
onUpdated(measure);
onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
	<span ref="box" class="ticker" :class="{ 'ticker--moves': over > 0 }">
		<span
			ref="inner"
			class="ticker__text"
			:style="
				over
					? {
							'--over': `${over}px`,
							animationDuration: `${Math.max(3, over / SPEED / MOVING)}s`,
						}
					: undefined
			"
			>{{ text }}</span
		>
	</span>
</template>

<style scoped>
.ticker {
	--dir: -1;
	display: block;
	min-inline-size: 0;
	overflow: hidden;
	white-space: nowrap;
}
:global([dir="rtl"] .ticker) {
	--dir: 1;
}
.ticker__text {
	display: inline-block;
}
.ticker--moves .ticker__text {
	animation: ticker linear infinite alternate;
}
:global([inert] .ticker--moves .ticker__text) {
	animation-play-state: paused;
}
@keyframes ticker {
	0%,
	20% {
		transform: none;
	}
	80%,
	100% {
		transform: translateX(calc(var(--dir) * var(--over)));
	}
}
:global([data-motion="reduced"] .ticker) {
	white-space: normal;
}
:global([data-motion="reduced"] .ticker--moves .ticker__text) {
	animation: none;
}
@media (prefers-reduced-motion: reduce) {
	.ticker {
		white-space: normal;
	}
	.ticker--moves .ticker__text {
		animation: none;
	}
}
</style>
