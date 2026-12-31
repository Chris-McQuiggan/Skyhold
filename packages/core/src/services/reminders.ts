/**
 * The provider's alarms and reminders on the hub (design 4.4 and 8.6, ADR-051). The hub keeps none:
 * the provider of `reminders` says what is due and what is coming.
 *
 * - One that is due is a notice, once, with **Done** and **In 10 minutes** where the hub may answer.
 *   It turns the display on, and chimes where nothing says it aloud, except in a quiet time. One that
 *   nobody answered for a while only shows. Dismissing the notice answers it too.
 * - When somebody answers it elsewhere, its notice goes, and counts as done in the center.
 * - Changes are the commands `reminders.*`, UI-only, routed to the provider with its own ids. Its next
 *   `state.update` confirms them.
 * - An alarm rings as a timer (ADR-049). Which timers are alarms is in `timers.alarms`, by id, so that
 *   the UI offers to snooze them.
 */
import {
	LOCAL_TIME,
	NEW_REMINDER_KINDS,
	REMINDER_PROBLEMS,
	REMINDERS_LIMITS,
	WEEKDAYS,
	type ComingReminder,
	type DueReminder,
	type NewReminderKind,
	type ReminderCommandId,
	type RemindersState,
	type Weekday,
} from "@skyhold/sdk";
import { CommandError, type CommandRegistry } from "../commands/registry";
import type { EventBus } from "../events";
import type { Logger } from "../log";
import type { CapabilityStore } from "../plugins/capability-store";
import type { PluginHost } from "../plugins/host";
import { splitId } from "../plugins/queries";
import type { JsonSchema } from "../schema";
import type { StateTree } from "../state";
import type { InterruptChime } from "./interrupt-chime";
import type { EndReason, NotificationService } from "./notifications";

const SOURCE = "core:reminders";
const KEY = "reminder:";
/** How long **In 10 minutes** puts one off. */
export const AGAIN_MINUTES = 10;
/** How far a timer's end may be from the time of the alarm that it is. */
const SAME_TIME_MS = 5_000;
/** How long a timer of the same name as an alarm that rang is that alarm, snoozed. */
const SNOOZED_MS = 60 * 60_000;

/**
 * Those still due whose notice is over, so that a restart does not show them again. One whose notice
 * was still there comes back.
 */
export interface RemindersDocument {
	over: string[];
}

export interface RemindersOptions {
	state: StateTree;
	events: EventBus;
	log: Logger;
	now: () => number;
	plugins: PluginHost;
	capabilities: CapabilityStore;
	notifications: NotificationService;
	chime: InterruptChime;
	/** Turn the display on. */
	wake: () => void;
}

interface ChangeArgs {
	reminder?: string;
	kind?: NewReminderKind;
	every?: boolean;
	text?: string;
	at?: string;
	days?: Weekday[];
	rooms?: string[];
	person?: string;
}

const ID: JsonSchema = { type: "string", minLength: 3, maxLength: 300 };
const FIELDS: Record<string, JsonSchema> = {
	text: { type: "string", maxLength: REMINDERS_LIMITS.text },
	at: { type: "string", pattern: LOCAL_TIME.source },
	days: {
		type: "array",
		maxItems: WEEKDAYS.length,
		items: { type: "string", enum: [...WEEKDAYS] },
	},
	rooms: { type: "array", maxItems: REMINDERS_LIMITS.rooms, items: ID },
	person: { type: "string", minLength: 1, maxLength: 100 },
};
const EVERY: JsonSchema = { type: "boolean" };

const ARGS: Record<
	ReminderCommandId,
	{ required: string[]; properties: Record<string, JsonSchema> }
> = {
	"reminders.add": {
		required: ["kind", "at", "rooms"],
		properties: {
			kind: { type: "string", enum: [...NEW_REMINDER_KINDS] },
			...FIELDS,
		},
	},
	"reminders.change": {
		required: ["reminder", "at", "rooms"],
		properties: { reminder: ID, every: EVERY, ...FIELDS },
	},
	"reminders.cancel": {
		required: ["reminder"],
		properties: { reminder: ID, every: EVERY },
	},
	"reminders.done": { required: ["reminder"], properties: { reminder: ID } },
	"reminders.again": { required: ["reminder"], properties: { reminder: ID } },
};

