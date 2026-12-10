import { inject, type InjectionKey } from "vue";

/** Opens the timer sheet from anywhere: one timer's controls, or the list of all timers. */
export interface TimerUi {
	manage(timerId: string): void;
	list(): void;
	/** The quick-start sheet, or straight to its number pad with `custom`. */
	start(options?: { custom?: boolean }): void;
}

export const TIMER_UI: InjectionKey<TimerUi> = Symbol("timer-ui");

export function useTimerUi(): TimerUi {
	return inject(TIMER_UI, {
		manage: () => {},
		list: () => {},
		start: () => {},
	});
}
