<script setup lang="ts">
/** Shown for a layout element whose capability has no provider yet (development harness only). */
import { SkyIcon } from "@skyhold/ui-kit";
import { useI18n } from "vue-i18n";
import { useWidget } from "./context";

const { t } = useI18n();
const { instance, type } = useWidget();
</script>

<template>
	<div class="placeholder">
		<SkyIcon :name="type?.icon ?? 'square'" :size="48" />
		<div class="placeholder__name">{{ t(`widgets.${instance.type}`) }}</div>
		<div class="placeholder__hint">{{ t("common.noProvider") }}</div>
	</div>
</template>

<style scoped>
.placeholder {
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: var(--sky-space-1);
	block-size: 100%;
	box-sizing: border-box;
	border: 2px dashed var(--sky-border);
	border-radius: var(--sky-radius-l);
	color: var(--sky-text-muted);
	text-align: center;
	padding: var(--sky-space-2);
}
.placeholder__name {
	font-size: var(--sky-text-large);
	font-weight: var(--sky-weight-bold);
	color: var(--sky-text);
}
.placeholder__hint {
	font-size: var(--sky-text-small);
}
</style>
