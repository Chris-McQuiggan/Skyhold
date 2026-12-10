<script setup lang="ts">
/**
 * Month: whole weeks from the locale's first day. A cell shows as many events as fit, then
 * "+n more" (design 8.3). Tapping a day opens it in day view. In a cell too short for an event
 * under its date (a short frame), the day's one event stands beside the date, or its events as
 * calendar markers when there are more.
 *
 * The ambient element shows calendar markers (colour and initial) by default. With **Show event
 * titles** on, each event is one truncated line beside its marker, at one text size for the whole
 * grid that shrinks to fit the busiest day, down to the configured minimum (ADR-024).
 */
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useWidget } from "../context";
import { eventsOnDay, monthGrid } from "./model";
import { eventsShown, fitMonthTitles } from "./monthFit";
import type { ViewProps } from "./props";

/** The ambient element's normal event size; titles never grow past it. */
const AMBIENT_TITLE_MAX_PX = 24;
const LINE_HEIGHT = 1.25;
/** Vertical padding of an event line (2 px) and the gap to the next (2 px). */
const LINE_PADDING_PX = 4;
/** Markers shown per day without titles, before "+n". */
const MARKERS_PER_CELL = 3;
/** One event line in the widget: 13 px text at 1.25, 2 px padding, 2 px gap. */
const APP_LINE_PX = 20;

const props = defineProps<ViewProps>();
const emit = defineEmits<{ pickDay: [date: Temporal.PlainDate] }>();
const { t } = useI18n();
// The ambient element's own settings (ADR-025); the full widget shows markers.
const { options } = useWidget();
const titles = computed(
	() => props.compact && options.value.monthTitles === true,
);

const weeks = computed(() =>
	monthGrid(props.anchor, props.firstDay).map((week) =>
		week.map((date) => ({
			date,
			events: eventsOnDay(props.events, date, props.timeZone),
		})),
	),
);
const weekdays = computed(
	() =>
		weeks.value[0]?.map((c) =>
			c.date.toLocaleString(props.locale, { weekday: "narrow" }),
		) ?? [],
);
const perCell = computed(() =>
	props.compact ? MARKERS_PER_CELL : weeks.value.length > 5 ? 2 : 3,
);

// ---- Fitting events to the cell -----------------------------------------------------------
// The ambient element fits its titles' size (titles on); the widget fits its event lines, and
// moves them beside the date when none fits below it.
const root = ref<HTMLElement | null>(null);
const cellHeightPx = ref(0);
let observer: ResizeObserver | undefined;
function measure() {
	const cell = root.value?.querySelector<HTMLElement>(".month__cell");
	const date = cell?.querySelector<HTMLElement>(".month__date");
	if (!cell || !date) return;
	const style = getComputedStyle(cell);
	const padding =
		parseFloat(style.paddingBlockStart || "0") +
		parseFloat(style.paddingBlockEnd || "0");
	cellHeightPx.value = Math.max(
		0,
		cell.clientHeight - padding - date.offsetHeight - 2,
	);
}
watch(
	[root, titles],
	([el, on]) => {
		observer?.disconnect();
		if (!el || (props.compact && !on) || typeof ResizeObserver === "undefined")
			return;
		observer = new ResizeObserver(measure);
		observer.observe(el);
		measure();
	},
	{ immediate: true },
);
onBeforeUnmount(() => observer?.disconnect());

const fit = computed(() =>
	fitMonthTitles({
		cellHeightPx: cellHeightPx.value,
		busiest: Math.max(
			0,
			...weeks.value.flatMap((w) => w.map((c) => c.events.length)),
		),
		maxPx: AMBIENT_TITLE_MAX_PX,
		minPx: Number(options.value.monthMinTitlePx ?? 12),
		lineHeight: LINE_HEIGHT,
		linePaddingPx: LINE_PADDING_PX,
	}),
);
/** The widget's cells have no room for an event line under the date. */
const inline = computed(
	() =>
		!props.compact &&
		cellHeightPx.value > 0 &&
		cellHeightPx.value + 2 < APP_LINE_PX,
);
/** Event lines that fit under the date in the widget: as measured, else the usual few. */
const appLines = computed(() =>
	cellHeightPx.value > 0
		? Math.floor((cellHeightPx.value + 2) / APP_LINE_PX)
		: perCell.value + 1,
);
const shownIn = (count: number) => {
	if (titles.value) return eventsShown(count, fit.value.lines);
	if (props.compact) return Math.min(count, perCell.value);
	if (inline.value)
		return count <= MARKERS_PER_CELL ? count : MARKERS_PER_CELL - 1;
	return eventsShown(count, appLines.value);
};
</script>

