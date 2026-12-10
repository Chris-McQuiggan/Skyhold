<script setup lang="ts">
/**
 * On-device prompt for pending non-UI requests (design 4.1): names the action and its source,
 * appears in the adult zone, and only the UI can answer it.
 */
import type { PendingConfirmation, ZoneSpans } from "@skyhold/core";
import { SkyButton } from "@skyhold/ui-kit";
import { useI18n } from "vue-i18n";
import type { EntitiesState } from "@skyhold/sdk";
import { useCoreState, useInvoke } from "../bridge/useCore";
import { useCapability } from "../capabilities";

const { t } = useI18n();
const invoke = useInvoke();
const pending = useCoreState<PendingConfirmation[]>(
	"notifications.confirmations",
	[],
);
const zones = useCoreState<ZoneSpans | null>("layout.zones", null);
const sourceLabel = (p: PendingConfirmation) => t(`common.source.${p.channel}`);
const entities = useCapability("entities");
/** What the request would do, in words: an entity action names the entity. */
function actionLabel(p: PendingConfirmation): string {
	if (p.commandId !== "entities.call") return p.commandId;
	const { entity, action } = p.args as { entity: string; action: string };
	const name =
		(entities.data.value as EntitiesState | null)?.entities.find(
			(e) => e.id === entity,
		)?.name ?? entity;
	return t("common.confirm.entity", {
		action: action.replace(/_/g, " "),
		name,
	});
}
</script>

<template>
	<div
		v-if="pending.length"
		class="confirm"
		data-covers-web
		:style="{ insetBlockStart: `${zones?.adult.topPx ?? 480}px` }"
		role="alertdialog"
	>
		<div v-for="p in pending" :key="p.requestId" class="confirm__item">
			<div>
				<strong>{{ t("common.confirm.title") }}</strong>
				<p>
					{{
						t("common.confirm.body", {
							source: sourceLabel(p),
							action: actionLabel(p),
						})
					}}
				</p>
			</div>
			<div class="confirm__actions">
				<SkyButton
					:label="t('common.confirm.deny')"
					@click="invoke('confirmation.reject', { requestId: p.requestId })"
				/>
				<SkyButton
					variant="primary"
					:label="t('common.confirm.allow')"
					@click="invoke('confirmation.approve', { requestId: p.requestId })"
				/>
			</div>
		</div>
	</div>
</template>

<style scoped>
.confirm {
	position: absolute;
	inset-inline: var(--sky-space-3);
	z-index: 35;
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
}
.confirm__item {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
	gap: var(--sky-space-2);
	padding: var(--sky-space-3);
	border: 4px solid var(--sky-accent);
	border-radius: var(--sky-radius-l);
	background: var(--sky-surface);
	color: var(--sky-text);
	font-size: var(--sky-text-body);
	box-shadow: var(--sky-elevation-2);
}
.confirm__item p {
	margin: var(--sky-space-1) 0 0;
}
.confirm__actions {
	display: flex;
	gap: var(--sky-hit-gap);
}
</style>
