<script setup lang="ts">
/** The element being dragged in edit mode, under the finger, with why a place does not suit it. */
import type { WidgetType } from "@skyhold/core";
import { SkyIcon } from "@skyhold/ui-kit";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState } from "../bridge/useCore";
import { suits, useEditLayout } from "./editLayout";

defineProps<{ scale: number }>();
const { t } = useI18n();
const { state } = useEditLayout();
const types = useCoreState<Record<string, WidgetType>>("widgets.types", {});
const type = computed(() => types.value[state.held?.type ?? ""]);
const warning = computed(() =>
	state.drop && !suits(type.value, state.drop.zone)
		? t(type.value?.element?.zoneNoteKey ?? "layout.edit.notes.zone")
		: null,
);
</script>

<template>
	<div
		v-if="state.dragging && state.pointer && state.held"
		class="ghost"
		data-covers-web
		aria-hidden="true"
		:style="{
			transform: `translate(${state.pointer.x}px, ${state.pointer.y}px) scale(${scale})`,
		}"
	>
		<div
			class="ghost__tile"
			:class="{ 'ghost__tile--remove': state.overDock && state.held.from }"
			data-edit-ghost
		>
			<SkyIcon :name="type?.icon ?? 'square'" :size="48" />
			<span>{{ type ? t(type.labelKey) : state.held.type }}</span>
		</div>
		<p v-if="warning" class="ghost__note">
			<SkyIcon name="alert" :size="24" />{{ warning }}
		</p>
	</div>
</template>

<style scoped>
.ghost {
	position: fixed;
	/* Placed in physical px from the corner by its transform. */
	inset: 0 auto auto 0;
	z-index: 1000;
	inline-size: 0;
	pointer-events: none;
	transform-origin: 0 0;
	will-change: transform;
}
.ghost__tile {
	position: absolute;
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: 4px;
	box-sizing: border-box;
	inline-size: 184px;
	block-size: 120px;
	transform: translate(-50%, -50%);
	border: 3px solid var(--sky-accent);
	border-radius: var(--sky-radius-m);
	background: var(--sky-surface);
	color: var(--sky-text);
	font-size: var(--sky-text-small);
	font-weight: var(--sky-weight-bold);
	text-align: center;
	box-shadow: var(--sky-elevation-2);
	opacity: 0.94;
}
.ghost__tile--remove {
	border-color: var(--sky-danger);
	opacity: 0.6;
}
.ghost__note {
	position: absolute;
	inset-block-start: 72px;
	display: flex;
	align-items: center;
	gap: var(--sky-space-1);
	inline-size: 320px;
	margin: 0;
	padding: var(--sky-space-1) var(--sky-space-2);
	transform: translateX(-50%);
	border-radius: var(--sky-radius-m);
	background: var(--sky-warning-bg);
	color: var(--sky-warning-text);
	font-size: var(--sky-text-small);
}
</style>
