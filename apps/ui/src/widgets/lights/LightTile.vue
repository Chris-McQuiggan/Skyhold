<script setup lang="ts">
/**
 * A light or room: a round bulb badge in the light's own colour, its name and state, and a bar
 * for its brightness. Pressing it switches it; the end slot holds a further control.
 */
import { SkyIcon } from "@skyhold/ui-kit";

defineProps<{
	name: string;
	status: string;
	on: boolean;
	disabled?: boolean;
	tint?: string | null;
	/** Percent; no bar when not given. */
	level?: number;
}>();
defineEmits<{ switch: [] }>();
</script>

<template>
	<div
		class="tile"
		:class="{ 'tile--on': on }"
		:style="{ '--tint': (on && tint) || undefined }"
	>
		<button
			type="button"
			role="switch"
			class="tile__switch"
			:aria-checked="on"
			:aria-label="name"
			:aria-description="status"
			:disabled="disabled"
			@click="$emit('switch')"
		>
			<span class="tile__badge"><SkyIcon name="bulb" :size="32" /></span>
			<span class="tile__text">
				<strong>{{ name }}</strong>
				<small>{{ status }}</small>
			</span>
		</button>
		<slot />
		<span v-if="on && level" class="tile__level" aria-hidden="true">
			<span :style="{ inlineSize: `${level}%` }" />
		</span>
	</div>
</template>

<style scoped>
.tile {
	--lit: var(--tint, var(--sky-shared));
	position: relative;
	display: flex;
	align-items: stretch;
	box-sizing: border-box;
	min-inline-size: 0;
	min-block-size: 104px;
	overflow: hidden;
	border: 2px solid transparent;
	border-radius: var(--sky-radius-m);
	background: var(--sky-surface-muted);
	transition: background-color var(--sky-motion-medium) var(--sky-ease);
}
.tile--on {
	background: color-mix(in srgb, var(--lit) 18%, var(--sky-surface-muted));
}
:root[data-contrast="high"] .tile {
	border-color: var(--sky-border);
}
:root[data-contrast="high"] .tile--on {
	border-color: var(--sky-shared);
	background: var(--sky-surface);
}
.tile__switch {
	display: flex;
	flex: 1;
	align-items: center;
	gap: var(--sky-space-2);
	min-inline-size: 0;
	padding: var(--sky-space-2);
	border: 0;
	border-radius: inherit;
	background: none;
	color: var(--sky-text);
	font: inherit;
	text-align: start;
	cursor: pointer;
	touch-action: manipulation;
}
.tile__switch:disabled {
	cursor: default;
	opacity: 0.5;
}
.tile__switch:focus-visible {
	outline: 4px solid var(--sky-focus);
	outline-offset: -4px;
}
.tile__badge {
	display: grid;
	flex: none;
	place-items: center;
	inline-size: 56px;
	block-size: 56px;
	border-radius: 50%;
	background: color-mix(in srgb, var(--sky-text) 8%, transparent);
	color: var(--sky-text-muted);
	transition: background-color var(--sky-motion-medium) var(--sky-ease);
}
.tile--on .tile__badge {
	/* Lightened so the dark bulb shows on a deep blue too. */
	background: color-mix(in srgb, var(--lit) 75%, white);
	color: #1b1d21;
}
.tile__text {
	display: flex;
	flex-direction: column;
	min-inline-size: 0;
	font-size: var(--sky-text-body);
	line-height: 1.25;
}
.tile__text strong {
	display: -webkit-box;
	overflow: hidden;
	font-weight: var(--sky-weight-medium);
	overflow-wrap: anywhere;
	-webkit-box-orient: vertical;
	-webkit-line-clamp: 2;
}
.tile__text small {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
.tile__level {
	position: absolute;
	inset-inline: 0;
	inset-block-end: 0;
	block-size: 6px;
	pointer-events: none;
}
.tile__level > span {
	display: block;
	block-size: 100%;
	background: color-mix(in srgb, var(--lit) 80%, var(--sky-shared));
}
</style>
