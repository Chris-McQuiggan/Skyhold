<script setup lang="ts">
/** Agenda: a list of days. The element shows today and what is coming; the widget lists two weeks. */
import { SkyScrollArea } from "@skyhold/ui-kit";
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { buildAgenda } from "./agenda";
import { eventsOnDay } from "./model";
import type { ViewProps } from "./props";
import type { CalendarEvent } from "@skyhold/sdk";
import { useNaturalHeight } from "../context";
import { formatPlainTime } from "../../time";

const props = defineProps<ViewProps>();
const emit = defineEmits<{ select: [event: CalendarEvent] }>();
const { t } = useI18n();

const days = computed(() => {
	if (props.compact)
		return buildAgenda(props.events, props.now, props.timeZone, 5)
			.filter((d, i) => i === 0 || d.items.length)
			.map((d) => ({
				date: d.date,
				items: d.items
					.map((i) => ({
						event: props.events.find((e) => e.id === i.id)!,
						time: i.time,
					}))
					.filter((i) => i.event),
			}));
	return Array.from({ length: 14 }, (_, i) => props.anchor.add({ days: i }))
		.map((date) => ({
			date,
			items: eventsOnDay(props.events, date, props.timeZone).map((e) => ({
				event: e.event,
				time: e.start,
			})),
		}))
		.filter((d) => d.items.length || d.date.equals(props.anchor));
});

function label(date: Temporal.PlainDate): string {
	const diff = props.today.until(date).days;
	if (diff === 0) return t("data.today");
	if (diff === 1) return t("data.tomorrow");
	return date.toLocaleString(props.locale, {
		weekday: "long",
		day: "numeric",
		month: "short",
	});
}
// An element set to scroll lets its frame do the scrolling, at the list's real height.
const content = ref<HTMLElement | null>(null);
useNaturalHeight(content);
const time = (tm: Temporal.PlainTime) => formatPlainTime(tm, props.locale);
</script>

<template>
	<SkyScrollArea class="agenda">
		<div ref="content" class="agenda__content">
			<template v-for="day in days" :key="day.date.toString()">
				<h3
					class="agenda__day"
					:class="{ 'agenda__day--today': day.date.equals(today) }"
				>
					{{ label(day.date) }}
				</h3>
				<p v-if="!day.items.length" class="agenda__empty">
					{{ t("data.noEvents") }}
				</p>
				<ul class="agenda__list">
					<li v-for="item in day.items" :key="`${day.date}-${item.event.id}`">
						<button
							type="button"
							class="agenda__item"
							@click="emit('select', item.event)"
						>
							<span
								class="badge"
								:style="{ background: meta[item.event.calendarId]?.color }"
								role="img"
								:aria-label="meta[item.event.calendarId]?.name"
								>{{ meta[item.event.calendarId]?.initial }}</span
							>
							<span class="agenda__time">{{
								item.time ? time(item.time) : t("data.allDay")
							}}</span>
							<span class="agenda__title">{{ item.event.title }}</span>
						</button>
					</li>
				</ul>
			</template>
		</div>
	</SkyScrollArea>
</template>

<style scoped>
.agenda {
	block-size: 100%;
}
.agenda__content {
	display: flow-root;
}
.agenda__day {
	margin: var(--sky-space-2) 0 var(--sky-space-1);
	font-size: var(--sky-text-body);
	text-transform: uppercase;
	letter-spacing: 0.04em;
	color: var(--sky-text-muted);
}
.agenda__day:first-child {
	margin-block-start: 0;
}
.agenda__day--today {
	color: var(--sky-accent);
}
.agenda__list {
	margin: 0;
	padding: 0;
	list-style: none;
}
.agenda__item {
	display: grid;
	grid-template-columns: 40px 5.5ch 1fr;
	align-items: center;
	gap: var(--sky-space-2);
	inline-size: 100%;
	padding-block: 6px;
	border: 0;
	background: none;
	color: inherit;
	font: inherit;
	font-size: var(--sky-text-body);
	text-align: start;
	cursor: pointer;
}
.badge {
	display: grid;
	place-items: center;
	inline-size: 40px;
	block-size: 40px;
	border-radius: 50%;
	color: #fff;
	font-size: var(--sky-text-small);
	font-weight: var(--sky-weight-bold);
}
.agenda__time {
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
	font-variant-numeric: tabular-nums;
}
.agenda__title {
	overflow: hidden;
	white-space: nowrap;
	text-overflow: ellipsis;
	font-weight: var(--sky-weight-medium);
}
.agenda__empty {
	margin: 0;
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
</style>
