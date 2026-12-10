<script setup lang="ts">
/** Shows the PIN pad while a command waits for the settings PIN (see pinGate.ts). */
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import PinPad from "./PinPad.vue";
import { pinRequest } from "./pinGate";

const { t } = useI18n();
const error = ref<string | null>(null);
const open = computed(() => pinRequest.value !== null);
async function submit(pin: string) {
	const problem = await pinRequest.value?.submit(pin);
	error.value = problem ? t(`common.pin.errors.${problem}`) : null;
}
function close() {
	error.value = null;
	pinRequest.value?.cancel();
}
</script>

<template>
	<PinPad
		:open="open"
		:title="t('common.pin.enter')"
		:error="error"
		@submit="submit"
		@close="close"
	/>
</template>
