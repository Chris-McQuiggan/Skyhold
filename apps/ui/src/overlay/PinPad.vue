<script setup lang="ts">
/**
 * PIN entry (design 8): digits as large keys, never the system keyboard, shown in the adult zone
 * so a child's reach is not where the PIN is entered. Used for the settings PIN prompt and for
 * setting a PIN.
 */
import { SkyButton, SkyDialog } from "@skyhold/ui-kit";
import { ref } from "vue";
import { useI18n } from "vue-i18n";

const props = defineProps<{
	open: boolean;
	title: string;
	error?: string | null;
}>();
const emit = defineEmits<{ submit: [pin: string]; close: [] }>();
const { t } = useI18n();
const digits = ref("");
const press = (d: string) => {
	if (digits.value.length < 8) digits.value += d;
};
function submit() {
	if (digits.value.length >= 4) emit("submit", digits.value);
	digits.value = "";
}
function close() {
	digits.value = "";
	emit("close");
}
defineExpose({ props });
</script>

<template>
	<SkyDialog :open="open" :title="title" @close="close">
		<div class="pin">
			<p class="pin__dots" aria-live="polite">
				<span
					v-for="n in Math.max(4, digits.length)"
					:key="n"
					class="pin__dot"
					:class="{ 'pin__dot--on': n <= digits.length }"
				/>
			</p>
			<p v-if="error" class="pin__error" role="alert">{{ error }}</p>
			<div class="pin__keys">
				<SkyButton
					v-for="d in ['1', '2', '3', '4', '5', '6', '7', '8', '9']"
					:key="d"
					size="large"
					:label="d"
					@click="press(d)"
				/>
				<SkyButton
					size="large"
					icon="undo"
					icon-only
					:label="t('common.pin.delete')"
					@click="digits = digits.slice(0, -1)"
				/>
				<SkyButton size="large" label="0" @click="press('0')" />
				<SkyButton
					size="large"
					variant="primary"
					icon="check"
					icon-only
					:label="t('common.pin.ok')"
					:disabled="digits.length < 4"
					@click="submit"
				/>
			</div>
			<SkyButton :label="t('common.cancel')" @click="close" />
		</div>
	</SkyDialog>
</template>

<style scoped>
.pin {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--sky-space-2);
}
.pin__dots {
	display: flex;
	gap: var(--sky-space-2);
	margin: 0;
	min-block-size: 32px;
}
.pin__dot {
	inline-size: 24px;
	block-size: 24px;
	border: 3px solid var(--sky-text);
	border-radius: 50%;
}
.pin__dot--on {
	background: var(--sky-text);
}
.pin__error {
	margin: 0;
	color: var(--sky-danger);
	font-size: var(--sky-text-body);
}
.pin__keys {
	display: grid;
	grid-template-columns: repeat(3, 96px);
	gap: var(--sky-hit-gap);
}
</style>
