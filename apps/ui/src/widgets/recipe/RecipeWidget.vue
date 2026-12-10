<script setup lang="ts">
/**
 * Recipe widget (design 8.2, docs/plugins/mealie.md D1): finds and cooks a recipe from the
 * `recipes` capability. The open recipe, view, step, scale and ticks live in the resume snapshot
 * (design 4.2), so a recipe closed mid-cook reopens at the same step, including after a restart.
 * While cooking, the widget holds the view (design 4.7).
 */
import type { RecipeSnapshot } from "@skyhold/core";
import { computed, watch } from "vue";
import { useCapability } from "../../capabilities";
import ElementPlaceholder from "../ElementPlaceholder.vue";
import { useWidget } from "../context";
import RecipeHome from "./RecipeHome.vue";
import RecipeView from "./RecipeView.vue";

const { instance, saveSnapshot, setHold } = useWidget();
const recipes = useCapability("recipes");

const snapshot = computed<RecipeSnapshot | null>(() => {
	const s = instance.value.snapshot as Partial<RecipeSnapshot> | undefined;
	return s && typeof s.recipe === "string"
		? ({ view: "overview", ...s } as RecipeSnapshot)
		: null;
});

watch(
	() => snapshot.value?.view === "cooking",
	(cooking) => {
		if (cooking !== instance.value.holds) setHold(cooking);
	},
	{ immediate: true },
);

const open = (recipe: string, scale?: number) =>
	saveSnapshot({
		recipe,
		view: "overview",
		...(scale && scale !== 1 ? { scale } : {}),
	} satisfies RecipeSnapshot);
</script>

<template>
	<RecipeView
		v-if="snapshot"
		:snapshot="snapshot"
		:widget-id="instance.id"
		@save="saveSnapshot"
		@back="saveSnapshot({})"
	/>
	<ElementPlaceholder v-else-if="!recipes.data.value" />
	<RecipeHome v-else @open="open" />
</template>
