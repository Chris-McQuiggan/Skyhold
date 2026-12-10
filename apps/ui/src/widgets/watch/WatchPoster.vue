<script setup lang="ts">
/**
 * A poster to press in the Watch widget: a film, series, episode or channel, with its name under
 * it. `big` is the kids presentation (D4): a wide picture and a large name. Without a picture it
 * shows a television, when `fallback` asks for one; a film or series already watched has a tick.
 */
import { SkyIcon } from "@skyhold/ui-kit";

defineProps<{
	name?: string;
	image?: string;
	fallback?: boolean;
	seen?: boolean;
	big?: boolean;
}>();
</script>

<template>
	<button
		type="button"
		class="watch__poster"
		:class="{ 'watch__poster--big': big }"
	>
		<img v-if="image" :src="image" alt="" loading="lazy" />
		<span v-else-if="fallback" class="watch__none"
			><SkyIcon name="tv" :size="big ? 64 : 40"
		/></span>
		<span>{{ name }}</span>
		<SkyIcon v-if="seen" class="watch__seen" name="check" :size="20" />
	</button>
</template>

<style scoped>
.watch__poster {
	position: relative;
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
	padding: 0;
	border: none;
	background: none;
	color: inherit;
	font: inherit;
	text-align: start;
}
.watch__poster img,
.watch__none {
	inline-size: 100%;
	aspect-ratio: 2 / 3;
	object-fit: cover;
	border-radius: var(--sky-radius-m);
	background: var(--sky-surface-muted);
}
.watch__none {
	display: grid;
	place-items: center;
}
.watch__seen {
	position: absolute;
	inset-block-start: var(--sky-space-1);
	inset-inline-end: var(--sky-space-1);
}
.watch__poster--big {
	font-size: var(--sky-text-large);
	text-align: center;
}
.watch__poster--big img {
	aspect-ratio: 16 / 9;
}
</style>
