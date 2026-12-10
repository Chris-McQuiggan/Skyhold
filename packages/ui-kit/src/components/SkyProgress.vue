<script setup lang="ts">
import { computed } from "vue";

const props = defineProps<{ value: number; max?: number; label: string }>();
const pct = computed(
	() => Math.max(0, Math.min(1, props.value / (props.max ?? 1))) * 100,
);
</script>

<template>
	<div
		class="sky-progress"
		role="progressbar"
		:aria-label="label"
		:aria-valuenow="Math.round(pct)"
		aria-valuemin="0"
		aria-valuemax="100"
	>
		<div class="sky-progress__bar" :style="{ inlineSize: `${pct}%` }" />
	</div>
</template>

<style scoped>
.sky-progress {
	block-size: 8px;
	border-radius: 999px;
	background: var(--sky-surface-muted);
	overflow: hidden;
}
.sky-progress__bar {
	block-size: 100%;
	background: currentColor;
	transition: inline-size var(--sky-motion-medium) linear;
}
</style>
