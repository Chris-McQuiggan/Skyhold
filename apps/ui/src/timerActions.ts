/** Timer actions shared by the timers element, the dock and the timer sheet. */
import type { Timer } from "@skyhold/core";
import { useInvoke } from "./bridge/useCore";

export function useTimerActions() {
	const invoke = useInvoke();
	return {
		/** Stop a finished timer (or cancel a running one). */
		stop: (timer: Timer) =>
			invoke(timer.state === "finished" ? "timer.dismiss" : "timer.cancel", {
				timerId: timer.id,
			}),
		/** Stop every finished timer. */
		stopAllDone: async (timers: Timer[]) => {
			for (const t of timers.filter((x) => x.state === "finished"))
				await invoke("timer.dismiss", { timerId: t.id });
		},
		togglePause: (timer: Timer) =>
			invoke(timer.state === "paused" ? "timer.resume" : "timer.pause", {
				timerId: timer.id,
			}),
		/** +1 min: a finished timer starts again for a minute; a running one gets a minute more. */
		plusOne: async (timer: Timer, nowMs: number) => {
			const left =
				timer.state === "running"
					? Math.max(0, (timer.endsAt ?? 0) - nowMs)
					: timer.state === "paused"
						? (timer.remainingMs ?? 0)
						: 0;
			const origin: Record<string, string> = {};
			if (timer.origin.widgetId) origin.widgetId = timer.origin.widgetId;
			if (timer.origin.step) origin.step = timer.origin.step;
			await invoke(
				timer.state === "finished" ? "timer.dismiss" : "timer.cancel",
				{ timerId: timer.id },
			);
			await invoke("timer.start", {
				durationMs: Math.round(left / 1000) * 1000 + 60_000,
				...(timer.label ? { label: timer.label } : {}),
				origin,
			});
		},
	};
}
