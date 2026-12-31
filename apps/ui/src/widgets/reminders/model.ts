/**
 * What the Reminders app and element show, and what its form makes of what somebody enters (design
 * 8.6), with Temporal in the household's time zone (ADR-007). Pure functions only.
 */
import {
	WEEKDAYS,
	type ComingReminder,
	type NewReminderKind,
	type ReminderFields,
	type ReminderKind,
	type RemindersState,
	type Weekday,
} from "@skyhold/sdk";

export const zoned = (at: string | number, timeZone: string) =>
	(typeof at === "number"
		? Temporal.Instant.fromEpochMilliseconds(at)
		: Temporal.Instant.from(at)
	).toZonedDateTimeISO(timeZone);

export interface ReminderDay {
	date: Temporal.PlainDate;
	items: ComingReminder[];
}

/** What is still to come, by day. A moment may pass before the provider takes one out. */
export function byDay(state: RemindersState, nowMs: number): ReminderDay[] {
	const days: ReminderDay[] = [];
	const coming = state.coming
		.filter((one) => Date.parse(one.at) > nowMs)
		.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
	for (const one of coming) {
		const date = zoned(one.at, state.timeZone).toPlainDate();
		if (!days.at(-1)?.date.equals(date)) days.push({ date, items: [] });
		days.at(-1)!.items.push(one);
	}
	return days;
}

export const isHere = (state: RemindersState, one: ComingReminder) =>
	state.rooms.some(({ id, here }) => here && one.rooms.includes(id));

export const roomNames = (state: RemindersState, one: ComingReminder) =>
	one.rooms.flatMap(
		(id) => state.rooms.find((room) => room.id === id)?.name ?? [],
	);

/** The days of the week in the locale's order. */
export function weekdays(firstDay: number): Weekday[] {
	return [...WEEKDAYS.slice(firstDay - 1), ...WEEKDAYS.slice(0, firstDay - 1)];
}

/** A day of the week by its name, such as "Monday" or "Mon". */
export function weekdayName(
	day: Weekday,
	locale: string,
	weekday: "long" | "short",
): string {
	// 1 January 2024 was a Monday.
	return new Temporal.PlainDate(
		2024,
		1,
		1 + WEEKDAYS.indexOf(day),
	).toLocaleString(locale, { weekday });
}

/** Every day, every weekday, or those that are named. */
export function daysKind(days: Weekday[]): "every" | "weekdays" | "some" {
	const on = new Set(days);
	if (on.size === 7) return "every";
	return on.size === 5 && !on.has("saturday") && !on.has("sunday")
		? "weekdays"
		: "some";
}

// ---- The form -------------------------------------------------------------------------------

export const MAX_TIME_DIGITS = 4;

/** A time as typed without a colon: "7" and "19" are hours, "730" is 7:30. Null when it is none. */
export function parseTime(digits: string): Temporal.PlainTime | null {
	if (!/^\d{1,4}$/.test(digits)) return null;
	const split = digits.length > 2 ? digits.length - 2 : digits.length;
	const hour = Number(digits.slice(0, split));
	const minute = Number(digits.slice(split) || "0");
	return hour < 24 && minute < 60 ? new Temporal.PlainTime(hour, minute) : null;
}

export interface Draft {
	kind: ReminderKind;
	text: string;
	/** As typed; see `parseTime`. */
	time: string;
	date: Temporal.PlainDate;
	/** It repeats on some days, or in a way that cannot be set here. */
	repeat: "once" | "weekly" | "other";
	days: Weekday[];
	/** Room ids; none is the whole home. */
	rooms: string[];
	person?: string;
}

const typed = (time: Temporal.PlainTime) =>
	time.toString({ smallestUnit: "minute" }).replace(":", "");

/** A new one: in this room, at the next full hour, for nobody in particular. */
export function newDraft(
	kind: NewReminderKind,
	state: RemindersState,
	nowMs: number,
): Draft {
	const at = zoned(nowMs, state.timeZone)
		.round({ smallestUnit: "hour", roundingMode: "floor" })
		.add({ hours: 1 });
	return {
		kind,
		text: "",
		time: typed(at.toPlainTime()),
		date: at.toPlainDate(),
		repeat: "once",
		days: [],
		rooms: state.rooms
			.filter((room) => room.here && (kind === "reminder" || room.alarms))
			.map(({ id }) => id),
	};
}

export function draftOf(one: ComingReminder, state: RemindersState): Draft {
	const at = zoned(one.at, state.timeZone);
	return {
		kind: one.kind,
		text: one.text ?? "",
		time: typed(at.toPlainTime()),
		date: at.toPlainDate(),
		repeat: !one.repeats ? "once" : one.days?.length ? "weekly" : "other",
		days: one.days ?? [],
		rooms: one.rooms,
		...(one.person ? { person: one.person } : {}),
	};
}

/** Why a draft cannot be saved as it is. */
export type DraftProblem = "text" | "time" | "past" | "days";

export function problemOf(
	draft: Draft,
	timeZone: string,
	nowMs: number,
): DraftProblem | null {
	if (draft.kind !== "alarm" && !draft.text.trim()) return "text";
	const time = parseTime(draft.time);
	if (!time) return "time";
	if (draft.repeat === "weekly") return draft.days.length ? null : "days";
	return draft.repeat === "once" &&
		draft.date.toZonedDateTime({ timeZone, plainTime: time })
			.epochMilliseconds <= nowMs
		? "past"
		: null;
}

/**
 * What a command says of a draft without a problem, with lists of its own, since a form's cannot cross
 * the bridge. `of` is the one that it changes.
 */
export function fieldsOf(draft: Draft, of?: ComingReminder): ReminderFields {
	const text = draft.text.trim();
	return {
		...(text ? { text } : {}),
		at: draft.date
			.toPlainDateTime(parseTime(draft.time)!)
			.toString({ smallestUnit: "minute" }),
		...(draft.repeat === "weekly"
			? { days: [...draft.days] }
			: draft.repeat === "once" && of?.repeats
				? { days: [] }
				: {}),
		rooms: [...draft.rooms],
		...(draft.kind === "reminder" && draft.person
			? { person: draft.person }
			: {}),
	};
}

/** Whether it repeats, or on which days, is changed: that can only be meant for every time. */
export function changesDays(draft: Draft, of: ComingReminder): boolean {
	const key = (days: readonly Weekday[]) =>
		WEEKDAYS.filter((day) => days.includes(day)).join();
	return (
		(draft.repeat !== "once") !== !!of.repeats ||
		key(draft.repeat === "weekly" ? draft.days : []) !== key(of.days ?? [])
	);
}

/** The week of days to choose from, `weeks` after the one that begins today. */
export const daysFrom = (today: Temporal.PlainDate, weeks: number) =>
	Array.from({ length: 7 }, (_, i) => today.add({ days: weeks * 7 + i }));
