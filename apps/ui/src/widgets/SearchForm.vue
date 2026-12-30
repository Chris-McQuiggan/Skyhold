<script setup lang="ts">
/** The words to search an app for, and how that goes while there is nothing to show for it. */
import { SkyButton } from "@skyhold/ui-kit";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import TextField from "./TextField.vue";
import type { SearchState } from "./useSearch";

const text = defineModel<string>({ required: true });
const props = defineProps<{
	/** What was last searched for. */
	words: string;
	state: SearchState;
	/** How many were found. */
	found: number;
	/** What there is to find. */
	hint?: string;
}>();
const emit = defineEmits<{ search: [] }>();
const { t } = useI18n();

const label = computed(() => t("widgets.searchView.search"));
const note = computed(() => {
	if (props.state === "searching") return t("widgets.searchView.searching");
	if (props.state === "failed") return t("widgets.searchView.failed");
	return props.state === "done" && !props.found
		? t("widgets.searchView.nothing", { words: props.words })
		: undefined;
});
</script>

<template>
	<form class="search" @submit.prevent="emit('search')">
		<TextField
			v-model="text"
			type="search"
			:maxlength="200"
			:label="label"
			:placeholder="hint ?? label"
			@enter="emit('search')"
		/>
		<SkyButton
			variant="primary"
			icon="search"
			:label="label"
			@click="emit('search')"
		/>
	</form>
	<p v-if="note" class="search__note" role="status">{{ note }}</p>
</template>

<style scoped>
.search {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--sky-hit-gap);
}
.search__note {
	margin: 0;
	color: var(--sky-text-muted);
	font-size: var(--sky-text-body);
}
</style>
