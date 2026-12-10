<script setup lang="ts">
/** Continue watching and next up: a strip at the bottom of the Watch widget, within reach. */
import type { VideoItem } from "@skyhold/sdk";
import { useI18n } from "vue-i18n";

defineProps<{ items: VideoItem[] }>();
defineEmits<{ open: [item: VideoItem] }>();
const { t } = useI18n();
</script>

<template>
	<section class="watch__continue" data-watch-continue>
		<h4>{{ t("widgets.watchView.continueWatching") }}</h4>
		<div class="watch__strip">
			<button
				v-for="i in items"
				:key="i.id"
				type="button"
				class="watch__strip-item"
				@click="$emit('open', i)"
			>
				<img
					v-if="i.wide ?? i.poster"
					:src="(i.wide ?? i.poster)!.small"
					alt=""
					loading="lazy"
				/>
				<span>{{ i.seriesName ?? i.name }}</span>
			</button>
		</div>
	</section>
</template>

<style scoped>
h4 {
	margin: 0 0 var(--sky-space-1);
}
.watch__strip {
	display: flex;
	gap: var(--sky-space-2);
	overflow-x: auto;
}
.watch__strip-item {
	flex: none;
	display: flex;
	flex-direction: column;
	inline-size: 10rem;
	padding: 0;
	border: none;
	background: none;
	color: inherit;
	font: inherit;
	text-align: start;
}
.watch__strip-item img {
	inline-size: 100%;
	aspect-ratio: 16 / 9;
	object-fit: cover;
	border-radius: var(--sky-radius-m);
}
</style>
