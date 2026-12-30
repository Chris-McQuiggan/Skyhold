<script setup lang="ts">
/**
 * Recipe widget (design 8.2, docs/plugins/mealie.md D1): finds and cooks a recipe from the
 * `recipes` capability. What it is on lives in the resume snapshot (design 4.2): a list of
 * recipes, or a recipe with its view, step, scale and ticks. So a recipe closed mid-cook reopens at
 * the same step, including after a restart, and so does one that was left for another.
 * While cooking, the widget holds the view (design 4.7).
 */
import {
	isOnRecipe,
	leaveRecipe,
	showRecipe,
	type RecipeResults,
	type RecipeSnapshot,
} from "@skyhold/core";
import { computed, watch } from "vue";
import { useCapability } from "../../capabilities";
import ElementPlaceholder from "../ElementPlaceholder.vue";
import { useWidget } from "../context";
import RecipeHome from "./RecipeHome.vue";
import RecipeView from "./RecipeView.vue";

const { instance, saveSnapshot, setHold } = useWidget();
const recipes = useCapability("recipes");

const at = computed(() => (instance.value.snapshot ?? {}) as RecipeSnapshot);
const shown = computed(() => (isOnRecipe(at.value) ? at.value : null));

watch(
	() => shown.value?.view === "cooking",
	(cooking) => {
		if (cooking !== instance.value.holds) setHold(cooking);
	},
	{ immediate: true },
);

const open = (recipe: string, scale?: number) =>
	saveSnapshot(showRecipe(at.value, recipe, Date.now(), scale));
const back = () => saveSnapshot(leaveRecipe(at.value, Date.now()));
const list = (results?: RecipeResults) =>
	saveSnapshot({ ...at.value, results });
</script>

<template>
	<RecipeView
		v-if="shown"
		:snapshot="shown"
		:widget-id="instance.id"
		@save="saveSnapshot"
		@back="back"
	/>
	<ElementPlaceholder v-else-if="!recipes.data.value" />
	<RecipeHome v-else :results="at.results" @open="open" @list="list" />
</template>
