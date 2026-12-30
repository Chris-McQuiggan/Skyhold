<script setup lang="ts">
/**
 * Choose one by its name (`x-widget`, ADR-035): an app of the panel's, or one of what the plugin's
 * `lookup` offers. What the setting stores is its id, which stays when it is renamed. One that is not
 * offered any more is kept until another is chosen, and says so.
 */
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useChoices, type Choices } from "../choices";

const props = defineProps<{
	id: string;
	value: unknown;
	/** The kind of `lookup` that offers them; the panel's apps without one. */
	lookup?: string;
	/** Only a saved instance can be asked for its choices. */
	saved: boolean;
	required: boolean;
	invalid: boolean;
	describedBy?: string;
}>();
const emit = defineEmits<{ choose: [id: string | undefined] }>();
const { t } = useI18n();

const offer = useChoices();
const choices = ref<Choices>();
watch(
	() => props.saved || props.lookup === undefined,
	(can) => {
		if (can) choices.value = offer(props.lookup);
	},
	{ immediate: true },
);

const chosen = computed(() =>
	typeof props.value === "string" ? props.value : "",
);
const listed = computed(
	() =>
		!chosen.value ||
		!!choices.value?.items.some(({ id }) => id === chosen.value),
);
const notes = computed(() => {
	const c = choices.value;
	return c ? c.error || c.notice : t("settingsForm.saveFirst");
});
</script>

<template>
	<select
		:id="id"
		:value="chosen"
		:disabled="!choices"
		:aria-busy="choices?.busy || undefined"
		:aria-describedby="
			[describedBy, notes && `${id}-note`].filter(Boolean).join(' ') ||
			undefined
		"
		:aria-invalid="invalid || undefined"
		@change="
			emit('choose', ($event.target as HTMLSelectElement).value || undefined)
		"
	>
		<option value="" :disabled="required">
			{{
				choices?.busy
					? t("settingsForm.loading")
					: required
						? t("settingsForm.choose")
						: t("settingsForm.notSet")
			}}
		</option>
		<option v-if="!listed" :value="chosen">
			{{
				choices?.busy
					? t("settingsForm.loading")
					: t("settingsForm.notListed", { value: chosen })
			}}
		</option>
		<option v-for="item in choices?.items" :key="item.id" :value="item.id">
			{{ item.name }}
		</option>
	</select>
	<p
		v-if="notes"
		:id="`${id}-note`"
		:class="choices?.error ? 'error' : 'muted'"
	>
		{{ notes }}
	</p>
	<button
		v-if="choices && !choices.busy && (notes || !choices.items.length)"
		type="button"
		@click="choices.load()"
	>
		{{ t("settingsForm.loadAgain") }}
	</button>
</template>

<style scoped>
p {
	margin-block: 0.25rem 0.5rem;
}
</style>
