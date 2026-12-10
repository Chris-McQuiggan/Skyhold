/** What the Listen widget and its player bar share: durations in words, and the hub player. */
import { useI18n } from "vue-i18n";
import { useInvoke } from "../../bridge/useCore";
import { useToast } from "../../toast";
import { hoursMinutes } from "./model";

/** A duration in words: hours and minutes, or minutes alone. */
export function useDuration(): (seconds: number) => string {
	const { t } = useI18n();
	return (seconds) => {
		const { h, m } = hoursMinutes(seconds);
		return h
			? t("widgets.listenView.hoursMinutes", { h, m })
			: t("widgets.listenView.minutes", { m });
	};
}

/** A command to the hub player; a failure is a toast. */
export function useHubControl(): (
	commandId: string,
	args?: Record<string, unknown>,
) => Promise<void> {
	const { t } = useI18n();
	const invoke = useInvoke();
	const toast = useToast();
	return async (commandId, args = {}) => {
		const r = await invoke(commandId, { player: "hub", ...args });
		if (r.status !== "ok") toast(t("widgets.listenView.failed"), "listen");
	};
}
