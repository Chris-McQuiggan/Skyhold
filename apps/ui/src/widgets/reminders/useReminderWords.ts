/** How the Reminders app and element word what is set, and mark its kind (design 8.6). */
import type { ComingReminder, RemindersState } from "@skyhold/sdk";
import { useI18n } from "vue-i18n";
import { useSettings } from "../../settings";
import { formatPlainTime } from "../../time";
import { firstDayOfWeek } from "../calendar/model";
import {
	daysKind,
	isHere,
	roomNames,
	weekdayName,
	weekdays,
	zoned,
} from "./model";

/** What stands beside those that do more than say something. */
export const KIND_ICONS = {
	alarm: "bell",
	reminder: null,
	request: "robot",
} as const;

export function useReminderWords() {
	const { t } = useI18n();
	const settings = useSettings();
	const all = (names: string[]) =>
		new Intl.ListFormat(settings.value.locale, { type: "conjunction" }).format(
			names,
		);

	/** What it says, or what kind it is when it says nothing. */
	const title = (one: Pick<ComingReminder, "kind" | "text">) =>
		one.text || t(`widgets.reminder.${one.kind}`);

	const time = (one: ComingReminder, state: RemindersState) =>
		formatPlainTime(
			zoned(one.at, state.timeZone).toPlainTime(),
			settings.value.locale,
		);

	function day(date: Temporal.PlainDate, today: Temporal.PlainDate): string {
		const from = today.until(date).days;
		if (from === 0) return t("data.today");
		if (from === 1) return t("data.tomorrow");
		return date.toLocaleString(settings.value.locale, {
			weekday: "long",
			day: "numeric",
			month: "long",
		});
	}

	/** On which days it repeats, or null when it does not. */
	function repeats({ repeats, days }: ComingReminder): string | null {
		if (!repeats) return null;
		if (!days?.length) return t("widgets.reminder.repeats");
		const kind = daysKind(days);
		if (kind !== "some") return t(`widgets.reminder.days.${kind}`);
		const { locale } = settings.value;
		return t("widgets.reminder.days.some", {
			days: all(
				weekdays(firstDayOfWeek(locale))
					.filter((one) => days.includes(one))
					.map((one) => weekdayName(one, locale, "long")),
			),
		});
	}

	/** Whom it is for or who does it, its days and its rooms, each on its own. */
	function details(one: ComingReminder, state: RemindersState): string[] {
		const rooms = roomNames(state, one);
		const days = repeats(one);
		return [
			...(one.person
				? [t("widgets.reminder.forPerson", { person: one.person })]
				: []),
			...(one.character
				? [t("widgets.reminder.byCharacter", { character: one.character })]
				: []),
			...(days ? [days] : []),
			rooms.length ? all(rooms) : t("widgets.reminder.wholeHome"),
			...(isHere(state, one) && rooms.length > 1
				? [t("widgets.reminder.here")]
				: []),
		];
	}

	return { title, time, day, repeats, details };
}
