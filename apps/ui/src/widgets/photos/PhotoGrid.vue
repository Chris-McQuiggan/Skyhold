<script setup lang="ts">
/**
 * Photos as a grid of thumbnails under the month each was taken in, a video with its length, and
 * More while the list goes on: a browsed list, and the timeline.
 */
import type { PhotoAsset } from "@skyhold/sdk";
import { SkyButton } from "@skyhold/ui-kit";
import { useI18n } from "vue-i18n";
import { clock } from "../music/usePlayers";

defineProps<{
	groups: Array<{ month: string; items: PhotoAsset[] }>;
	/** The list goes on: More loads the next part. */
	more: boolean;
	loading: boolean;
}>();
defineEmits<{ open: [asset: PhotoAsset]; more: [] }>();
const { t } = useI18n();
</script>

<template>
	<section v-for="g in groups" :key="g.month">
		<h4 class="photos__month">{{ g.month }}</h4>
		<div class="photos__grid">
			<button
				v-for="a in g.items"
				:key="a.id"
				type="button"
				class="photos__thumb"
				@click="$emit('open', a)"
			>
				<img :src="a.image.small" alt="" loading="lazy" />
				<span v-if="a.durationMs" class="photos__duration">{{
					clock(Math.round(a.durationMs / 1000))
				}}</span>
			</button>
		</div>
	</section>
	<SkyButton
		v-if="more"
		:label="t('widgets.photo.more')"
		:disabled="loading"
		@click="$emit('more')"
	/>
</template>

<style scoped>
.photos__month {
	margin-block: var(--sky-space-2) var(--sky-space-1);
	color: var(--sky-text-muted);
	font-size: var(--sky-text-body);
}
.photos__grid {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
	gap: 4px;
}
.photos__thumb {
	position: relative;
	aspect-ratio: 1;
	padding: 0;
	border: 0;
	background: var(--sky-surface-muted);
	cursor: pointer;
}
.photos__thumb img {
	inline-size: 100%;
	block-size: 100%;
	object-fit: cover;
}
.photos__duration {
	position: absolute;
	inset-inline-end: 4px;
	inset-block-end: 4px;
	padding: 0 6px;
	border-radius: 6px;
	background: rgb(0 0 0 / 0.6);
	color: #fff;
	font-size: var(--sky-text-small);
}
</style>
