<script setup lang="ts">
/**
 * Calendar widget (design 8.1 element, 8.3 widget). The ambient element shows the view chosen in
 * its element settings (`view`, ADR-025) for today; the full widget starts on the agenda. The full widget can switch between agenda, day, week and
 * month with one tap, move with Previous, Today and Next (a sideways swipe is a shortcut for
 * them), and keeps its view and date in the resume snapshot. Tapping an event shows its details.
 */
import type { CalendarEvent } from "@skyhold/sdk";
import { SkyButton, SkyTabs } from "@skyhold/ui-kit";
import { computed, provide, ref, type Component } from "vue";
import { useI18n } from "vue-i18n";
import { formatAge, useCapability } from "../../capabilities";
import { useSettings } from "../../settings";
import { useNow } from "../../time";
import { useSideNav, useWidget, WIDGET_CONTEXT } from "../context";
import ElementPlaceholder from "../ElementPlaceholder.vue";
import AgendaView from "./AgendaView.vue";
import DayView from "./DayView.vue";
import EventDetails from "./EventDetails.vue";
import { calendarMeta } from "./meta";
import {
	CALENDAR_VIEWS,
	firstDayOfWeek,
	step,
	type CalendarView,
} from "./model";
import MonthView from "./MonthView.vue";
import WeekView from "./WeekView.vue";

const VIEWS: Record<CalendarView, Component> = {
	agenda: AgendaView,
	day: DayView,
	week: WeekView,
	month: MonthView,
};
const SWIPE_PX = 80;

const { t } = useI18n();
const settings = useSettings();
const now = useNow();
const widget = useWidget();
const { instance, options, saveSnapshot } = widget;
// A view reports its own content height; the frame needs the calendar's, padding included.
const root = ref<HTMLElement | null>(null);
const body = ref<HTMLElement | null>(null);
provide(WIDGET_CONTEXT, {
	...widget,
	reportContentHeight: (px) =>
		widget.reportContentHeight(
			px === null || !root.value || !body.value
				? px
				: px + root.value.offsetHeight - body.value.offsetHeight,
		),
});
const calendar = useCapability("calendar.events");
const compact = computed(() => instance.value.element);
const sideNav = useSideNav();
const today = computed(() =>
	now.value.toZonedDateTimeISO(settings.value.timeZone).toPlainDate(),
);
const snapshot = computed(
	() =>
		(instance.value.snapshot ?? {}) as { view?: CalendarView; anchor?: string },
);

const view = computed<CalendarView>(() => {
	const saved = compact.value ? undefined : snapshot.value.view;
	if (saved && CALENDAR_VIEWS.includes(saved)) return saved;
	const chosen = options.value.view as CalendarView | undefined;
	return chosen && CALENDAR_VIEWS.includes(chosen) ? chosen : "agenda";
});
const anchor = computed(() => {
	if (compact.value || !snapshot.value.anchor) return today.value;
	try {
		return Temporal.PlainDate.from(snapshot.value.anchor);
	} catch {
		return today.value;
	}
});
const meta = computed(() => calendarMeta(calendar.data.value?.calendars ?? []));
const selected = ref<CalendarEvent | null>(null);

function show(next: { view?: CalendarView; anchor?: Temporal.PlainDate }) {
	saveSnapshot({
		view: next.view ?? view.value,
		anchor: (next.anchor ?? anchor.value).toString(),
	});
}
const move = (direction: 1 | -1) =>
	show({ anchor: step(view.value, anchor.value, direction) });
const tabs = computed(() =>
	CALENDAR_VIEWS.map((id) => ({ id, label: t(`data.calendar.views.${id}`) })),
);
const selectedView = computed({
	get: () => view.value,
	set: (v: string) => show({ view: v as CalendarView }),
});

/** The period being shown, for the heading. */
const title = computed(() => {
	const a = anchor.value;
	const locale = settings.value.locale;
	switch (view.value) {
		case "day":
			return a.toLocaleString(locale, {
				weekday: "long",
				day: "numeric",
				month: "long",
			});
		case "month":
			return a.toLocaleString(locale, { month: "long", year: "numeric" });
		default:
			return a.toLocaleString(locale, { day: "numeric", month: "long" });
	}
});

