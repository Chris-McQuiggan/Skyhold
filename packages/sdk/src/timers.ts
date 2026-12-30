/**
 * `timers` capability, schema version 1 (design 4.5, ADR-049): timer lists that a provider keeps, such as
 * those of Home Assistant's voice satellites. The hub can keep its timers on one of them.
 *
 * Every time is in epoch milliseconds by this computer's clock, which a provider works out from the
 * time that is left: its own clock may be another.
 *
 * Changes arrive at the provider as the commands below, with its own ids. An answer comes after the
 * state that shows the change, so that nothing is taken for a change of somebody else's.
 */
import { isObj } from "./check";
import {
	bool,
	exactly,
	id,
	list,
	num,
	oneOf,
	opt,
	refine,
	text,
	type Spec,
} from "./project";

export const LISTED_TIMER_STATES = [
	"running",
	"paused",
	"finished",
	"cancelled",
] as const;
export type ListedTimerState = (typeof LISTED_TIMER_STATES)[number];

export interface ListedTimer {
	id: string;
	name?: string;
	state: ListedTimerState;
	/** As it was set, which later changes leave alone: what "the five minute timer" means. */
	durationMs: number;
	/** The longest that it ever had left, when that is more. */
	totalMs?: number;
	createdAt: number;
	/** When it finishes, while it runs. */
	endsAt?: number;
	/** What is left of it, while it is paused. */
	remainingMs?: number;
	/** When it finished or was cancelled. */
	endedAt?: number;
}

export interface TimerList {
	id: string;
	/** What people call it, such as its satellite's name. */
	name: string;
	/** What is here is how the list is now. False while it cannot be reached: it is as it was last. */
	live: boolean;
	/**
	 * Another value says that the list may have begun anew since the last one: a timer that is no longer
	 * on it was then lost, rather than removed. A provider gives another whenever it may have missed
	 * something, and never the same one again, also after it was started anew.
	 */
	since: string;
	/** The voice satellite whose list it is, by the ID that `assistant.presence` gives for it too. */
	satellite?: string;
	/** The satellite keeps these timers itself as well, and rings for them when the list is lost. */
	keepsOwn?: boolean;
	/** Whether the satellite rings. Absent when that cannot be told: it cannot be silenced then either. */
	ringing?: boolean;
	timers: ListedTimer[];
}

export interface TimersState {
	version: 1;
	lists: TimerList[];
}

/** The commands that a provider of `timers` receives. */
export const TIMER_LIST_COMMANDS = [
	"timers.start",
	"timers.pause",
	"timers.resume",
	"timers.extend",
	"timers.cancel",
	"timers.silence",
] as const;
export type TimerListCommandId = (typeof TIMER_LIST_COMMANDS)[number];

export interface TimerListCommandArgs {
	/** Answered with the timer's id, as `TimerAdded`. */
	"timers.start": { list: string; durationMs: number; name?: string };
	"timers.pause": { list: string; timer: string };
	"timers.resume": { list: string; timer: string };
	/** Give it more time, or less; one that has less left than that finishes. */
	"timers.extend": { list: string; timer: string; byMs: number };
	"timers.cancel": { list: string; timer: string };
	/** Stop the satellite ringing. */
	"timers.silence": { list: string };
}

export interface TimerAdded {
	id: string;
}

/** Bounds on timer lists (ADR-041). */
export const TIMERS_LIMITS = { lists: 50, timersPerList: 200 } as const;

const ID_MAX = 200;
const ms = num({ min: 0 });

const listedTimer = refine<ListedTimer>(
	{
		id: id(ID_MAX),
		name: opt(text(200)),
		state: oneOf(LISTED_TIMER_STATES),
		durationMs: ms,
		totalMs: opt(ms),
		createdAt: ms,
		endsAt: opt(ms),
		remainingMs: opt(ms),
		endedAt: opt(ms),
	},
	(t) =>
		(t.state === "running" && t.endsAt === undefined) ||
		(t.state === "paused" && t.remainingMs === undefined)
			? `a ${t.state} timer needs the time it has left`
			: null,
);

const unique = (all: Array<{ id: string }>) =>
	new Set(all.map((one) => one.id)).size === all.length;

export const TIMERS_STATE_SPEC: Spec<TimersState> = refine<TimersState>(
	{
		version: exactly(1),
		lists: list(
			refine<TimerList>(
				{
					id: id(ID_MAX),
					name: text(200),
					live: bool,
					since: id(100),
					satellite: opt(id(ID_MAX)),
					keepsOwn: opt(bool),
					ringing: opt(bool),
					timers: list(listedTimer, TIMERS_LIMITS.timersPerList),
				},
				(l) => (unique(l.timers) ? null : "timer ids must be unique"),
			),
			TIMERS_LIMITS.lists,
		),
	},
	(state) => (unique(state.lists) ? null : "list ids must be unique"),
);

/** Pass every list's and timer's id through `fn` (ADR-020 provider prefixes). */
export function mapTimersIds(
	where: "state" | "params" | "result",
	_query: string,
	value: unknown,
	fn: (id: string) => string,
): unknown {
	if (where !== "state" || !isObj(value) || !Array.isArray(value.lists))
		return value;
	const state = value as unknown as TimersState;
	return {
		...state,
		lists: state.lists.map((one) => ({
			...one,
			id: fn(one.id),
			timers: one.timers.map((t) => ({ ...t, id: fn(t.id) })),
		})),
	};
}
