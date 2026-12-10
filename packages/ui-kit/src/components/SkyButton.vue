<script setup lang="ts">
import SkyIcon from "./SkyIcon.vue";

withDefaults(
	defineProps<{
		variant?: "primary" | "secondary" | "quiet" | "danger" | "shared";
		icon?: string;
		/** Visible label is required for accessibility unless iconOnly with an aria label. */
		label?: string;
		iconOnly?: boolean;
		/**
		 * A circle: paging arrows (previous, next), whose corners then stay clear of a rounded
		 * frame's, and media play and pause. Icon-only buttons only.
		 */
		round?: boolean;
		size?: "normal" | "large";
		disabled?: boolean;
		pressed?: boolean;
	}>(),
	{ variant: "secondary", size: "normal", iconOnly: false, disabled: false },
);
defineEmits<{ click: [event: MouseEvent] }>();
</script>

<template>
	<button
		type="button"
		class="sky-button"
		:class="[
			`sky-button--${variant}`,
			`sky-button--${size}`,
			{ 'sky-button--icon-only': iconOnly, 'sky-button--round': round },
		]"
		:disabled="disabled"
		:aria-label="iconOnly ? label : undefined"
		:aria-pressed="pressed === undefined ? undefined : pressed"
		@click="$emit('click', $event)"
	>
		<SkyIcon v-if="icon" :name="icon" :size="size === 'large' ? 40 : 32" />
		<span
			v-if="!iconOnly && (label || $slots.default)"
			class="sky-button__label"
			><slot>{{ label }}</slot></span
		>
	</button>
</template>

<style scoped>
/*
 * Every button is a filled rectangle with a border and a hard bottom edge that it presses down
 * into, so it reads as a button and never as a chip, tag or option. Pressed (aria-pressed true,
 * a chosen option) is filled with the accent and ticked by its user where that helps.
 */
.sky-button {
	--edge: var(--sky-button-edge);
	display: inline-flex;
	align-items: center;
	justify-content: center;
	gap: var(--sky-space-1);
	box-sizing: border-box;
	min-block-size: var(--sky-hit-min);
	min-inline-size: var(--sky-hit-min);
	padding-inline: var(--sky-space-3);
	border: 2px solid var(--sky-button-border);
	border-radius: var(--sky-radius-control);
	box-shadow: 0 var(--sky-control-edge) 0 var(--edge);
	font: inherit;
	font-size: var(--sky-text-body);
	font-weight: var(--sky-weight-medium);
	cursor: pointer;
	touch-action: manipulation;
	user-select: none;
	transition:
		transform var(--sky-motion-fast) var(--sky-ease),
		box-shadow var(--sky-motion-fast) var(--sky-ease);
}
.sky-button:active:not(:disabled) {
	transform: translateY(var(--sky-control-edge));
	box-shadow: 0 0 0 var(--edge);
}
.sky-button:focus-visible {
	outline: 4px solid var(--sky-focus);
	outline-offset: 4px;
}
.sky-button:disabled {
	opacity: 0.45;
	cursor: default;
}
.sky-button--large {
	min-block-size: 88px;
	font-size: var(--sky-text-large);
}
.sky-button--icon-only {
	padding-inline: 0;
}
.sky-button--round {
	aspect-ratio: 1;
	border-radius: 50%;
}
.sky-button--round.sky-button--large {
	min-inline-size: 88px;
}
.sky-button--primary,
.sky-button[aria-pressed="true"] {
	--edge: color-mix(in srgb, var(--sky-accent) 60%, black);
	background: var(--sky-accent);
	border-color: var(--edge);
	color: var(--sky-accent-text);
}
/* Quiet looks like secondary: every ordinary button in the app looks the same. */
.sky-button--secondary,
.sky-button--quiet {
	background: var(--sky-button-bg);
	color: var(--sky-text);
}
.sky-button--danger {
	--edge: color-mix(in srgb, var(--sky-danger) 60%, black);
	background: var(--sky-danger);
	border-color: var(--edge);
	color: var(--sky-danger-text);
}
.sky-button--shared {
	--edge: color-mix(in srgb, var(--sky-shared) 60%, black);
	background: var(--sky-shared);
	border-color: var(--edge);
	color: var(--sky-shared-text);
}
</style>
