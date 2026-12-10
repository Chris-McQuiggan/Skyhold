<script setup lang="ts">
/**
 * One of a few options (language, theme, a calendar view): a row of real buttons, the chosen
 * one filled and ticked (`aria-pressed`). Navigation between panels uses SkyTabs instead.
 */
import SkyButton from "./SkyButton.vue";

const model = defineModel<string>({ required: true });
defineProps<{ options: Array<{ id: string; label: string }>; label: string }>();
</script>

<template>
	<div class="sky-choice" role="group" :aria-label="label">
		<SkyButton
			v-for="option in options"
			:key="option.id"
			:label="option.label"
			:icon="model === option.id ? 'check' : undefined"
			:pressed="model === option.id"
			:data-choice="option.id"
			@click="model = option.id"
		/>
	</div>
</template>

<style scoped>
.sky-choice {
	display: flex;
	flex-wrap: wrap;
	gap: var(--sky-space-1) var(--sky-hit-gap);
}
</style>
