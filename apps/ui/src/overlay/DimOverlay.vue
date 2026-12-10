<script setup lang="ts">
/** Software dimming, the last step of the display control chain (design 4.7). */
import type { DisplayState } from "@skyhold/core";
import { useCoreState, useInvoke } from "../bridge/useCore";

const display = useCoreState<DisplayState | null>("display", null);
const invoke = useInvoke();
</script>

<template>
	<div
		v-if="display && display.softwareDim > 0"
		class="dim"
		data-covers-web
		:class="{ 'dim--asleep': display.power === 'off' }"
		:style="{ opacity: display.softwareDim }"
		@pointerdown="display.power === 'off' && invoke('display.wake', {})"
	/>
</template>

<style scoped>
.dim {
	position: absolute;
	inset: 0;
	z-index: 100;
	background: #000;
	pointer-events: none;
}
.dim--asleep {
	pointer-events: auto;
}
</style>
