<script setup lang="ts">
import { computed } from "vue";
import { ICONS, type IconName } from "../icons";

const props = withDefaults(
	defineProps<{ name: IconName | string; size?: number }>(),
	{ size: 32 },
);
const paths = computed(() => ICONS[props.name as IconName] ?? ICONS.square);
</script>

<template>
	<svg
		class="sky-icon"
		:width="size"
		:height="size"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="2"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
		focusable="false"
	>
		<path v-for="(d, i) in paths" :key="i" :d="d" />
	</svg>
</template>

<style scoped>
.sky-icon {
	flex: none;
}
</style>
