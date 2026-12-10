<script setup lang="ts">
/** A recipe in a list or grid: image, name and total time. */
import type { RecipeSummary } from "@skyhold/sdk";
import { SkyIcon } from "@skyhold/ui-kit";
import { ref } from "vue";
import { useSettings } from "../../settings";
import { formatDuration } from "./model";

defineProps<{ recipe: RecipeSummary; note?: string }>();
defineEmits<{ open: [] }>();
const settings = useSettings();
/** An image that fails to load shows the icon instead of a broken image. */
const broken = ref(false);
</script>

<template>
	<button type="button" class="card" @click="$emit('open')">
		<img
			v-if="recipe.image && !broken"
			class="card__image"
			:src="recipe.image.small"
			alt=""
			loading="lazy"
			@error="broken = true"
		/>
		<span v-else class="card__image card__image--none"
			><SkyIcon name="book" :size="40"
		/></span>
		<span class="card__text">
			<small v-if="note" class="card__note">{{ note }}</small>
			<span class="card__name">{{ recipe.name }}</span>
			<small v-if="recipe.totalSeconds || recipe.totalText" class="card__time">
				{{
					recipe.totalSeconds
						? formatDuration(recipe.totalSeconds, settings.locale)
						: recipe.totalText
				}}
			</small>
		</span>
	</button>
</template>

<style scoped>
.card {
	display: flex;
	align-items: center;
	gap: var(--sky-space-2);
	inline-size: 100%;
	min-block-size: var(--sky-hit-min);
	padding: var(--sky-space-1);
	border: 2px solid var(--sky-border);
	border-radius: var(--sky-radius-m);
	background: var(--sky-surface);
	color: var(--sky-text);
	font: inherit;
	text-align: start;
	cursor: pointer;
	touch-action: manipulation;
}
.card__image {
	flex: none;
	inline-size: 96px;
	block-size: 96px;
	border-radius: var(--sky-radius-s);
	object-fit: cover;
}
.card__image--none {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	background: var(--sky-surface-muted);
	color: var(--sky-text-muted);
}
.card__text {
	display: flex;
	flex-direction: column;
	min-inline-size: 0;
}
.card__name {
	font-size: var(--sky-text-body);
	font-weight: var(--sky-weight-medium);
}
.card__note,
.card__time {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
</style>
