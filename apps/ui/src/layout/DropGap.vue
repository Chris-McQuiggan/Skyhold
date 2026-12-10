<script setup lang="ts">
/**
 * Where what is carried would go, in edit mode: a gap opened in a row, or a new row between two.
 * The canvas sets where it is; `poor` marks a zone the element is not recommended in.
 */
defineProps<{ kind: "row" | "new"; poor: boolean }>();
</script>

<template>
	<div
		class="gap"
		:class="{ 'gap--new': kind === 'new', 'gap--poor': poor }"
		:data-gap="kind"
	>
		<span />
	</div>
</template>

<style scoped>
.gap {
	position: absolute;
	inset-block: 0;
	z-index: 5;
	box-sizing: border-box;
	padding: 0 var(--sky-space-1);
	pointer-events: none;
}
/* Across the rows, between the canvas's zone rail and grip gutter (--rail). */
.gap--new {
	inset-block-end: auto;
	inset-inline: var(--rail);
	padding: var(--sky-space-1);
}
.gap > span {
	display: block;
	box-sizing: border-box;
	block-size: 100%;
	border: 4px dashed var(--sky-accent);
	border-radius: var(--sky-radius-l);
	background: color-mix(in srgb, var(--sky-accent) 20%, transparent);
}
.gap--poor > span {
	border-color: var(--sky-warning-text);
	background: color-mix(in srgb, var(--sky-warning-bg) 70%, transparent);
}
</style>
