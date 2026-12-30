/** Timer helpers for the renderer: reading `timers.items` and formatting time left. */
import type { Timer } from "@skyhold/core";
import { computed, watch } from "vue";
import { useCoreState } from "./bridge/useCore";
import { refreshNow } from "./time";

export function useTimers() {
	const items = useCoreState<Record<string, Timer>>("timers.items", {});
	watch(items, refreshNow);
	const all = computed(() => Object.values(items.value));
	return {
		all,
		active: computed(() => orderTimers(all.value, Date.now())),
		/** Finished timers first (they need attention), then the rest soonest first. */
		ordered: computed(() => [
			...all.value
				.filter((t) => t.state === "finished")
				.sort((a, b) => (a.endsAt ?? 0) - (b.endsAt ?? 0)),
			...orderTimers(all.value, Date.now()),
		]),
		finished: computed(() =>
			all.value
				.filter((t) => t.state === "finished")
				.sort((a, b) => (a.endsAt ?? 0) - (b.endsAt ?? 0)),
		),
	};
}

/**
 * Timers that have not finished, soonest to finish first: running timers by time left, then
 * paused ones (which will not finish until resumed) by time left.
 */
export function orderTimers(timers: Timer[], nowMs: number): Timer[] {
	return timers
		.filter((t) => t.state !== "finished")
		.sort(
			(a, b) =>
				Number(a.state === "paused") - Number(b.state === "paused") ||
				remaining(a, nowMs) - remaining(b, nowMs) ||
				a.createdAt - b.createdAt,
		);
}

/** The longest that a timer ever had left: its length, or more when it was given more time. */
const total = (t: Timer) => t.totalMs ?? t.durationMs;

export function remaining(t: Timer, nowMs: number): number {
	if (t.state === "paused") return t.remainingMs ?? 0;
	if (t.state === "finished") return 0;
	// Never more than it can have, even if `nowMs` is a moment old.
	return Math.min(total(t), Math.max(0, (t.endsAt ?? 0) - nowMs));
}

/** "4:05" or "1:02:03", in the locale's digits. Rounded up, so a timer never shows 0:00 early. */
export function formatRemaining(ms: number, locale: string): string {
	const total = Math.ceil(ms / 1000);
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const seconds = total % 60;
	const duration = Temporal.Duration.from({ hours, minutes, seconds });
	return new Intl.DurationFormat(locale, {
		style: "digital",
		hoursDisplay: "auto",
	}).format(duration);
}

export function progress(t: Timer, nowMs: number): number {
	return total(t) > 0 ? 1 - remaining(t, nowMs) / total(t) : 1;
}
