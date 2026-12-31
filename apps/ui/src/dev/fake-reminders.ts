/**
 * A fake `reminders` provider for the browser development harness and UI tests: a voice assistant's
 * alarms, reminders and requests for later, in memory. It takes the `reminders.*` commands as the real one does.
 */
import {
	PluginError,
	WEEKDAYS,
	type ComingReminder,
	type DueReminder,
	type PluginDefinition,
	type ReminderCommandArgs,
	type ReminderFields,
	type RemindersState,
} from "@skyhold/sdk";

const ZONE = "Europe/London";
const today = () => Temporal.Now.zonedDateTimeISO(ZONE).startOfDay();
const at = (time: Temporal.ZonedDateTime) => time.toInstant().toString();

export function fakeRemindersPlugin(
	options: Partial<Pick<RemindersState, "changeable" | "coming" | "due">> & {
		/** Each command, as it comes. */
		asked?: (commandId: string, args: unknown) => void;
	} = {},
): PluginDefinition {
	let nextId = 1;
	let due: DueReminder[] = options.due ?? [];
	const answered: string[] = [];
	let coming: ComingReminder[] = options.coming ?? [
		{
			id: "bins",
			kind: "reminder",
			text: "Take the bins out",
			at: at(today().add({ hours: 23, minutes: 30 })),
			rooms: [],
			repeats: true,
			days: [WEEKDAYS[today().dayOfWeek - 1]!],
		},
		{
			id: "lights",
			kind: "request",
			text: "Turn off the lights",
			at: at(today().add({ hours: 23, minutes: 45 })),
			character: "Peregrine",
			rooms: ["kitchen"],
		},
		{
			id: "wake",
			kind: "alarm",
			at: at(today().add({ days: 1, hours: 7 })),
			rooms: ["bedroom"],
			repeats: true,
			days: ["monday", "tuesday", "wednesday", "thursday", "friday"],
		},
		{
			id: "cat",
			kind: "reminder",
			text: "Feed the cat",
			at: at(today().add({ days: 1, hours: 18 })),
			person: "Sam",
			rooms: ["kitchen"],
		},
	];
	let tell = () => {};
	const find = (id: string) => {
		const one = coming.find((c) => c.id === id);
		if (!one) throw new PluginError("gone", "No such reminder");
		return one;
	};
	const drop = (id: string, every?: boolean) => {
		const one = find(id);
		coming = coming.filter((c) => c !== one);
		if (!one.repeats || every) return;
		const next = Temporal.Instant.from(one.at).toZonedDateTimeISO(ZONE);
		coming.push({
			...one,
			id: `${id}+`,
			at: at(next.add({ days: one.days?.length === 1 ? 7 : 1 })),
		});
	};
	const put = (
		args: ReminderFields & Pick<ComingReminder, "kind" | "character">,
		id = `r${nextId++}`,
	) => {
		const { at: time, days, ...rest } = args;
		let next = Temporal.PlainDateTime.from(time).toZonedDateTime(ZONE);
		// On days of the week, the first of those that is still to come.
		if (days?.length)
			while (
				next.epochMilliseconds <= Temporal.Now.instant().epochMilliseconds ||
				!days.includes(WEEKDAYS[next.dayOfWeek - 1]!)
			)
				next = next.add({ days: 1 });
		coming.push({
			...rest,
			id,
			at: at(next),
			...(days?.length ? { repeats: true, days } : {}),
		});
	};
	const settle = (id: string) => {
		due = due.filter((one) => one.id !== id);
		answered.push(id);
	};
	const commands: {
		[C in keyof ReminderCommandArgs]: (args: ReminderCommandArgs[C]) => void;
	} = {
		"reminders.add": (args) => put(args),
		"reminders.change": ({ reminder, every, ...fields }) => {
			const { kind, days, character } = find(reminder);
			drop(reminder, every);
			put(
				{
					kind,
					...(character ? { character } : {}),
					...(every && days ? { days } : {}),
					...fields,
				},
				reminder,
			);
		},
		"reminders.cancel": ({ reminder, every }) => drop(reminder, every),
		"reminders.done": ({ reminder }) => settle(reminder),
		"reminders.again": ({ reminder }) => settle(reminder),
	};
	return {
		pluginId: "dev-reminders",
		version: "0.0.0",
		provides: ["reminders"],
		commands: Object.fromEntries(
			Object.entries(commands).map(([id, run]) => [
				id,
				(args: unknown) => {
					options.asked?.(id, args);
					run(args as never);
					tell();
				},
			]),
		),
		start(ctx) {
			tell = () =>
				ctx.publish("reminders", {
					version: 1,
					changeable: options.changeable ?? true,
					timeZone: ZONE,
					due,
					answered,
					coming,
					rooms: [
						{ id: "kitchen", name: "Kitchen", alarms: true, here: true },
						{ id: "bedroom", name: "Bedroom", alarms: true },
						{ id: "hall", name: "Hall" },
					],
					people: ["Sam", "Alex"],
					updatedAt: new Date().toISOString(),
				} satisfies RemindersState);
			tell();
		},
	};
}
