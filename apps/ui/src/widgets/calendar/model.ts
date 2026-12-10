/**
 * Calendar model for the agenda, day, week and month views (design 8.3), with Temporal in the
 * configured time zone and the locale's first day of the week (ADR-007). Pure functions only.
 */
import type { CalendarEvent } from "@skyhold/sdk";

export const CALENDAR_VIEWS = ["agenda", "day", "week", "month"] as const;
export type CalendarView = (typeof CALENDAR_VIEWS)[number];

export interface DayEvent {
	event: CalendarEvent;
	/** Null for all-day events and for the continuation of a timed event from an earlier day. */
	start: Temporal.PlainTime | null;
	end: Temporal.PlainTime | null;
	allDay: boolean;
}

/** ISO weekday (1 = Monday) the week starts on in this locale. */
export function firstDayOfWeek(locale: string): number {
	try {
		const l = new Intl.Locale(locale) as Intl.Locale & {
			getWeekInfo?: () => { firstDay: number };
			weekInfo?: { firstDay: number };
		};
		return l.getWeekInfo?.().firstDay ?? l.weekInfo?.firstDay ?? 1;
	} catch {
		return 1;
	}
}

export function startOfWeek(
	date: Temporal.PlainDate,
	firstDay: number,
): Temporal.PlainDate {
	return date.subtract({ days: (date.dayOfWeek - firstDay + 7) % 7 });
}

/** The days of the week containing `date`. */
export function weekDays(
	date: Temporal.PlainDate,
	firstDay: number,
): Temporal.PlainDate[] {
	const start = startOfWeek(date, firstDay);
	return Array.from({ length: 7 }, (_, i) => start.add({ days: i }));
}

/** Whole weeks covering the month of `date` (5 or 6 rows of 7 days). */
export function monthGrid(
	date: Temporal.PlainDate,
	firstDay: number,
): Temporal.PlainDate[][] {
	const first = date.with({ day: 1 });
	const last = date.with({ day: date.daysInMonth });
	const weeks: Temporal.PlainDate[][] = [];
	for (
		let d = startOfWeek(first, firstDay);
		Temporal.PlainDate.compare(d, last) <= 0;
		d = d.add({ days: 7 })
	)
		weeks.push(Array.from({ length: 7 }, (_, i) => d.add({ days: i })));
	return weeks;
}

interface Span {
	startDate: Temporal.PlainDate;
	endDate: Temporal.PlainDate;
	start: Temporal.ZonedDateTime | null;
	end: Temporal.ZonedDateTime | null;
}

function span(event: CalendarEvent, timeZone: string): Span | null {
	try {
		if (event.allDay) {
			const startDate = Temporal.PlainDate.from(event.start.slice(0, 10));
			// All-day end dates are exclusive.
			let endDate = Temporal.PlainDate.from(event.end.slice(0, 10)).subtract({
				days: 1,
			});
			if (Temporal.PlainDate.compare(endDate, startDate) < 0)
				endDate = startDate;
			return { startDate, endDate, start: null, end: null };
		}
		const start = Temporal.Instant.from(event.start).toZonedDateTimeISO(
			timeZone,
		);
		const end = Temporal.Instant.from(event.end).toZonedDateTimeISO(timeZone);
		// An event ending exactly at midnight does not appear on the next day.
		const lastMoment =
			Temporal.ZonedDateTime.compare(end, start) > 0
				? end.subtract({ nanoseconds: 1 })
				: start;
		return {
			startDate: start.toPlainDate(),
			endDate: lastMoment.toPlainDate(),
			start,
			end,
		};
	} catch {
		return null;
	}
}

/** Events on one local day: all-day first, then by start time. */
export function eventsOnDay(
	events: CalendarEvent[],
	date: Temporal.PlainDate,
	timeZone: string,
): DayEvent[] {
	const out: DayEvent[] = [];
	for (const event of events) {
		const s = span(event, timeZone);
		if (!s) continue;
		if (
			Temporal.PlainDate.compare(date, s.startDate) < 0 ||
			Temporal.PlainDate.compare(date, s.endDate) > 0
		)
			continue;
		if (event.allDay || !s.start || !s.end) {
			out.push({ event, start: null, end: null, allDay: true });
			continue;
		}
		const startsToday = s.startDate.equals(date);
		const endsToday = s.endDate.equals(date);
		out.push({
			event,
			start: startsToday ? s.start.toPlainTime() : null,
			end: endsToday ? s.end.toPlainTime() : null,
			allDay: !startsToday && !endsToday,
		});
	}
	return out.sort((a, b) => {
		if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
		const at = a.start ?? Temporal.PlainTime.from("00:00");
		const bt = b.start ?? Temporal.PlainTime.from("00:00");
		return (
			Temporal.PlainTime.compare(at, bt) ||
			a.event.title.localeCompare(b.event.title)
		);
	});
}

export interface PlacedEvent extends DayEvent {
	/** Minutes from midnight. */
	top: number;
	bottom: number;
	lane: number;
	lanes: number;
}

/** Timed events of a day placed on a time grid, overlapping events side by side in lanes. */
export function placeOnTimeGrid(dayEvents: DayEvent[]): PlacedEvent[] {
	const timed = dayEvents
		.filter((e) => !e.allDay)
		.map((e) => {
			const top = e.start ? e.start.hour * 60 + e.start.minute : 0;
			const bottom = e.end
				? Math.max(top + 15, e.end.hour * 60 + e.end.minute)
				: 24 * 60;
			return { ...e, top, bottom, lane: 0, lanes: 1 };
		})
		.sort((a, b) => a.top - b.top || b.bottom - a.bottom);
	// Group events that overlap transitively, then give each a free lane within its group.
	let group: PlacedEvent[] = [];
	let groupEnd = -1;
	const flush = () => {
		const lanes = Math.max(1, ...group.map((g) => g.lane + 1));
		for (const g of group) g.lanes = lanes;
		group = [];
	};
	for (const e of timed) {
		if (e.top >= groupEnd) flush();
		const used = new Set(
			group.filter((g) => g.bottom > e.top).map((g) => g.lane),
		);
		let lane = 0;
		while (used.has(lane)) lane++;
		e.lane = lane;
		group.push(e);
		groupEnd = Math.max(groupEnd, e.bottom);
	}
	flush();
	return timed;
}

/** Move the anchor date by one step of the view. */
export function step(
	view: CalendarView,
	date: Temporal.PlainDate,
	direction: 1 | -1,
): Temporal.PlainDate {
	switch (view) {
		case "day":
			return date.add({ days: direction });
		case "week":
		case "agenda":
			return date.add({ weeks: direction });
		case "month":
			return date.add({ months: direction }).with({ day: 1 });
	}
}