export class RemindersService {
	private over = new Set<string>();
	/** Of those that show now, the ones that something said aloud, so that the hub did not chime. */
	private readonly unsounded = new Set<string>();
	/** The provider said that these were answered, so there is nothing to tell it. */
	private readonly settled = new Set<string>();
	/** The names of alarms that ring or rang, and when that was seen last. */
	private readonly names = new Map<string, number>();
	private persist: ((doc: RemindersDocument) => void) | null = null;
	private readonly stops: Array<() => void> = [];

	constructor(private readonly o: RemindersOptions) {
		o.state.set("timers.alarms", []);
	}

	registerCommands(registry: CommandRegistry): void {
		for (const [commandId, args] of Object.entries(ARGS))
			registry.register<ChangeArgs, void>({
				commandId,
				exposure: ["ui"],
				args: { type: "object", additionalProperties: false, ...args },
				handler: (given) => this.route(commandId as ReminderCommandId, given),
			});
	}

	restore(doc: RemindersDocument): void {
		this.over = new Set(doc.over.map(String));
	}

	setPersistence(save: (doc: RemindersDocument) => void): void {
		this.persist = save;
	}

	start(): void {
		const { state, events } = this.o;
		this.stops.push(
			state.subscribe("plugins.capabilities.reminders", () => this.look()),
			state.subscribe("timers.items", () => this.findAlarms()),
			events.on("notification.ended", (e) => {
				const { key, reason } = e.data as { key?: string; reason: EndReason };
				if (key?.startsWith(KEY)) this.ended(key.slice(KEY.length), reason);
			}),
		);
	}

	dispose(): void {
		for (const stop of this.stops.splice(0)) stop();
	}

	private current(): RemindersState | undefined {
		return this.o.state.get("plugins.capabilities.reminders")?.data as
			RemindersState | undefined;
	}

	// What is due.

	private look(): void {
		const now = this.current();
		this.findAlarms();
		// A plugin that has only just started has said nothing so far, so what is over stays known.
		if (!now) return this.takeAway();
		const due = new Set(now.due.map(({ id }) => id));
		for (const id of now.answered) this.answered(id);
		for (const one of now.due)
			if (this.o.notifications.activeWith(KEY + one.id)) this.soundLate(one);
			else if (!this.over.has(one.id)) this.show(one, now.changeable);
		const kept = [...this.over].filter((id) => due.has(id));
		if (kept.length !== this.over.size) this.remember(kept);
	}

	private show(one: DueReminder, changeable: boolean): void {
		const args = { reminder: one.id };
		const { id } = this.o.notifications.raise(
			{
				key: KEY + one.id,
				urgency: "notice",
				title: one.text,
				reminder: {
					at: Date.parse(one.at),
					...(one.person ? { person: one.person } : {}),
				},
				// The renderer words them, from their ids.
				...(changeable
					? {
							actions: [
								{
									id: "done",
									label: "Done",
									commandId: "reminders.done",
									args,
								},
								{
									id: "again",
									label: "In 10 minutes",
									commandId: "reminders.again",
									args,
								},
							],
						}
					: {}),
			},
			{ channel: "plugin", source: SOURCE },
		);
		if (one.missed || one.quiet) return;
		// Before the display is on, so that the chime knows whether its sound was gone.
		if (one.aloud) this.unsounded.add(one.id);
		else this.o.chime.ring(id);
		this.o.wake();
	}

	/** What was to say it aloud could not, after all. */
	private soundLate(one: DueReminder): void {
		if (one.aloud || !this.unsounded.delete(one.id)) return;
		if (one.missed || one.quiet) return;
		const showing = this.o.notifications.activeWith(KEY + one.id);
		if (showing) this.o.chime.ring(showing.id);
	}

