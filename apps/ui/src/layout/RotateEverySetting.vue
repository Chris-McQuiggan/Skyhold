<script setup lang="ts">
/**
 * How long an element shows each item or page before it turns to the next by itself (ADR-025),
 * in fixed steps.
 */
import type { ElementOptions } from "@skyhold/core";
import { SkyButton } from "@skyhold/ui-kit";
import { computed } from "vue";
import { useI18n } from "vue-i18n";

const STEPS = [5, 10, 15, 20, 30, 45, 60, 120, 300];

const props = defineProps<{ options: ElementOptions; label: string }>();
const emit = defineEmits<{ save: [patch: ElementOptions] }>();
const { t } = useI18n();

const sec = computed(() => Number(props.options.rotateSec ?? 15));
const nextStep = (by: 1 | -1) =>
	by > 0
		? STEPS.find((s) => s > sec.value)
		: STEPS.findLast((s) => s < sec.value);
function nudge(by: 1 | -1) {
	const rotateSec = nextStep(by);
	if (rotateSec !== undefined) emit("save", { rotateSec });
}
</script>

<template>
	<div class="rotate-every">
		<span class="rotate-every__caption">{{ label }}</span>
		<div class="rotate-every__stepper">
			<SkyButton
				icon="minus"
				icon-only
				:label="t('layout.elementSettings.shorter')"
				:disabled="nextStep(-1) === undefined"
				@click="nudge(-1)"
			/>
			<span class="rotate-every__value">{{
				t("layout.elementSettings.seconds", { count: sec }, sec)
			}}</span>
			<SkyButton
				icon="plus"
				icon-only
				:label="t('layout.elementSettings.longer')"
				:disabled="nextStep(1) === undefined"
				@click="nudge(1)"
			/>
		</div>
	</div>
</template>

<style scoped>
.rotate-every {
	display: flex;
	flex-direction: column;
	gap: 6px;
}
.rotate-every__caption {
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
.rotate-every__stepper {
	display: flex;
	align-items: center;
	gap: var(--sky-hit-gap);
}
.rotate-every__value {
	min-inline-size: 8em;
	text-align: center;
}
</style>
