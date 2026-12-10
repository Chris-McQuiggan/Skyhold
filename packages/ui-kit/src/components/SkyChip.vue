<script setup lang="ts">
/**
 * One of several things that can each be chosen or not (which lists, for example): a flat pill
 * with an icon for what it is and a tick box for whether it is chosen. It selects, where a
 * button acts, so it has none of a button's raised edge. The box is always there, so choosing
 * never moves the chips after it, and the state is never shown by colour alone.
 */
import SkyIcon from "./SkyIcon.vue";

const model = defineModel<boolean>({ required: true });
defineProps<{ label: string; icon?: string }>();
</script>

<template>
	<button
		type="button"
		role="checkbox"
		class="sky-chip"
		:aria-checked="model"
		@click="model = !model"
	>
		<SkyIcon v-if="icon" :name="icon" :size="28" class="sky-chip__icon" />
		<span class="sky-chip__label">{{ label }}</span>
		<span class="sky-chip__box"
			><SkyIcon v-if="model" name="check" :size="22"
		/></span>
	</button>
</template>

<style scoped>
.sky-chip {
	display: inline-flex;
	align-items: center;
	gap: var(--sky-space-1);
	box-sizing: border-box;
	min-block-size: var(--sky-hit-min);
	max-inline-size: 100%;
	padding-inline: var(--sky-space-3);
	border: 2px solid var(--sky-border);
	border-radius: 999px;
	background: transparent;
	color: var(--sky-text);
	font: inherit;
	font-size: var(--sky-text-body);
	text-align: start;
	cursor: pointer;
	touch-action: manipulation;
	user-select: none;
}
.sky-chip[aria-checked="true"] {
	border-color: var(--sky-accent);
	background: color-mix(in srgb, var(--sky-accent) 18%, transparent);
}
.sky-chip:focus-visible {
	outline: 4px solid var(--sky-focus);
	outline-offset: 2px;
}
.sky-chip__icon {
	color: var(--sky-text-muted);
}
.sky-chip[aria-checked="true"] .sky-chip__icon {
	color: var(--sky-accent);
}
.sky-chip__label {
	min-inline-size: 0;
	overflow-wrap: anywhere;
}
.sky-chip__box {
	display: inline-flex;
	flex: none;
	align-items: center;
	justify-content: center;
	box-sizing: border-box;
	inline-size: 32px;
	block-size: 32px;
	margin-inline-start: var(--sky-space-1);
	border: 2px solid var(--sky-text-muted);
	border-radius: 8px;
}
.sky-chip[aria-checked="true"] .sky-chip__box {
	border-color: var(--sky-accent);
	background: var(--sky-accent);
	color: var(--sky-accent-text);
}
</style>
