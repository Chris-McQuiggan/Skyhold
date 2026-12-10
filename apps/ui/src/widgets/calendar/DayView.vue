<script setup lang="ts">
/**
 * Day: all-day events on top, then a time grid with overlapping events side by side. The grid
 * opens scrolled to the current hour (today) or the first event.
 */
import type { CalendarEvent } from "@skyhold/sdk";
import { SkyScrollArea } from "@skyhold/ui-kit";
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { formatPlainTime } from "../../time";
import { eventsOnDay, placeOnTimeGrid } from "./model";
import type { ViewProps } from "./props";

const props = defineProps<ViewProps>();
const emit = defineEmits<{ select: [event: CalendarEvent] }>();
const { t } = useI18n();
const grid = ref<InstanceType<typeof SkyScrollArea> | null>(null);

const hourPx = computed(() => (props.compact ? 44 : 72));
const dayEvents = computed(() =>
	eventsOnDay(props.events, props.anchor, props.timeZone),
);
const allDay = computed(() => dayEvents.value.filter((e) => e.allDay));
const placed = computed(() => placeOnTimeGrid(dayEvents.value));
const hours = Array.from({ length: 24 }, (_, h) => h);
const nowMinutes = computed(() => {
	if (!props.anchor.equals(props.today)) return null;
	const z = props.now.toZonedDateTimeISO(props.timeZone);
	return z.hour * 60 + z.minute;
});
const hourLabel = (h: number) =>
	formatPlainTime(Temporal.PlainTime.from({ hour: h }), props.locale);
const time = (tm: Temporal.PlainTime | null) =>
	tm ? formatPlainTime(tm, props.locale) : "";

function scrollToFocus() {
	const focus = nowMinutes.value ?? placed.value[0]?.top ?? 8 * 60;
	const viewport = grid.value?.viewport;
	if (viewport)
		viewport.scrollTop = Math.max(0, (focus / 60 - 1) * hourPx.value);
}
onMounted(scrollToFocus);
watch(
	() => props.anchor.toString(),
	() => nextTick(scrollToFocus),
);
</script>

<template>
	<div class="day">
		<div v-if="allDay.length" class="day__allday">
			<button
				v-for="e in allDay"
				:key="e.event.id"
				type="button"
				class="pill"
				:style="{ background: meta[e.event.calendarId]?.color }"
				@click="emit('select', e.event)"
			>
				{{ meta[e.event.calendarId]?.initial }} · {{ e.event.title }}
			</button>
		</div>
		<SkyScrollArea ref="grid" class="day__grid">
			<div class="day__hours" :style="{ blockSize: `${24 * hourPx}px` }">
				<div
					v-for="h in hours"
					:key="h"
					class="day__hour"
					:style="{ insetBlockStart: `${h * hourPx}px` }"
				>
					<span>{{ hourLabel(h) }}</span>
				</div>
				<div
					v-if="nowMinutes !== null"
					class="day__now"
					:style="{ insetBlockStart: `${(nowMinutes / 60) * hourPx}px` }"
				/>
				<button
					v-for="p in placed"
					:key="p.event.id"
					type="button"
					class="day__event"
					:style="{
						insetBlockStart: `${(p.top / 60) * hourPx}px`,
						blockSize: `${Math.max(((p.bottom - p.top) / 60) * hourPx - 2, 28)}px`,
						insetInlineStart: `calc(var(--gutter) + (100% - var(--gutter)) * ${p.lane / p.lanes})`,
						inlineSize: `calc((100% - var(--gutter)) / ${p.lanes} - 4px)`,
						borderInlineStartColor: meta[p.event.calendarId]?.color,
					}"
					@click="emit('select', p.event)"
				>
					<strong>{{ p.event.title }}</strong>
					<span v-if="!compact"
						>{{ p.start ? time(p.start) : ""
						}}{{ p.end ? ` – ${time(p.end)}` : "" }}</span
					>
				</button>
			</div>
		</SkyScrollArea>
		<p v-if="!dayEvents.length" class="day__empty">{{ t("data.noEvents") }}</p>
	</div>
</template>

<style scoped>
.day {
	position: relative;
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
	block-size: 100%;
}
.day__allday {
	display: flex;
	flex-wrap: wrap;
	gap: 6px;
}
.pill {
	min-block-size: 40px;
	padding: 4px var(--sky-space-2);
	border: 0;
	border-radius: var(--sky-radius-s);
	color: #fff;
	font: inherit;
	font-size: var(--sky-text-small);
	font-weight: var(--sky-weight-medium);
	cursor: pointer;
}
.day__grid {
	flex: 1;
}
.day__hours {
	--gutter: 72px;
	position: relative;
}
.day__hour {
	position: absolute;
	inset-inline: 0;
	border-block-start: 1px solid var(--sky-border);
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
.day__hour span {
	display: inline-block;
	inline-size: var(--gutter);
	transform: translateY(-50%);
	background: var(--sky-surface);
	font-variant-numeric: tabular-nums;
}
.day__now {
	position: absolute;
	inset-inline: var(--gutter) 0;
	border-block-start: 3px solid var(--sky-danger);
	z-index: 2;
}
.day__event {
	position: absolute;
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	overflow: hidden;
	padding: 4px var(--sky-space-1);
	border: 0;
	border-inline-start: 6px solid;
	border-radius: var(--sky-radius-s);
	background: var(--sky-surface-muted);
	color: var(--sky-text);
	font: inherit;
	font-size: var(--sky-text-small);
	text-align: start;
	cursor: pointer;
}
.day__event strong {
	font-weight: var(--sky-weight-bold);
}
.day__empty {
	position: absolute;
	inset-block-start: 40%;
	inset-inline: 0;
	margin: 0;
	text-align: center;
	color: var(--sky-text-muted);
	pointer-events: none;
}
</style>