let swipe: { x: number; y: number } | null = null;
const down = (e: PointerEvent) => (swipe = { x: e.clientX, y: e.clientY });
function up(e: PointerEvent) {
	if (!swipe || compact.value) return;
	const dx = e.clientX - swipe.x;
	const dy = e.clientY - swipe.y;
	swipe = null;
	if (Math.abs(dx) > SWIPE_PX && Math.abs(dx) > 2 * Math.abs(dy))
		move(dx < 0 ? 1 : -1);
}
</script>

<template>
	<ElementPlaceholder v-if="!calendar.data.value" />
	<div
		v-else
		ref="root"
		class="calendar"
		:class="{ 'calendar--app': !compact, 'side-nav': !compact && sideNav }"
	>
		<!-- Shown last (CSS order): navigation sits at the bottom, within reach; in an app, in a
		     column beside the content (useSideNav), the view tabs stacked above the paging row. -->
		<header
			v-if="!compact"
			class="calendar__head"
			:class="{ 'side-nav__nav': sideNav }"
		>
			<SkyTabs
				v-model="selectedView"
				:tabs="tabs"
				:vertical="sideNav"
				:label="t('data.calendar.viewsLabel')"
			/>
			<div class="calendar__nav">
				<SkyButton
					icon="chevronStart"
					round
					icon-only
					:label="t('data.calendar.previous')"
					class="calendar__flip"
					@click="move(-1)"
				/>
				<SkyButton
					:label="t('data.calendar.goToday')"
					:disabled="anchor.equals(today)"
					@click="show({ anchor: today })"
				/>
				<SkyButton
					icon="chevronEnd"
					round
					icon-only
					:label="t('data.calendar.next')"
					class="calendar__flip"
					@click="move(1)"
				/>
			</div>
		</header>
		<h2 v-if="!compact" class="calendar__title">{{ title }}</h2>
		<div ref="body" class="calendar__body" @pointerdown="down" @pointerup="up">
			<component
				:is="VIEWS[view]"
				:events="calendar.data.value.events"
				:meta="meta"
				:anchor="anchor"
				:today="today"
				:now="now"
				:locale="settings.locale"
				:time-zone="settings.timeZone"
				:first-day="firstDayOfWeek(settings.locale)"
				:compact="compact"
				@select="(e: CalendarEvent) => (selected = e)"
				@pick-day="
					(d: Temporal.PlainDate) =>
						compact ? undefined : show({ view: 'day', anchor: d })
				"
			/>
		</div>
		<p
			v-if="calendar.stale.value && calendar.updatedAt.value"
			class="calendar__age"
		>
			{{
				t("data.updated", {
					age: formatAge(
						calendar.updatedAt.value,
						now.epochMilliseconds,
						settings.locale,
					),
				})
			}}
		</p>
		<EventDetails
			v-if="!compact"
			:event="selected"
			:meta="meta"
			@close="selected = null"
		/>
	</div>
</template>

<style scoped>
.calendar {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
	block-size: 100%;
	box-sizing: border-box;
	padding: var(--sky-space-3);
	overflow: hidden;
	border-radius: var(--sky-radius-l);
	background: var(--sky-surface);
	color: var(--sky-text);
}
.calendar--app {
	padding: 0;
	background: none;
}
.calendar__head {
	display: flex;
	flex-direction: column-reverse;
	gap: var(--sky-space-1);
	order: 1;
	padding-block-start: var(--sky-space-1);
	border-block-start: 1px solid var(--sky-border);
}
/* In the side column the paging row keeps to its width: Today takes what the arrows leave. */
.calendar.side-nav .calendar__nav > :not(.calendar__flip) {
	flex: 1;
	min-inline-size: 0;
}
.calendar__nav {
	display: flex;
	align-items: center;
	gap: var(--sky-space-1);
}
.calendar__title {
	margin: 0;
	font-size: var(--sky-text-large);
}
/* Arrows point along the reading direction, so they flip for right-to-left locales. */
:global([dir="rtl"]) .calendar__flip {
	transform: scaleX(-1);
}
.calendar__body {
	flex: 1;
	min-block-size: 0;
	touch-action: pan-y;
}
.calendar__age {
	margin: 0;
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
</style>
