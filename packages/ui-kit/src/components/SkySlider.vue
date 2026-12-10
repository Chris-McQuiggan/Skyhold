<script setup lang="ts">
/**
 * A wide slider for a finger. It follows the finger and emits `change` once on release, then
 * keeps that value until the reported one changes (or two seconds pass), so it does not jump
 * back while the change is carried out. `stops` draws a gradient track instead of a filled one.
 */
import { computed, onBeforeUnmount, ref, watch } from "vue";

const props = withDefaults(
	defineProps<{
		value: number;
		label: string;
		/** How the value reads, for the shown number and assistive technology. */
		format?: (value: number) => string;
		min?: number;
		max?: number;
		step?: number;
		disabled?: boolean;
		/** CSS colours from the lowest value to the highest. */
		stops?: string[];
		/** Fill colour; the shared accent by default. */
		color?: string;
	}>(),
	{ min: 0, max: 100, step: 1, format: String },
);
const emit = defineEmits<{ change: [value: number] }>();

const held = ref<number | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;
let dragging = false;
const shown = computed(() =>
	Math.min(props.max, Math.max(props.min, held.value ?? props.value)),
);
const fraction = computed(() =>
	props.max > props.min
		? (shown.value - props.min) / (props.max - props.min)
		: 0,
);
const numberOf = (e: Event) => Number((e.target as HTMLInputElement).value);

function input(e: Event) {
	clearTimeout(timer);
	dragging = true;
	held.value = numberOf(e);
}
function change(e: Event) {
	dragging = false;
	held.value = numberOf(e);
	emit("change", held.value);
	clearTimeout(timer);
	timer = setTimeout(() => (held.value = null), 2000);
}
watch(
	() => props.value,
	() => {
		if (dragging) return;
		clearTimeout(timer);
		held.value = null;
	},
);
onBeforeUnmount(() => clearTimeout(timer));
</script>

<template>
	<div
		class="sky-slider"
		:class="{
			'sky-slider--disabled': disabled,
			'sky-slider--gradient': stops,
		}"
		:style="{
			'--fraction': fraction,
			'--stops': stops?.join(', '),
			'--fill': color,
		}"
	>
		<span class="sky-slider__text" aria-hidden="true">
			<span>{{ label }}</span>
			<span class="sky-slider__value">{{ format(shown) }}</span>
		</span>
		<span class="sky-slider__control">
			<span class="sky-slider__track"><span class="sky-slider__fill" /></span>
			<span class="sky-slider__thumb" />
			<input
				class="sky-slider__input"
				type="range"
				:min="min"
				:max="max"
				:step="step"
				:value="shown"
				:aria-label="label"
				:aria-valuetext="format(shown)"
				:disabled="disabled"
				@input="input"
				@change="change"
			/>
		</span>
	</div>
</template>

<style scoped>
.sky-slider {
	--thumb: 36px;
	--toward: to right;
	min-inline-size: 0;
}
.sky-slider:dir(rtl) {
	--toward: to left;
}
.sky-slider--disabled {
	opacity: 0.45;
}
.sky-slider__text {
	display: flex;
	justify-content: space-between;
	gap: var(--sky-space-2);
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
.sky-slider__value {
	color: var(--sky-text);
	font-variant-numeric: tabular-nums;
}
.sky-slider__control {
	position: relative;
	display: block;
	block-size: var(--sky-hit-min);
}
.sky-slider__track {
	position: absolute;
	inset-inline: 0;
	inset-block: 14px;
	overflow: hidden;
	border-radius: 999px;
	background: var(--sky-surface-muted);
	box-shadow: inset 0 0 0 2px var(--sky-border);
}
.sky-slider--gradient .sky-slider__track {
	background: linear-gradient(var(--toward), var(--stops));
}
.sky-slider__fill {
	position: absolute;
	inset-block: 0;
	inset-inline-start: 0;
	inline-size: calc(var(--thumb) + var(--fraction) * (100% - var(--thumb)));
	border-radius: 999px;
	background: var(--fill, var(--sky-shared));
}
.sky-slider--gradient .sky-slider__fill {
	display: none;
}
.sky-slider__thumb {
	position: absolute;
	inset-block: 10px;
	inset-inline-start: calc(var(--fraction) * (100% - var(--thumb)));
	box-sizing: border-box;
	inline-size: var(--thumb);
	border: 2px solid #1b1d21;
	border-radius: 999px;
	background: #ffffff;
}
.sky-slider__input {
	position: absolute;
	inset: 0;
	inline-size: 100%;
	block-size: 100%;
	margin: 0;
	border-radius: 999px;
	background: transparent;
	appearance: none;
	cursor: pointer;
	touch-action: none;
}
.sky-slider__input:disabled {
	cursor: default;
}
.sky-slider__input::-webkit-slider-runnable-track {
	block-size: 100%;
	background: transparent;
}
.sky-slider__input::-webkit-slider-thumb {
	appearance: none;
	inline-size: var(--thumb);
	block-size: 100%;
	background: transparent;
}
.sky-slider__input:focus-visible {
	outline: 4px solid var(--sky-focus);
	outline-offset: -4px;
}
</style>
