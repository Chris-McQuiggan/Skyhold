<script setup lang="ts">
import { computed, ref } from "vue";
import SkyIcon from "./SkyIcon.vue";

interface IconOption {
	id: string;
	label: string;
}

const model = defineModel<string>({ required: true });
const props = defineProps<{
	label: string;
	options: IconOption[];
	/** Shown, without an icon, while none is chosen (an empty value). */
	placeholder?: string;
}>();
const picker = ref<HTMLDetailsElement | null>(null);
const selectedLabel = computed(
	() =>
		props.options.find((option) => option.id === model.value)?.label ??
		(model.value || props.placeholder || ""),
);

function close() {
	if (!picker.value) return;
	picker.value.open = false;
	picker.value.querySelector("summary")?.focus();
}

function choose(icon: string) {
	model.value = icon;
	close();
}
</script>

<template>
	<details
		ref="picker"
		class="sky-icon-picker"
		data-icon-picker
		@keydown.esc.stop.prevent="close"
	>
		<summary class="sky-icon-picker__trigger">
			<span class="sky-icon-picker__label">{{ label }}</span>
			<span class="sky-icon-picker__value">
				<SkyIcon v-if="model" :name="model" :size="22" />
				<span :class="{ 'sky-icon-picker__placeholder': !model }">{{
					selectedLabel
				}}</span>
				<span class="sky-icon-picker__chevron" aria-hidden="true"></span>
			</span>
		</summary>
		<div class="sky-icon-picker__options" role="group" :aria-label="label">
			<button
				v-for="option in options"
				:key="option.id"
				type="button"
				class="sky-icon-picker__option"
				:aria-pressed="model === option.id"
				:data-icon-choice="option.id"
				@click="choose(option.id)"
			>
				<SkyIcon :name="option.id" :size="22" />
				<span>{{ option.label }}</span>
			</button>
		</div>
	</details>
</template>

<style scoped>
.sky-icon-picker {
	position: relative;
	max-inline-size: 40rem;
	margin-block-end: 0.75rem;
}
.sky-icon-picker[open] {
	z-index: 2;
}
.sky-icon-picker__trigger {
	display: grid;
	gap: 0.25rem;
	list-style: none;
	cursor: pointer;
}
.sky-icon-picker__trigger::-webkit-details-marker {
	display: none;
}
.sky-icon-picker__label {
	font-weight: 600;
}
.sky-icon-picker__value {
	display: flex;
	align-items: center;
	gap: 0.65rem;
	min-block-size: 2.75rem;
	padding: 0.4rem 0.65rem;
	background: var(--sky-bg);
	border: 1px solid var(--sky-border);
	border-block-end-width: 3px;
	border-radius: 4px;
	box-sizing: border-box;
	transition:
		border-color 120ms ease,
		background-color 120ms ease;
}
.sky-icon-picker__trigger:hover .sky-icon-picker__value {
	border-color: var(--sky-accent);
}
.sky-icon-picker__trigger:focus-visible {
	outline: 2px solid var(--sky-accent);
	outline-offset: 3px;
	border-radius: 3px;
}
.sky-icon-picker__placeholder {
	opacity: 0.75;
}
.sky-icon-picker__chevron {
	inline-size: 0.45rem;
	block-size: 0.45rem;
	margin-inline-start: auto;
	margin-block-start: -0.25rem;
	border-inline-end: 2px solid currentColor;
	border-block-end: 2px solid currentColor;
	transform: rotate(45deg);
	transition: transform 120ms ease;
}
.sky-icon-picker[open] .sky-icon-picker__chevron {
	margin-block-start: 0.25rem;
	transform: rotate(225deg);
}
.sky-icon-picker__options {
	position: absolute;
	inset-block-start: calc(100% + 0.35rem);
	inset-inline: 0;
	z-index: 3;
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(min(8.5rem, 100%), 1fr));
	gap: 0.5rem;
	max-block-size: min(17rem, 50vh);
	max-block-size: min(17rem, 50dvh);
	overflow-y: auto;
	overscroll-behavior: contain;
	padding: 0.5rem;
	border: 1px solid var(--sky-border);
	border-radius: 4px;
	background: var(--sky-surface);
	box-shadow: var(--sky-elevation-2, 0 0.5rem 1.25rem rgb(0 0 0 / 28%));
	box-sizing: border-box;
}
.sky-icon-picker__option {
	display: grid;
	justify-items: center;
	align-content: center;
	gap: 0.3rem;
	min-inline-size: 0;
	min-block-size: 4.25rem;
	margin: 0;
	padding: 0.5rem 0.35rem;
	border-block-end-width: 1px;
	text-align: center;
	font-size: 0.875rem;
	line-height: 1.2;
	overflow-wrap: normal;
	word-break: normal;
	transition:
		border-color 120ms ease,
		background-color 120ms ease;
}
.sky-icon-picker__option[aria-pressed="true"] {
	border-color: var(--sky-accent);
	background: var(--sky-bg);
	box-shadow: inset 0 0 0 1px var(--sky-accent);
}
.sky-icon-picker__option:hover {
	border-color: var(--sky-accent);
}
.sky-icon-picker__option:focus-visible {
	outline: 2px solid var(--sky-accent);
	outline-offset: 1px;
}
@media (max-width: 40rem) {
	.sky-icon-picker__options {
		grid-template-columns: repeat(auto-fill, minmax(min(7rem, 100%), 1fr));
	}
}
</style>
