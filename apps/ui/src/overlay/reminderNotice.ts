/**
 * How a reminder's notice is worded, on its card and in the notification center (design 4.4, ADR-051):
 * the core raises it with its time and whom it is for, and buttons by their ids.
 */
import type {
	ActiveNotification,
	NotificationAction,
	NotificationRecord,
} from "@skyhold/core";
import { useI18n } from "vue-i18n";
import { useInvoke } from "../bridge/useCore";
import { useSettings } from "../settings";
import { formatShortDate, formatTime, useNow } from "../time";
import { useToast } from "../toast";

type Notice = Pick<
	ActiveNotification | NotificationRecord,
	"raisedAt" | "reminder"
>;

export function useReminderNotice() {
	const { t } = useI18n();
	const invoke = useInvoke();
	const toast = useToast();
	const settings = useSettings();
	const now = useNow();

	/** When it was for, or when any other was raised: today's as a time, others with their day. */
	function when(n: Notice): string {
		const { locale, timeZone } = settings.value;
		const at = Temporal.Instant.fromEpochMilliseconds(
			n.reminder?.at ?? n.raisedAt,
		);
		const day = (i: Temporal.Instant) =>
			i.toZonedDateTimeISO(timeZone).toPlainDate();
		const time = formatTime(at, locale, timeZone);
		return day(at).equals(day(now.value))
			? time
			: t("notifications.center.dayTime", {
					day: formatShortDate(at, locale, timeZone),
					time,
				});
	}

	const whom = (n: Notice) =>
		n.reminder?.person
			? t("notifications.reminder.forPerson", { person: n.reminder.person })
			: null;

	const label = (n: Notice, action: NotificationAction) =>
		n.reminder && (action.id === "done" || action.id === "again")
			? t(`notifications.reminder.${action.id}`)
			: action.label;

	/** Do what a button says. A reminder that could not be answered stays, and says so. */
	async function act(n: ActiveNotification, actionId: string): Promise<void> {
		const result = await invoke<{ status: string }>("notify.act", {
			id: n.id,
			actionId,
		});
		if (!n.reminder) return;
		if (result.status !== "ok" || result.value.status !== "ok")
			toast(t("notifications.reminder.failed"), "reminders.result");
	}

	return { when, whom, label, act };
}
