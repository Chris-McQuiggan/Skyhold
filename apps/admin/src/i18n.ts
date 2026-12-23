/**
 * Admin GUI strings (ADR-031): en-GB only in v1, but every string goes through vue-i18n so other
 * locales can be added as `locales/<bcp47>/admin.json`. Dates and times use Intl in the hub's
 * time zone (ADR-007).
 */
import { ref } from "vue";
import { createI18n } from "vue-i18n";
import { healthLines, healthText, type HealthMessage } from "@skyhold/core";
import enGB from "../locales/en-GB/admin.json";
// Health text, shared with the panel and the hub log (ADR-043).
import problemsEnGB from "../../../packages/core/locales/en-GB/problems.json";
// The hub's own API text, shipped with the shell, which logs from the same file (ADR-043).
import apiEnGB from "../../shell/locales/en-GB/api.json";

export const i18n = createI18n({
	legacy: false,
	locale: "en-GB",
	fallbackLocale: "en-GB",
	messages: { "en-GB": { ...enGB, problems: problemsEnGB, api: apiEnGB } },
});

/**
 * What a health item says, a line per message (ADR-043), or its status when it gives no reason.
 */
export function problemLines(item: {
	status: string;
	reason?: string;
	messages?: HealthMessage[];
}): string[] {
	const { t, te, locale } = i18n.global;
	const lines = healthLines(
		item,
		(key, named) => (te(key) ? t(key, named) : undefined),
		locale.value,
	);
	return lines.length ? lines : [t(`status.${item.status}`)];
}

/** Messages from the hub (ADR-043), a line each in the console's language. */
export function messageLines(messages: HealthMessage[]): string[] {
	return problemLines({ status: "", messages });
}

/** One message from the hub in the console's language (ADR-043), or its English when it has none. */
export function saysText(
	says: HealthMessage | undefined,
	english: string,
): string;
export function saysText(
	says: HealthMessage | undefined,
	english: string | undefined,
): string | undefined;
export function saysText(
	says: HealthMessage | undefined,
	english: string | undefined,
): string | undefined {
	if (!says) return english;
	const { t, te, locale } = i18n.global;
	return healthText(
		says,
		(key, named) => (te(key) ? t(key, named) : undefined),
		locale.value,
	);
}

/** The hub's time zone, from its settings once loaded. */
export const timeZone = ref<string | undefined>(undefined);

export function formatTime(ms: number | null | undefined): string {
	if (ms === null || ms === undefined) return "—";
	return new Intl.DateTimeFormat("en-GB", {
		dateStyle: "medium",
		timeStyle: "medium",
		...(timeZone.value ? { timeZone: timeZone.value } : {}),
	}).format(ms);
}

/** A time of day, for deadlines a few minutes away. */
export function formatClock(ms: number): string {
	return new Intl.DateTimeFormat("en-GB", {
		timeStyle: "medium",
		...(timeZone.value ? { timeZone: timeZone.value } : {}),
	}).format(ms);
}

export function formatBytes(bytes: number | null | undefined): string {
	if (bytes === null || bytes === undefined) return "—";
	const units = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"];
	let v = bytes;
	let i = 0;
	while (v >= 1024 && i < units.length - 1) {
		v /= 1024;
		i++;
	}
	return new Intl.NumberFormat("en-GB", {
		style: "unit",
		unit: units[i],
		unitDisplay: "short",
		maximumFractionDigits: 1,
	}).format(v);
}

export function formatDuration(seconds: number): string {
	const parts = {
		days: Math.floor(seconds / 86400),
		hours: Math.floor((seconds % 86400) / 3600),
		minutes: Math.floor((seconds % 3600) / 60),
	};
	const DurationFormat = (
		Intl as unknown as {
			DurationFormat?: new (
				locale: string,
				options: { style: string; minutesDisplay: string },
			) => { format(d: typeof parts): string };
		}
	).DurationFormat;
	if (DurationFormat)
		return new DurationFormat("en-GB", {
			style: "long",
			minutesDisplay: "always",
		}).format(parts);
	return new Intl.NumberFormat("en-GB", {
		style: "unit",
		unit: "hour",
		unitDisplay: "long",
		maximumFractionDigits: 1,
	}).format(seconds / 3600);
}
