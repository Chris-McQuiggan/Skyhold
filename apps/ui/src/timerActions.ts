/** Timer actions shared by the timers element, the dock and the timer sheet. */
import { AGAIN_MINUTES, type Timer } from "@skyhold/core";
import { useCoreState, useInvoke } from "./bridge/useCore";

const MINUTE_MS = 60_000;

export function useTimerActions() {
	const invoke = useInvoke();
	const alarms = useCoreState<string[]>("timers.alarms", []);
	/** Stop one that has finished, and start it again under its name. */
	async function restart(timer: Timer, minutes: number) {
		const { widgetId, step } = timer.origin;
		await invoke("timer.dismiss", { timerId: timer.id });
		await invoke("timer.start", {
			durationMs: minutes * MINUTE_MS,
			...(timer.label ? { label: timer.label } : {}),
			origin: {
				...(widgetId ? { widgetId } : {}),
				...(step ? { step } : {}),
			},
		});
	}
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
			await restart(timer, 1);
		},
		/** An alarm of the assistant's rings, so it is snoozed and not given a minute more (ADR-051). */
		snoozes: (timer: Timer) =>
			timer.state === "finished" && alarms.value.includes(timer.id),
		snooze: (timer: Timer) => restart(timer, AGAIN_MINUTES),
	};
}
