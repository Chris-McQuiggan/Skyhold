<script setup lang="ts">
/**
 * Modal dialog inside a widget frame or the app. Rendered in place (not teleported), so it stays
 * within the reach zone of the element that opened it.
 */
import { nextTick, ref, watch } from "vue";
import SkyScrollArea from "./SkyScrollArea.vue";

const props = defineProps<{ open: boolean; title: string }>();
const emit = defineEmits<{ close: [] }>();
const panel = ref<HTMLElement | null>(null);

watch(
	() => props.open,
	async (open) => {
		if (!open) return;
		await nextTick();
		panel.value?.querySelector<HTMLElement>("button, [tabindex]")?.focus();
	},
);
</script>

<template>
	<div v-if="open" class="sky-dialog" @keydown.escape="emit('close')">
		<div class="sky-dialog__scrim" @click="emit('close')" />
		<div
			ref="panel"
			class="sky-dialog__panel"
			role="dialog"
			aria-modal="true"
			:aria-label="title"
		>
			<h2 class="sky-dialog__title">{{ title }}</h2>
			<SkyScrollArea class="sky-dialog__body"><slot /></SkyScrollArea>
			<div v-if="$slots.actions" class="sky-dialog__actions">
				<slot name="actions" />
			</div>
		</div>
	</div>
</template>

<style scoped>
.sky-dialog {
	position: absolute;
	inset: 0;
	display: grid;
	/* One cell the size of the host, so the panel's 90% is of the host, not of itself. */
	grid-template: minmax(0, 1fr) / minmax(0, 1fr);
	place-items: center;
	z-index: 50;
}
.sky-dialog__scrim {
	position: absolute;
	inset: 0;
	background: var(--sky-scrim);
}
/* A long dialog scrolls its body; the title and actions stay in view. */
.sky-dialog__panel {
	position: relative;
	display: flex;
	flex-direction: column;
	box-sizing: border-box;
	max-block-size: 90%;
	max-inline-size: min(90%, 880px);
	padding: var(--sky-space-4);
	border-radius: var(--sky-radius-l);
	background: var(--sky-surface);
	color: var(--sky-text);
	box-shadow: var(--sky-elevation-2);
}
.sky-dialog__title {
	margin-block: 0 var(--sky-space-2);
	font-size: var(--sky-text-large);
}
.sky-dialog__body {
	font-size: var(--sky-text-body);
}
.sky-dialog__actions {
	display: flex;
	flex-wrap: wrap;
	justify-content: flex-end;
	gap: var(--sky-hit-gap);
	margin-block-start: var(--sky-space-3);
}
</style>
