/**
 * Alarms and reminders (ADR-051): from Seneschal's messages (`protocol/surface/README.md`, Alarms and
 * reminders) to the hub's own shape, and from what somebody does with one on the panel to Seneschal's
 * requests. What they say goes to the hub and to Seneschal, and nowhere else: this logs none of it.
 */
import {
	JSON_RPC_ERRORS,
	PluginError,
	REMINDER_KINDS,
	REMINDER_PROBLEMS,
	type PluginDefinition,
	type ReminderCommandArgs,
	type ReminderCommandId,
	type ReminderKind,
	type ReminderProblem,
	type ReminderRoom,
	type RemindersState,
	type Weekday,
} from "@skyhold/sdk";
import { REFUSED, SurfaceError, type Named } from "./surface";

/** `reminders.due`, as it comes. */
interface Due {
	reminders?: Array<{
		id: string;
		text: string;
		at: string;
		person?: string | null;
		aloud?: boolean;
		quiet?: boolean;
		missed?: boolean;
	}>;
	answered?: string[];
}

/** `reminders.coming`, as it comes. */
interface Coming {
	state: "ok" | "away" | "not_set_up" | "not_allowed";
	changeable?: boolean;
	zone?: string;
	reminders?: Array<{
		id: string;
		/** A newer Seneschal may keep things of kinds that the hub does not know. */
		kind: string;
		text?: string;
		at: string;
		person?: string | null;
		character?: string | null;
		rooms?: Named[];
		repeats?: boolean;
		days?: Weekday[];
	}>;
	rooms?: Array<Named & { alarms?: boolean }>;
}

const isKnown = (kind: string) =>
	(REMINDER_KINDS as readonly string[]).includes(kind);

/** Someone may have been added to Seneschal, or taken away, since they were last asked for. */
const PEOPLE_FOR_MS = 10 * 60_000;

export interface RemindersOptions {
	/** Tell the hub; null when there is nothing for it. */
	publish: (state: RemindersState | null) => void;
	/** Seneschal can or cannot reach what it keeps them in. Told again whenever something is published. */
	away: (away: boolean) => void;
	/** The names of the people Seneschal knows, if this panel is told. */
	people: () => Promise<string[]>;
	now?: () => number;
}

export class Reminders {
	/** What is coming, as Seneschal knew it last, and when that was. */
	private coming: Coming = { state: "ok" };
	private known = 0;
	/** Not known until Seneschal says so, each time it is connected. */
	private due: Due | undefined;
	private area: string | undefined;
	private people: string[] = [];
	private asked = -Infinity;
	/** It has said what is coming since it was connected. */
	private told = false;
	private away = false;
	private readonly now: () => number;

	constructor(private readonly o: RemindersOptions) {
		this.now = o.now ?? Date.now;
	}

	/** Take a message of Seneschal's; one about something else changes nothing. */
	receive(method: string, params: Record<string, unknown>): void {
		switch (method) {
			case "display.place":
				this.area = (params.area as Named | null | undefined)?.id;
				return this.publish();
			case "reminders.due":
				this.due = params;
				return this.publish();
			case "reminders.coming":
				return this.comes(params as unknown as Coming);
		}
	}

	/** The connection is gone. The hub keeps what it has, as out of date. */
	gone(): void {
		this.told = false;
		this.due = undefined;
		this.away = false;
		this.asked = -Infinity;
	}

	private comes(coming: Coming): void {
		this.told = true;
		this.away = coming.state === "away";
		// While it is away it says nothing of them, and what it said before stays.
		if (!this.away) {
			this.coming = {
				...coming,
				reminders: coming.reminders?.filter(({ kind }) => isKnown(kind)),
			};
			this.known = coming.state === "ok" ? this.now() : 0;
		}
		if (coming.state === "ok") void this.askForPeople();
		this.publish();
	}

	private async askForPeople(): Promise<void> {
		if (this.now() - this.asked < PEOPLE_FOR_MS) return;
		this.asked = this.now();
		const people = await this.o.people().catch(() => this.people);
		if (String(people) === String(this.people)) return;
		this.people = people;
		this.publish();
	}

