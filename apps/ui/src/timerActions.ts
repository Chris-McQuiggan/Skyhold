/** Timer actions shared by the timers element, the dock and the timer sheet. */
import type { Timer } from "@skyhold/core";
import { useInvoke } from "./bridge/useCore";

const MINUTE_MS = 60_000;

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
		/** +1 min: a timer gets a minute more, and one that has finished starts again for a minute. */
		plusOne: async (timer: Timer) => {
			if (timer.state !== "finished") {
				await invoke("timer.extend", { timerId: timer.id, byMs: MINUTE_MS });
				return;
			}
			const { widgetId, step } = timer.origin;
			await invoke("timer.dismiss", { timerId: timer.id });
			await invoke("timer.start", {
				durationMs: MINUTE_MS,
				...(timer.label ? { label: timer.label } : {}),
				origin: {
					...(widgetId ? { widgetId } : {}),
					...(step ? { step } : {}),
				},
			});
		},
	};
}
