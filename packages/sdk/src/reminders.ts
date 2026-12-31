/**
 * `reminders` capability, schema version 1 (design 8.6, ADR-051): alarms, reminders and requests for
 * later that a provider keeps, such as the voice assistant. It says which reminders are due where the hub is, and what is
 * coming. Somebody's answers and changes arrive at the provider as the core commands `reminders.done`,
 * `reminders.again`, `reminders.add`, `reminders.change` and `reminders.cancel`, routed to it as
 * `command.invoke` with its own ids. An alarm that rings is a timer (ADR-049), and is not in here.
 *
 * Ids are the provider's own. Consumers see those of reminders and rooms prefixed with the provider
 * instance, and pass them back that way (ADR-020).
 */

import { isObj } from "./check";
import {
	bool,
	exactly,
	id,
	instant,
	list,
	oneOf,
	opt,
	refine,
	text,
	timeZone,
	type Spec,
} from "./project";

export const REMINDERS_LIMITS = {
	due: 100,
	answered: 500,
	coming: 200,
	rooms: 100,
	people: 100,
	/** What one says, or what an alarm is called. */
	text: 200,
} as const;

/** The days of the week, Monday first, as in ISO 8601. */
export const WEEKDAYS = [
	"monday",
	"tuesday",
	"wednesday",
	"thursday",
	"friday",
	"saturday",
	"sunday",
] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** Those that can be set from the hub. */
export const NEW_REMINDER_KINDS = ["alarm", "reminder"] as const;
export type NewReminderKind = (typeof NEW_REMINDER_KINDS)[number];

/** A `request` is something that the provider is to do then, such as turning off the lights. */
export const REMINDER_KINDS = [...NEW_REMINDER_KINDS, "request"] as const;
export type ReminderKind = (typeof REMINDER_KINDS)[number];

/** A room that something can be set for. */
export interface ReminderRoom {
	id: string;
	name: string;
	/** An alarm can ring there. */
	alarms?: boolean;
	/** The hub is there. */
	here?: boolean;
}

/** A reminder whose time has come where the hub is, and that nobody has answered. */
export interface DueReminder {
	/** Of one that repeats, each time has its own. */
	id: string;
	text: string;
	/** When it was for, which may be hours ago. */
	at: string;
	/** Whom it is for, by name. */
	person?: string;
	/** Something says it aloud where the hub is, so the hub need not chime. */
	aloud?: boolean;
	/** It is a quiet time there: it neither sounds nor lights anything up. */
	quiet?: boolean;
	/** Nobody answered it for a while: something to find, no longer something to call out. */
	missed?: boolean;
}

/** What is set for later; of one that repeats, its next time. */
export interface ComingReminder {
	/** It may change with the time. */
	id: string;
	kind: ReminderKind;
	/** What it says or asks for, or what the alarm is called. An alarm may have no name. */
	text?: string;
	at: string;
	person?: string;
	/** Who does what a request asks for, by name. */
	character?: string;
	/** The ids of the rooms it is for; none is the whole home. */
	rooms: string[];
	/** There are more after this one. */
	repeats?: boolean;
	/** On which days. One that repeats without them does so in a way that cannot be set here. */
	days?: Weekday[];
}

export interface RemindersState {
	version: 1;
	/** The hub may answer, add, change and cancel them. */
	changeable: boolean;
	/** The household's, which the times in commands are in. */
	timeZone: string;
	due: DueReminder[];
	/** The ids of those that somebody answered or put off, here or elsewhere. */
	answered: string[];
	/** Every one that is set, the soonest first. */
	coming: ComingReminder[];
	/** Every room that is named in `coming`, and all that something can be set for. */
	rooms: ReminderRoom[];
	/** The names of those a reminder can be for. */
	people: string[];
	/** When the provider last knew what is coming. */
	updatedAt: string;
}

