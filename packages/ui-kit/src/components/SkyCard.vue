<script setup lang="ts">
defineProps<{ heading?: string; muted?: boolean }>();
</script>

<template>
	<section class="sky-card" :class="{ 'sky-card--muted': muted }">
		<header v-if="heading || $slots.header" class="sky-card__header">
			<slot name="header"
				><h2 class="sky-card__heading">{{ heading }}</h2></slot
			>
		</header>
		<div class="sky-card__body"><slot /></div>
	</section>
</template>

<style scoped>
.sky-card {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
	block-size: 100%;
	box-sizing: border-box;
	padding: var(--sky-space-3);
	border-radius: var(--sky-radius-l);
	background: var(--sky-surface);
	color: var(--sky-text);
	box-shadow: var(--sky-elevation-1);
	overflow: hidden;
}
.sky-card--muted {
	background: var(--sky-surface-muted);
}
.sky-card__heading {
	margin: 0;
	font-size: var(--sky-text-body);
	font-weight: var(--sky-weight-bold);
	text-transform: uppercase;
	letter-spacing: 0.04em;
	color: var(--sky-text-muted);
}
.sky-card__body {
	flex: 1;
	min-block-size: 0;
}
</style>
