<script setup lang="ts">
/** Something is under way. Decorative: the text beside it says what. */
withDefaults(defineProps<{ size?: number }>(), { size: 20 });
</script>

<template>
	<span
		class="sky-spinner"
		aria-hidden="true"
		:style="{ inlineSize: `${size}px`, blockSize: `${size}px` }"
	/>
</template>

<style scoped>
.sky-spinner {
	display: inline-block;
	flex: none;
	border-radius: 50%;
	border: 2px solid currentColor;
	border-block-start-color: transparent;
	animation: sky-spin 0.8s linear infinite;
}
@keyframes sky-spin {
	to {
		transform: rotate(1turn);
	}
}
@media (prefers-reduced-motion: reduce) {
	.sky-spinner {
		animation: none;
		border-block-start-color: currentColor;
		opacity: 0.6;
	}
}
</style>
