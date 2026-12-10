/**
 * Clock and date formatting with Temporal and Intl (ADR-007): no date library, no polyfill.
 * Times are shown in the configured IANA time zone and locale.
 */

import { onScopeDispose, shallowRef, type Ref } from "vue";

// One clock for the whole renderer, so every countdown and clock agrees.
const now = shallowRef(Temporal.Now.instant());
let users = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

function tick() {
	now.value = Temporal.Now.instant();
	timer = setTimeout(tick, 1000 - (now.value.epochMilliseconds % 1000) + 5);
}

/** The current instant, ticking at the start of every second. */
export function useNow(): Ref<Temporal.Instant> {
	if (users++ === 0) {
		now.value = Temporal.Now.instant();
		timer = setTimeout(tick, 1000 - (now.value.epochMilliseconds % 1000) + 5);
	}
	onScopeDispose(() => {
		if (--users === 0 && timer) {
			clearTimeout(timer);
			timer = null;
		}
	});
	return now;
}

/**
 * Bring the clock up to date now, rather than at the next tick. Called when timers change, so
 * a timer that has just started never reads one second longer than its duration.
 */
export function refreshNow(): void {
	now.value = Temporal.Now.instant();
}

const TIME_OF_DAY = { hour: "2-digit", minute: "2-digit" } as const;

export function formatTime(
	instant: Temporal.Instant,
	locale: string,
	timeZone: string,
): string {
	return instant
		.toZonedDateTimeISO(timeZone)
		.toLocaleString(locale, TIME_OF_DAY);
}

/** A wall-clock time, such as an event's start, as `formatTime` shows an instant. */
export function formatPlainTime(
	time: Temporal.PlainTime,
	locale: string,
): string {
	return time.toLocaleString(locale, TIME_OF_DAY);
}

export function formatLongDate(
	instant: Temporal.Instant,
	locale: string,
	timeZone: string,
): string {
	return instant
		.toZonedDateTimeISO(timeZone)
		.toLocaleString(locale, { weekday: "long", day: "numeric", month: "long" });
}

export function formatShortDate(
	instant: Temporal.Instant,
	locale: string,
	timeZone: string,
): string {
	return instant.toZonedDateTimeISO(timeZone).toLocaleString(locale, {
		weekday: "short",
		day: "numeric",
		month: "short",
	});
}
