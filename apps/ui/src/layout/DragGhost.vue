<script setup lang="ts">
/** The app icon being dragged, centred under the finger (design 4.2 Placement). */
import { SkyIcon } from "@skyhold/ui-kit";
import { computed } from "vue";
import { useAppName, useApps } from "../dock/apps";
import { usePlacement } from "./placement";

defineProps<{ scale: number }>();
const placement = usePlacement();
const { byId } = useApps();
const appName = useAppName();
const app = computed(() => byId(placement.state.app));
</script>

<template>
	<div
		v-if="placement.state.dragging && placement.state.pointer && app"
		class="ghost"
		data-covers-web
		aria-hidden="true"
		:style="{
			transform: `translate(${placement.state.pointer.x}px, ${placement.state.pointer.y}px) scale(${scale}) translate(-50%, -50%)`,
		}"
	>
		<SkyIcon :name="app.icon" :size="48" />
		<span>{{ appName(app) }}</span>
	</div>
</template>

<style scoped>
.ghost {
	position: fixed;
	inset-block-start: 0;
	inset-inline-start: 0;
	z-index: 1000;
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: 4px;
	inline-size: 128px;
	block-size: 112px;
	border: 3px solid var(--sky-accent);
	border-radius: var(--sky-radius-m);
	background: var(--sky-surface);
	color: var(--sky-text);
	font-size: var(--sky-text-small);
	font-weight: var(--sky-weight-bold);
	box-shadow: var(--sky-elevation-2);
	opacity: 0.92;
	pointer-events: none;
	transform-origin: 0 0;
}
</style>