<template>
	<div
		ref="root"
		class="month"
		:class="{ 'month--compact': compact, 'month--titles': titles }"
		:style="{
			gridTemplateRows: `auto repeat(${weeks.length}, minmax(0, 1fr))`,
			'--title-size': `${fit.sizePx}px`,
		}"
	>
		<div v-for="(w, i) in weekdays" :key="`h${i}`" class="month__weekday">
			{{ w }}
		</div>
		<template v-for="week in weeks" :key="week[0]!.date.toString()">
			<button
				v-for="cell in week"
				:key="cell.date.toString()"
				type="button"
				class="month__cell"
				:class="{
					'month__cell--other': cell.date.month !== anchor.month,
					'month__cell--today': cell.date.equals(today),
					'month__cell--inline': inline,
				}"
				@click="emit('pickDay', cell.date)"
			>
				<span class="month__date">{{ cell.date.day }}</span>
				<template v-if="titles">
					<span
						v-for="e in cell.events.slice(0, shownIn(cell.events.length))"
						:key="e.event.id"
						class="month__title"
					>
						<span
							class="month__marker"
							:style="{ background: meta[e.event.calendarId]?.color }"
							:title="meta[e.event.calendarId]?.name"
							>{{ meta[e.event.calendarId]?.initial }}</span
						>
						<span class="month__title-text">{{ e.event.title }}</span>
					</span>
				</template>
				<span v-else-if="compact" class="month__markers">
					<span
						v-for="e in cell.events.slice(0, shownIn(cell.events.length))"
						:key="e.event.id"
						class="month__marker"
						:style="{ background: meta[e.event.calendarId]?.color }"
						:title="meta[e.event.calendarId]?.name"
						>{{ meta[e.event.calendarId]?.initial }}</span
					>
				</span>
				<!-- Beside the date: one event's title, or markers when there are more. -->
				<span
					v-else-if="inline && cell.events.length > 1"
					class="month__markers month__markers--inline"
				>
					<span
						v-for="e in cell.events.slice(0, shownIn(cell.events.length))"
						:key="e.event.id"
						class="month__marker"
						:style="{ background: meta[e.event.calendarId]?.color }"
						:title="e.event.title"
						>{{ meta[e.event.calendarId]?.initial }}</span
					>
					<span
						v-if="cell.events.length > shownIn(cell.events.length)"
						class="month__more"
						>{{
							t("data.moreEventsShort", {
								count: cell.events.length - shownIn(cell.events.length),
							})
						}}</span
					>
				</span>
				<template v-else>
					<span
						v-for="e in cell.events.slice(0, shownIn(cell.events.length))"
						:key="e.event.id"
						class="month__event"
						:style="{ '--cal': meta[e.event.calendarId]?.color }"
						>{{ e.event.title }}</span
					>
				</template>
				<span
					v-if="!inline && cell.events.length > shownIn(cell.events.length)"
					class="month__more"
					>{{
						t("data.moreEvents", {
							count: cell.events.length - shownIn(cell.events.length),
						})
					}}</span
				>
			</button>
		</template>
	</div>
</template>

<style scoped>
.month {
	display: grid;
	grid-template-columns: repeat(7, minmax(0, 1fr));
	gap: 3px;
	block-size: 100%;
}
.month__weekday {
	text-align: center;
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
.month__cell {
	display: flex;
	flex-direction: column;
	align-items: stretch;
	gap: 2px;
	min-block-size: 0;
	padding: 3px;
	overflow: hidden;
	border: 0;
	border-radius: var(--sky-radius-s);
	background: var(--sky-surface-muted);
	color: var(--sky-text);
	font: inherit;
	text-align: start;
	cursor: pointer;
}
/* Too short for an event under the date: the events stand beside it. */
.month__cell--inline {
	flex-direction: row;
	align-items: center;
	gap: 4px;
}
.month__cell--inline .month__date {
	flex: none;
}
.month__cell--inline .month__event {
	flex: 1;
	min-inline-size: 0;
}
.month__markers--inline {
	flex-wrap: nowrap;
	align-items: center;
	min-inline-size: 0;
	overflow: hidden;
}
.month__cell--other {
	opacity: 0.45;
}
.month__cell--today {
	outline: 3px solid var(--sky-accent);
	outline-offset: -3px;
}
.month__date {
	font-size: var(--sky-text-small);
	font-weight: var(--sky-weight-bold);
}
.month__cell--today .month__date {
	color: var(--sky-accent);
}
.month__event {
	padding: 1px 4px;
	border-inline-start: 4px solid var(--cal);
	border-radius: 3px;
	background: var(--sky-surface);
	font-size: 13px;
	line-height: 1.25;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}
.month__markers {
	display: flex;
	flex-wrap: wrap;
	gap: 3px;
}
/* Colour plus initial, so calendars are told apart without colour alone (design 8.3). */
.month__marker {
	flex: none;
	display: inline-grid;
	place-items: center;
	min-inline-size: 1.4em;
	block-size: 1.4em;
	border-radius: 4px;
	color: #fff;
	font-size: 13px;
	font-weight: var(--sky-weight-bold);
	line-height: 1;
}
.month__title {
	display: flex;
	align-items: center;
	gap: 4px;
	min-inline-size: 0;
	padding-block: 1px;
	font-size: var(--title-size);
	line-height: 1.25;
}
.month__title .month__marker {
	font-size: calc(var(--title-size) * 0.75);
}
.month__title-text {
	min-inline-size: 0;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}
.month--titles .month__more {
	font-size: var(--title-size);
	line-height: 1.25;
}
.month__more {
	font-size: 12px;
	color: var(--sky-text-muted);
}
.month--compact .month__date {
	font-size: 15px;
}
</style>
