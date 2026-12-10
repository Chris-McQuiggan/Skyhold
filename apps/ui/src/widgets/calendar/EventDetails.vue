<script setup lang="ts">
/** Details of a tapped event (design 8.3): read-only in v1. */
import type { CalendarEvent } from "@skyhold/sdk";
import { SkyButton, SkyDialog, SkyScrollArea } from "@skyhold/ui-kit";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { useSettings } from "../../settings";
import type { CalendarMeta } from "./meta";

const props = defineProps<{
	event: CalendarEvent | null;
	meta: Record<string, CalendarMeta>;
}>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const settings = useSettings();

const when = computed(() => {
	const e = props.event;
	if (!e) return "";
	const { locale, timeZone } = settings.value;
	if (e.allDay) {
		const start = Temporal.PlainDate.from(e.start.slice(0, 10));
		const end = Temporal.PlainDate.from(e.end.slice(0, 10)).subtract({
			days: 1,
		});
		const fmt = (d: Temporal.PlainDate) =>
			d.toLocaleString(locale, {
				weekday: "long",
				day: "numeric",
				month: "long",
			});
		return Temporal.PlainDate.compare(end, start) > 0
			? t("data.calendar.timeRange", { start: fmt(start), end: fmt(end) })
			: `${fmt(start)} · ${t("data.allDay")}`;
	}
	const start = Temporal.Instant.from(e.start).toZonedDateTimeISO(timeZone);
	const end = Temporal.Instant.from(e.end).toZonedDateTimeISO(timeZone);
	const sameDay = start.toPlainDate().equals(end.toPlainDate());
	const full = {
		weekday: "long",
		day: "numeric",
		month: "long",
		hour: "2-digit",
		minute: "2-digit",
	} as const;
	return t("data.calendar.timeRange", {
		start: start.toLocaleString(locale, full),
		end: end.toLocaleString(
			locale,
			sameDay ? { hour: "2-digit", minute: "2-digit" } : full,
		),
	});
});
</script>

<template>
	<SkyDialog :open="!!event" :title="event?.title ?? ''" @close="emit('close')">
		<dl v-if="event" class="details">
			<dt>{{ t("data.calendar.details.when") }}</dt>
			<dd>{{ when }}</dd>
			<template v-if="event.location">
				<dt>{{ t("data.calendar.details.where") }}</dt>
				<dd>{{ event.location }}</dd>
			</template>
			<dt>{{ t("data.calendar.details.calendar") }}</dt>
			<dd>
				<span
					class="details__badge"
					:style="{ background: meta[event.calendarId]?.color }"
					>{{ meta[event.calendarId]?.initial }}</span
				>
				{{ meta[event.calendarId]?.name ?? event.calendarId }}
			</dd>
			<dd v-if="event.description" class="details__description">
				<SkyScrollArea class="details__scroll">
					<div>{{ event.description }}</div>
				</SkyScrollArea>
			</dd>
		</dl>
		<template #actions>
			<SkyButton
				variant="primary"
				:label="t('data.calendar.details.close')"
				@click="emit('close')"
			/>
		</template>
	</SkyDialog>
</template>

<style scoped>
.details {
	display: grid;
	grid-template-columns: auto 1fr;
	gap: var(--sky-space-1) var(--sky-space-3);
	margin: 0;
	min-inline-size: min(70vw, 640px);
}
.details dt {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
	align-self: center;
}
.details dd {
	margin: 0;
	display: flex;
	align-items: center;
	gap: var(--sky-space-1);
}
.details__badge {
	display: grid;
	place-items: center;
	inline-size: 32px;
	block-size: 32px;
	border-radius: 50%;
	color: #fff;
	font-size: var(--sky-text-small);
	font-weight: var(--sky-weight-bold);
}
.details__description {
	grid-column: 1 / -1;
	white-space: pre-line;
	font-size: var(--sky-text-small);
}
.details__scroll {
	max-block-size: 40vh;
}
</style>
