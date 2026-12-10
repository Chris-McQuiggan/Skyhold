/**
 * Agenda grouping (design 8.1, 8.3) with Temporal in the configured time zone (ADR-007).
 * All-day and multi-day events appear on every day they cover; timed events on the day they
 * start, and on today while still running.
 */
import type { CalendarEvent } from "@skyhold/sdk";

export interface AgendaItem {
	id: string;
	calendarId: string;
	title: string;
	/** Local start time, or null for all-day events. */
	time: Temporal.PlainTime | null;
}

export interface AgendaDay {
	date: Temporal.PlainDate;
	items: AgendaItem[];
}

function span(
	event: CalendarEvent,
	timeZone: string,
): {
	startDate: Temporal.PlainDate;
	endDate: Temporal.PlainDate;
	startTime: Temporal.PlainTime | null;
	end: Temporal.ZonedDateTime | null;
} {
	if (event.allDay) {
		const startDate = Temporal.PlainDate.from(event.start.slice(0, 10));
		// All-day end dates are exclusive.
		const endDate = Temporal.PlainDate.from(event.end.slice(0, 10)).subtract({
			days: 1,
		});
		return {
			startDate,
			endDate:
				Temporal.PlainDate.compare(endDate, startDate) < 0
					? startDate
					: endDate,
			startTime: null,
			end: null,
		};
	}
	const start = Temporal.Instant.from(event.start).toZonedDateTimeISO(timeZone);
	const end = Temporal.Instant.from(event.end).toZonedDateTimeISO(timeZone);
	return {
		startDate: start.toPlainDate(),
		endDate: start.toPlainDate(),
		startTime: start.toPlainTime(),
		end,
	};
}

export function buildAgenda(
	events: CalendarEvent[],
	now: Temporal.Instant,
	timeZone: string,
	days: number,
): AgendaDay[] {
	const today = now.toZonedDateTimeISO(timeZone).toPlainDate();
	const result: AgendaDay[] = Array.from({ length: days }, (_, i) => ({
		date: today.add({ days: i }),
		items: [],
	}));
	for (const event of events) {
		let s;
		try {
			s = span(event, timeZone);
		} catch {
			continue;
		}
		for (const day of result) {
			const inRange =
				Temporal.PlainDate.compare(day.date, s.startDate) >= 0 &&
				Temporal.PlainDate.compare(day.date, s.endDate) <= 0;
			const runningToday =
				s.end !== null &&
				day.date.equals(today) &&
				Temporal.PlainDate.compare(s.startDate, today) < 0 &&
				Temporal.Instant.compare(s.end.toInstant(), now) > 0;
			if (!inRange && !runningToday) continue;
			// Finished timed events drop off today.
			if (
				s.end &&
				day.date.equals(today) &&
				Temporal.Instant.compare(s.end.toInstant(), now) <= 0
			)
				continue;
			day.items.push({
				id: event.id,
				calendarId: event.calendarId,
				title: event.title,
				time: runningToday ? null : s.startTime,
			});
		}
	}
	for (const day of result)
		day.items.sort((a, b) =>
			a.time === null
				? -1
				: b.time === null
					? 1
					: Temporal.PlainTime.compare(a.time, b.time),
		);
	return result;
}