	/** Somebody answered it or put it off, here or elsewhere. */
	private answered(id: string): void {
		this.settled.add(id);
		this.o.notifications.attend(KEY + id);
		this.settled.delete(id);
	}

	/** Nobody can answer them here any more. Those that nobody had answered are in the center. */
	private takeAway(): void {
		for (const { key } of this.o.state.get("notifications.active"))
			if (key?.startsWith(KEY)) this.o.notifications.lapse(key);
	}

	private ended(id: string, reason: EndReason): void {
		this.unsounded.delete(id);
		this.remember([...this.over, id]);
		if (reason !== "dismissed" || this.settled.has(id)) return;
		if (!this.current()?.changeable) return;
		// Whoever dismissed it has seen it. If the provider cannot be told, it may say it once more.
		void this.route("reminders.done", { reminder: id }).catch(() => {});
	}

	private remember(ids: string[]): void {
		this.over = new Set(ids);
		this.persist?.({ over: [...this.over] });
	}

	// Which timers are alarms.

	private findAlarms(): void {
		const now = this.o.now();
		const alarms = (this.current()?.coming ?? []).filter(
			({ kind }) => kind === "alarm",
		);
		const before = this.o.state.get("timers.alarms");
		const found = Object.values(this.o.state.get("timers.items") ?? {})
			.filter((timer) => {
				const label = (timer.label ?? "").toLowerCase();
				const is =
					before.includes(timer.id) ||
					(timer.endsAt !== undefined &&
						alarms.some((one) => isAlarm(one, label, timer.endsAt!))) ||
					(label !== "" &&
						now - (this.names.get(label) ?? -Infinity) < SNOOZED_MS);
				if (is && label) this.names.set(label, now);
				return is;
			})
			.map(({ id }) => id);
		if (String(found) !== String(before))
			this.o.state.set("timers.alarms", found);
	}

	// Changing them.

	private async route(
		commandId: ReminderCommandId,
		args: ChangeArgs,
	): Promise<void> {
		const { plugins, capabilities, log } = this.o;
		const named = [args.reminder, ...(args.rooms ?? [])].flatMap((id) =>
			id === undefined ? [] : [id],
		);
		const parts = named.map((id) => splitId(id));
		const provider =
			parts[0]?.instanceId ?? capabilities.selectedProvider("reminders");
		const entry =
			provider === undefined
				? undefined
				: capabilities.publicEntry("reminders", provider);
		if (!provider || !entry)
			throw new CommandError("unavailable", "Nothing here keeps reminders");
		if (parts.some((part) => part?.instanceId !== provider))
			throw new CommandError(
				"mixed-providers",
				"Ids from different providers cannot be mixed",
			);
		if (!(entry.data as RemindersState).changeable)
			throw new CommandError(
				"not-allowed",
				"Reminders cannot be changed on this hub",
			);
		const own = (id: string) => splitId(id)!.id;
		const { reminder, rooms, text, ...rest } = args;
		const reply = await plugins.command(provider, commandId, {
			...rest,
			...(reminder === undefined ? {} : { reminder: own(reminder) }),
			...(rooms ? { rooms: rooms.map(own) } : {}),
			...(text?.trim() ? { text: text.replace(/\s+/g, " ").trim() } : {}),
			...(commandId === "reminders.again" ? { minutes: AGAIN_MINUTES } : {}),
		});
		if (!reply.error) return;
		const { message, data } = reply.error;
		log.warn("A change to reminders failed", {
			instanceId: provider,
			commandId,
			message,
		});
		const code = REMINDER_PROBLEMS.find((one) => one === data?.code);
		throw new CommandError(
			code ?? "unavailable",
			"The reminders' provider did not take the change",
		);
	}
}

const isAlarm = (alarm: ComingReminder, label: string, endsAt: number) =>
	Math.abs(Date.parse(alarm.at) - endsAt) <= SAME_TIME_MS &&
	label.includes((alarm.text ?? "").toLowerCase());
