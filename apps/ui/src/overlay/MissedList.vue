<script setup lang="ts">
/** The missed list (design 4.4): opening it marks entries as seen. */
import type { MissedNotification } from "@skyhold/core";
import { SkyButton, SkyDialog } from "@skyhold/ui-kit";
import { watch } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../bridge/useCore";
import { useSettings } from "../settings";
import { formatTime } from "../time";

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const invoke = useInvoke();
const settings = useSettings();
const missed = useCoreState<{ items: MissedNotification[]; unseen: number }>(
	"notifications.missed",
	{ items: [], unseen: 0 },
);

watch(
	() => props.open,
	(open) => open && void invoke("notify.seen", {}),
);
const time = (ms: number) =>
	formatTime(
		Temporal.Instant.fromEpochMilliseconds(ms),
		settings.value.locale,
		settings.value.timeZone,
	);
</script>

<template>
	<SkyDialog
		:open="open"
		:title="t('notifications.missed')"
		@close="emit('close')"
	>
		<p v-if="!missed.items.length">{{ t("notifications.missedNone") }}</p>
		<ul class="missed">
			<li v-for="m in missed.items" :key="m.id">
				<time>{{ time(m.raisedAt) }}</time>
				<strong>{{ m.title }}</strong>
				<span v-if="m.body">{{ m.body }}</span>
			</li>
		</ul>
		<template #actions>
			<SkyButton
				variant="primary"
				:label="t('common.close')"
				@click="emit('close')"
			/>
		</template>
	</SkyDialog>
</template>

<style scoped>
.missed {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
	margin: 0;
	padding: 0;
	list-style: none;
}
.missed li {
	display: flex;
	flex-wrap: wrap;
	gap: var(--sky-space-2);
}
.missed time {
	font-variant-numeric: tabular-nums;
	color: var(--sky-text-muted);
}
</style>
