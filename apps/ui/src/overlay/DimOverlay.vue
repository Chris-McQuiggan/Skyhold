<script setup lang="ts">
/**
 * Software dimming, the last step of the display control chain (design 4.7), and the wake shield.
 *
 * While the display is off, whichever path turned it off, a transparent shield takes every touch:
 * a touch wakes the display and presses nothing. Some panels light up only after their touch
 * controller already answers, so the shield stays for a while after the display turns on (the
 * administrator's `wakeGuardSeconds`, published as `presence.idle.wakeGuardMs`), and touches on a
 * screen that is still dark do not reach what is under them.
 */
import {
	DEFAULT_IDLE_POLICY,
	type DisplayState,
	type IdleState,
} from "@skyhold/core";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useCoreState, useInvoke } from "../bridge/useCore";

const display = useCoreState<DisplayState | null>("display", null);
const idle = useCoreState<IdleState | null>("presence.idle", null);
const invoke = useInvoke();

const off = computed(() => display.value?.power === "off");
const waking = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
watch(off, (now, before) => {
	clearTimeout(timer);
	waking.value = false;
	const guardMs = idle.value?.wakeGuardMs ?? DEFAULT_IDLE_POLICY.wakeGuardMs;
	if (now || !before || guardMs <= 0) return;
	waking.value = true;
	timer = setTimeout(() => (waking.value = false), guardMs);
});
onBeforeUnmount(() => clearTimeout(timer));

function shielded(e: Event) {
	e.preventDefault();
	e.stopPropagation();
	if (e.type === "pointerdown" && off.value) void invoke("display.wake", {});
}
</script>

<template>
	<div
		v-if="display && display.softwareDim > 0"
		class="dim"
		data-covers-web
		:style="{ opacity: display.softwareDim }"
	/>
	<div
		v-if="off || waking"
		class="wake-shield"
		data-covers-web
		data-wake-shield
		@pointerdown="shielded"
		@pointerup="shielded"
		@click="shielded"
		@contextmenu="shielded"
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
.wake-shield {
	position: absolute;
	inset: 0;
	z-index: 100;
	touch-action: none;
}
</style>
