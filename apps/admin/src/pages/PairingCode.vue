<script setup lang="ts">
/**
 * A service's pairing code (ADR-035): one line, shown once, that is pasted here instead of an
 * address, a certificate's fingerprint and a key. It is taken apart at once and not kept: its
 * parts go to the page like typed ones, and are saved with it.
 */
import { readPairingCode, type ManifestPairing } from "@skyhold/sdk/pairing";
import { nextTick, ref, useId } from "vue";
import { useI18n } from "vue-i18n";
import PasswordInput from "../PasswordInput.vue";

const props = defineProps<{ pairing: ManifestPairing }>();
const emit = defineEmits<{
	paired: [settings: Record<string, string>, key: string];
}>();
const { t } = useI18n();
const id = useId();
const code = ref("");
const result = ref<"read" | "other" | "incomplete">();

async function take(pasted: string) {
	code.value = pasted;
	result.value = undefined;
	if (!pasted.trim()) return;
	const read = readPairingCode(props.pairing, pasted);
	if (!read.ok) return void (result.value = read.problem);
	result.value = "read";
	emit("paired", read.settings, read.key);
	// It holds a key, so it goes from the page: once the field has shown it, or nothing changes.
	await nextTick();
	code.value = "";
}
</script>

<template>
	<div data-pairing>
		<label :for="id">{{ t("connection.pairing.code") }}</label>
		<PasswordInput
			:id="id"
			:model-value="code"
			autocomplete="off"
			:aria-describedby="`${id}-hint`"
			:aria-invalid="
				result === 'other' || result === 'incomplete' ? true : undefined
			"
			@update:model-value="take"
		/>
		<p :id="`${id}-hint`" class="muted">{{ t("connection.pairing.hint") }}</p>
		<div role="status">
			<p
				v-if="result"
				:class="result === 'read' ? 'ok' : 'error'"
				:data-result="result"
			>
				{{ t(`connection.pairing.${result}`) }}
			</p>
		</div>
	</div>
</template>

<style scoped>
label {
	display: block;
	font-weight: 600;
	margin-block: 0.5rem 0.25rem;
}
</style>
