<script setup lang="ts">
/** Week: seven columns from the locale's first day, each listing its events; today highlighted. */
import type { CalendarEvent } from "@skyhold/sdk";
import { SkyScrollArea } from "@skyhold/ui-kit";
import { computed } from "vue";
import { formatPlainTime } from "../../time";
import { eventsOnDay, weekDays } from "./model";
import type { ViewProps } from "./props";

const props = defineProps<ViewProps>();
const emit = defineEmits<{
	select: [event: CalendarEvent];
	pickDay: [date: Temporal.PlainDate];
}>();

const days = computed(() =>
	weekDays(props.anchor, props.firstDay).map((date) => ({
		date,
		events: eventsOnDay(props.events, date, props.timeZone),
	})),
);
const time = (tm: Temporal.PlainTime | null) =>
	tm ? formatPlainTime(tm, props.locale) : "";
</script>

<template>
	<div class="week">
		<section
			v-for="d in days"
			:key="d.date.toString()"
			class="week__day"
			:class="{ 'week__day--today': d.date.equals(today) }"
		>
			<button type="button" class="week__head" @click="emit('pickDay', d.date)">
				<span class="week__weekday">{{
					d.date.toLocaleString(locale, { weekday: "short" })
				}}</span>
				<span class="week__date">{{ d.date.day }}</span>
			</button>
			<SkyScrollArea class="week__scroll">
				<div class="week__events">
					<button
						v-for="e in d.events"
						:key="e.event.id"
						type="button"
						class="week__event"
						:class="{ 'week__event--allday': e.allDay || !e.start }"
						:style="{ '--cal': meta[e.event.calendarId]?.color }"
						@click="emit('select', e.event)"
					>
						<span v-if="!compact && e.start" class="week__time">{{
							time(e.start)
						}}</span>
						<span class="week__title">{{ e.event.title }}</span>
					</button>
				</div>
			</SkyScrollArea>
		</section>
	</div>
</template>

<style scoped>
.week {
	display: grid;
	grid-template-columns: repeat(7, minmax(0, 1fr));
	gap: 4px;
	block-size: 100%;
}
.week__day {
	display: flex;
	flex-direction: column;
	min-block-size: 0;
	border-radius: var(--sky-radius-s);
	background: var(--sky-surface-muted);
	overflow: hidden;
}
.week__day--today {
	outline: 3px solid var(--sky-accent);
	outline-offset: -3px;
}
.week__head {
	display: flex;
	flex-direction: column;
	align-items: center;
	padding: 4px 0;
	border: 0;
	background: none;
	color: var(--sky-text);
	font: inherit;
	cursor: pointer;
}
.week__weekday {
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
.week__date {
	font-size: var(--sky-text-large);
	font-weight: var(--sky-weight-bold);
}
.week__day--today .week__date {
	color: var(--sky-accent);
}
.week__scroll {
	flex: 1;
}
.week__events {
	display: flex;
	flex-direction: column;
	gap: 3px;
	padding: 3px;
}
.week__event {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	padding: 3px 5px;
	border: 0;
	border-inline-start: 4px solid var(--cal);
	border-radius: 4px;
	background: var(--sky-surface);
	color: var(--sky-text);
	font: inherit;
	font-size: 15px;
	line-height: 1.2;
	text-align: start;
	cursor: pointer;
}
.week__event--allday {
	background: var(--cal);
	color: #fff;
}
.week__time {
	font-size: 13px;
	color: var(--sky-text-muted);
	font-variant-numeric: tabular-nums;
}
.week__title {
	overflow: hidden;
	display: -webkit-box;
	-webkit-line-clamp: 2;
	-webkit-box-orient: vertical;
	overflow-wrap: anywhere;
}
</style>
