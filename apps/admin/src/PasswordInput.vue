<script setup lang="ts">
/**
 * A password or secret field with a show/hide toggle. Every attribute (name, autocomplete,
 * required, aria-label, disabled…) goes to the input itself, so it works in forms read with
 * FormData as well as with v-model. The value is hidden again when the field is disabled.
 */
import { SkyIcon } from "@skyhold/ui-kit";
import { ref, useAttrs, watch } from "vue";
import { useI18n } from "vue-i18n";

defineOptions({ inheritAttrs: false });
const model = defineModel<string>({ default: "" });
const { t } = useI18n();
const attrs = useAttrs();
const shown = ref(false);
watch(
	() => attrs.disabled,
	(d) => {
		if (d !== undefined && d !== false) shown.value = false;
	},
);
</script>

<template>
	<span class="password">
		<input
			v-bind="$attrs"
			v-model="model"
			:type="shown ? 'text' : 'password'"
			spellcheck="false"
			autocapitalize="off"
		/>
		<button
			type="button"
			class="peek"
			:aria-pressed="shown"
			:aria-label="shown ? t('common.hidePassword') : t('common.showPassword')"
			:title="shown ? t('common.hidePassword') : t('common.showPassword')"
			:disabled="attrs.disabled !== undefined && attrs.disabled !== false"
			@click="shown = !shown"
		>
			<SkyIcon :name="shown ? 'eyeOff' : 'eye'" :size="18" />
		</button>
	</span>
</template>

<style scoped>
.password {
	position: relative;
	display: block;
	max-inline-size: 40rem;
}
.password input {
	padding-inline-end: 2.5rem;
}
.peek {
	position: absolute;
	inset-block: 0;
	inset-inline-end: 0;
	display: grid;
	place-items: center;
	inline-size: 2.25rem;
	padding: 0;
	border: none;
	background: none;
	color: inherit;
	opacity: 0.75;
	cursor: pointer;
}
.peek:hover,
.peek:focus-visible {
	opacity: 1;
}
.peek:disabled {
	opacity: 0.35;
	cursor: default;
}
</style>