	private publish(): void {
		if (!this.told) return;
		if (this.coming.state !== "ok") this.o.publish(null);
		// The hub is not to think for a moment that nothing is due.
		else if (this.due) this.o.publish(this.shown(this.due));
		else return;
		// What is published counts as new until the hub is told that it is not.
		this.o.away(this.away);
	}

	private shown(due: Due): RemindersState {
		const { coming } = this;
		const rooms = new Map<string, ReminderRoom>();
		const add = ({ id, name, alarms }: Named & { alarms?: boolean }) =>
			rooms.has(id) ||
			rooms.set(id, {
				id,
				name,
				...(alarms ? { alarms } : {}),
				...(id === this.area ? { here: true } : {}),
			});
		coming.rooms?.forEach(add);
		// One may be for a room that nothing can be set for any more.
		for (const one of coming.reminders ?? []) one.rooms?.forEach(add);
		return {
			version: 1,
			changeable: coming.changeable === true,
			timeZone: coming.zone ?? "UTC",
			due: (due.reminders ?? []).map(({ id, text, at, ...one }) => ({
				id,
				text,
				at,
				...(one.person ? { person: one.person } : {}),
				...(one.aloud ? { aloud: true } : {}),
				...(one.quiet ? { quiet: true } : {}),
				...(one.missed ? { missed: true } : {}),
			})),
			answered: due.answered ?? [],
			coming: (coming.reminders ?? []).map((one) => ({
				id: one.id,
				kind: one.kind as ReminderKind,
				...(one.text ? { text: one.text } : {}),
				at: one.at,
				...(one.person ? { person: one.person } : {}),
				...(one.character ? { character: one.character } : {}),
				rooms: (one.rooms ?? []).map(({ id }) => id),
				...(one.repeats ? { repeats: true } : {}),
				...(one.days?.length ? { days: one.days } : {}),
			})),
			rooms: [...rooms.values()],
			people: this.people,
			updatedAt: new Date(this.known || this.now()).toISOString(),
		};
	}
}

/** Each of the hub's commands as a request of Seneschal's. */
const REQUESTS: {
	[C in ReminderCommandId]: (args: ReminderCommandArgs[C]) => [string, object];
} = {
	"reminders.add": (args) => ["reminders.add", args],
	"reminders.change": ({ reminder: id, ...args }) => [
		"reminders.change",
		{ id, ...args },
	],
	"reminders.cancel": ({ reminder: id, ...args }) => [
		"reminders.cancel",
		{ id, ...args },
	],
	"reminders.done": ({ reminder: id }) => ["reminders.answer", { id }],
	"reminders.again": ({ reminder: id, minutes }) => [
		"reminders.answer",
		{ id, later: true, minutes },
	],
};
export const REMINDER_COMMANDS = Object.keys(REQUESTS) as ReminderCommandId[];

/** Carries out the hub's commands with `request`, and says why when Seneschal does not do one. */
export const reminderCommands = (
	request: (method: string, params: object) => Promise<unknown>,
): NonNullable<PluginDefinition["commands"]> =>
	Object.fromEntries(
		REMINDER_COMMANDS.map((command) => [
			command,
			async (args: unknown) => {
				const [method, params] = REQUESTS[command](args as never);
				let result: { done?: boolean; reason?: string | null };
				try {
					result = (await request(method, params)) as typeof result;
				} catch (error) {
					const { code } = error as Partial<SurfaceError>;
					// One that is older than reminders has no such request.
					const never =
						code === REFUSED.notAllowed ||
						code === JSON_RPC_ERRORS.methodNotFound;
					throw new PluginError(
						never ? "not-allowed" : "unavailable",
						(error as Error).message,
					);
				}
				if (result.done === false)
					throw new PluginError(problemOf(result.reason), "Seneschal refused");
			},
		]),
	);

const problemOf = (reason: string | null | undefined): ReminderProblem =>
	REMINDER_PROBLEMS.find((one) => one === reason?.replace("_", "-")) ??
	"unavailable";
