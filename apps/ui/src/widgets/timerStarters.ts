import type { Timer } from "@skyhold/core";

/**
 * One-tap starters for the idle timers element: the most recent timer, if it is not already a
 * preset, followed by every preset, so the defaults are always there.
 */
export interface Starter {
	label?: string;
	durationMs: number;
}

export function timerStarters(
	recent: Starter[],
	presetsMin: number[],
): Starter[] {
	const presets: Starter[] = presetsMin.map((m) => ({
		durationMs: m * 60_000,
	}));
	const latest = recent[0];
	const isPreset =
		latest &&
		!latest.label &&
		presets.some((p) => p.durationMs === latest.durationMs);
	return latest && !isPreset ? [latest, ...presets] : presets;
}

/** A short duration in the locale's units, for example "9 mins" (en-GB) or "9 Min." (de-DE). */
export function formatDuration(ms: number, locale: string): string {
	const total = Math.round(ms / 1000);
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const seconds = total % 60;
	const unit = (value: number, u: "hour" | "minute" | "second") =>
		new Intl.NumberFormat(locale, {
			style: "unit",
			unit: u,
			unitDisplay: "short",
		}).format(value);
	const parts = [
		hours ? unit(hours, "hour") : "",
		minutes ? unit(minutes, "minute") : "",
		seconds || (!hours && !minutes) ? unit(seconds, "second") : "",
	].filter(Boolean);
	return parts.join(" ");
}

/**
 * A timer's label, or its length when it has none: several timers all called "Timer" could not
 * be told apart.
 */
export function timerName(timer: Timer, locale: string): string {
	return timer.label ?? formatDuration(timer.durationMs, locale);
}
