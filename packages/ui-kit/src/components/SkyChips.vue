<script setup lang="ts">
/**
 * A group of SkyChip. Every chip is there, never behind "Show all": a group taller than about
 * four rows scrolls in place, cut mid-row so it is plain that there is more.
 */
import SkyScrollArea from "./SkyScrollArea.vue";

defineProps<{ label: string }>();
</script>

<template>
	<SkyScrollArea class="sky-chips" role="group" :aria-label="label">
		<div class="sky-chips__row"><slot /></div>
	</SkyScrollArea>
</template>

<style scoped>
.sky-chips {
	max-block-size: calc(4.5 * var(--sky-hit-min) + 4 * var(--sky-hit-gap));
}
/* At its end, or when everything fits, a drag scrolls what the group is in. */
.sky-chips :deep(.sky-scroll__viewport) {
	overscroll-behavior: auto;
}
.sky-chips__row {
	display: flex;
	flex-wrap: wrap;
	gap: var(--sky-hit-gap);
	/* Room for a chip's focus outline inside the scroller. */
	padding: 6px;
}
</style>