/** What one is to be. The time is the household's own, without a zone: `2027-01-08T07:00`. */
export interface ReminderFields {
	text?: string;
	at: string;
	/** The days it repeats on. One that repeats in another way keeps that when they are left out. */
	days?: Weekday[];
	rooms: string[];
	person?: string;
}

/** The commands a provider receives, with its own ids. */
export interface ReminderCommandArgs {
	"reminders.add": ReminderFields & { kind: NewReminderKind };
	/** `every`: of one that repeats, all from this one on, and not this one alone. */
	"reminders.change": ReminderFields & { reminder: string; every?: boolean };
	"reminders.cancel": { reminder: string; every?: boolean };
	"reminders.done": { reminder: string };
	/** Put it off for some minutes. */
	"reminders.again": { reminder: string; minutes: number };
}
export type ReminderCommandId = keyof ReminderCommandArgs;

/** Why a provider cannot do it, as the code of its `PluginError`. */
export const REMINDER_PROBLEMS = [
	/** There is no such one any more. */
	"gone",
	/** That time is over. */
	"past",
	/** A reminder needs something to say, and a request something to do. */
	"no-text",
	/** Nothing would come of a request that says this. */
	"not-understood",
	/** Nothing there can ring, or say or show it. */
	"no-room",
	/** Nobody of that name is known. */
	"no-person",
	/** The hub may not change them. */
	"not-allowed",
	/** The provider cannot reach what it keeps them in. */
	"unavailable",
] as const;
export type ReminderProblem = (typeof REMINDER_PROBLEMS)[number];

/** A time as commands have it. */
export const LOCAL_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d$/;

const ID_MAX = 200;
const name = text(100);

export const REMINDERS_STATE_SPEC: Spec<RemindersState> =
	refine<RemindersState>(
		{
			version: exactly(1),
			changeable: bool,
			timeZone: timeZone(),
			due: list(
				{
					id: id(ID_MAX),
					text: text(REMINDERS_LIMITS.text),
					at: instant(),
					person: opt(name),
					aloud: opt(bool),
					quiet: opt(bool),
					missed: opt(bool),
				},
				REMINDERS_LIMITS.due,
			),
			answered: list(id(ID_MAX), REMINDERS_LIMITS.answered),
			coming: list(
				{
					id: id(ID_MAX),
					kind: oneOf(REMINDER_KINDS),
					text: opt(text(REMINDERS_LIMITS.text)),
					at: instant(),
					person: opt(name),
					character: opt(name),
					rooms: list(id(ID_MAX), REMINDERS_LIMITS.rooms),
					repeats: opt(bool),
					days: opt(list(oneOf(WEEKDAYS), WEEKDAYS.length)),
				},
				REMINDERS_LIMITS.coming,
			),
			rooms: list(
				{ id: id(ID_MAX), name, alarms: opt(bool), here: opt(bool) },
				REMINDERS_LIMITS.rooms,
			),
			people: list(name, REMINDERS_LIMITS.people),
			updatedAt: instant(),
		},
		(state) =>
			[state.due, state.coming, state.rooms].every(
				(all: Array<{ id: string }>) =>
					new Set(all.map((one) => one.id)).size === all.length,
			)
				? null
				: "reminder and room ids must be unique",
	);

/** Pass every reminder's and room's id through `fn` (ADR-020 provider prefixes). */
export function mapRemindersIds(
	where: "state" | "params" | "result",
	_query: string,
	value: unknown,
	fn: (id: string) => string,
): unknown {
	if (where !== "state" || !isObj(value) || !Array.isArray(value.coming))
		return value;
	const state = value as unknown as RemindersState;
	return {
		...state,
		due: state.due.map((one) => ({ ...one, id: fn(one.id) })),
		answered: state.answered.map(fn),
		coming: state.coming.map((one) => ({
			...one,
			id: fn(one.id),
			rooms: one.rooms.map(fn),
		})),
		rooms: state.rooms.map((one) => ({ ...one, id: fn(one.id) })),
	} satisfies RemindersState;
}
