<script setup lang="ts">
/**
 * The Lists element's own settings (ADR-025): which lists it shows, and whether and how often it
 * turns to the next one by itself. Choices are kept exactly, also while a list is not available.
 */
import type { ElementOptions } from "@skyhold/core";
import { SkyButton, SkyChip, SkyChips, SkyToggle } from "@skyhold/ui-kit";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { useLists } from "../widgets/lists/useLists";
import { useElementChoice } from "./elementChoice";
import RotateEverySetting from "./RotateEverySetting.vue";

const props = defineProps<{ options: ElementOptions }>();
const emit = defineEmits<{ save: [patch: ElementOptions] }>();
const { t } = useI18n();
const lists = useLists();

const { chosen, gone, all, toggle, forget } = useElementChoice(
	() => props.options,
	(patch) => emit("save", patch),
	{ all: "allLists", chosen: "lists" },
	computed(() => lists.value.map((l) => l.list.id)),
);
const rotate = computed({
	get: () => props.options.rotate !== false,
	set: (rotate: boolean) => emit("save", { rotate }),
});
</script>

<template>
	<SkyToggle
		v-model="all"
		:label="t('layout.elementSettings.listsAll')"
		data-lists-all
	/>
	<div v-if="!all" class="ls__field">
		<span class="ls__caption">{{
			t("layout.elementSettings.listsChoose")
		}}</span>
		<p v-if="!lists.length" class="ls__note">
			{{ t("layout.elementSettings.listsNone") }}
		</p>
		<SkyChips
			v-if="lists.length"
			:label="t('layout.elementSettings.listsChoose')"
		>
			<SkyChip
				v-for="{ list } in lists"
				:key="list.id"
				:label="list.name"
				:icon="list.kind === 'shopping' ? 'cart' : 'list'"
				:model-value="chosen.includes(list.id)"
				:data-lists-choice="list.id"
				@update:model-value="toggle(list.id)"
			/>
		</SkyChips>
		<template v-if="gone.length">
			<p class="ls__note">
				{{
					t(
						"layout.elementSettings.listsGone",
						{ count: gone.length },
						gone.length,
					)
				}}
			</p>
			<SkyButton
				:label="t('layout.elementSettings.forgetGone')"
				data-lists-forget
				@click="forget"
			/>
		</template>
	</div>
	<SkyToggle
		v-model="rotate"
		:label="t('layout.elementSettings.listsRotate')"
		data-lists-rotate
	/>
	<RotateEverySetting
		v-if="rotate"
		:options="options"
		:label="t('layout.elementSettings.listsRotateEvery')"
		@save="emit('save', $event)"
	/>
</template>

<style scoped>
.ls__field {
	display: flex;
	flex-direction: column;
	gap: 6px;
}
.ls__caption,
.ls__note {
	margin: 0;
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
</style>
