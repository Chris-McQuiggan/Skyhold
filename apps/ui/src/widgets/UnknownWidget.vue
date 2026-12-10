<script setup lang="ts">
/** Shown for a widget type this renderer has no component for. */
import { SkyIcon } from "@skyhold/ui-kit";
import { useI18n } from "vue-i18n";
import { useWidget } from "./context";

const { t } = useI18n();
const { instance, type } = useWidget();
</script>

<template>
	<div class="unknown-widget">
		<SkyIcon :name="type?.icon ?? 'square'" :size="96" />
		<p>
			{{ t("widgets.unknown", { name: t(`widgets.${instance.type}`) }) }}
		</p>
	</div>
</template>

<style scoped>
.unknown-widget {
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: var(--sky-space-2);
	block-size: 100%;
	color: var(--sky-text-muted);
	font-size: var(--sky-text-body);
	text-align: center;
}
</style>
