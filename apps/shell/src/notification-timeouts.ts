/**
 * How long notifications show before they time out into the notification center (design 4.4,
 * ADR-038), how long alarms ring and whether the center keeps interrupts (ADR-044), from the
 * `notifications` section of config.jsonc. Administrator only: the panel's own settings do not
 * show them. Applied to the core at start and on each save.
 *
 * Each time names its own unit: `"30s"`, `"10m"` or `"2h"`, from 1 second to 24 hours, or false
 * for never (a timeout, ringing again) or until dismissed (ringing).
 */
import {
	DEFAULT_ALARM_RING_POLICY,
	DEFAULT_NOTIFICATION_POLICY,
	list,
	message,
	type AlarmRingPolicy,
	type HealthMessage,
	type JsonSchema,
	type Urgency,
} from "@skyhold/core";
import type { NotificationsSection, TimeoutSetting } from "./config-types";

/** The longest a timeout may be: 24 hours. */
export const MAX_TIMEOUT_MS = 24 * 60 * 60_000;

const UNIT_MS = { s: 1_000, m: 60_000, h: 60 * 60_000 } as const;
const DURATION = /^([1-9][0-9]{0,4})([smh])$/;

const timeout: JsonSchema = {
	anyOf: [{ const: false }, { type: "string", pattern: DURATION.source }],
};

export const NOTIFICATIONS_SCHEMA: JsonSchema = {
	type: "object",
	additionalProperties: false,
	properties: {
		timeouts: {
			type: "object",
			additionalProperties: false,
			properties: {
				info: timeout,
				notice: timeout,
				alarm: timeout,
				interrupt: timeout,
			},
		},
		alarms: {
			type: "object",
			additionalProperties: false,
			properties: { ringFor: timeout, ringAgainAfter: timeout },
		},
		center: {
			type: "object",
			additionalProperties: false,
			properties: { interrupts: { type: "boolean" } },
		},
	},
};

const URGENCIES: readonly Urgency[] = ["info", "notice", "alarm", "interrupt"];

/** `"10m"` → 600 000; null for a value that is not a duration. */
export function durationMs(value: string): number | null {
	const m = DURATION.exec(value);
	return m ? Number(m[1]) * UNIT_MS[m[2] as keyof typeof UNIT_MS] : null;
}

/** 600 000 → `"10m"`, in the largest whole unit, as config.jsonc writes it; null → `"false"`. */
export function durationText(ms: number | null): string {
	if (ms === null) return "false";
	for (const unit of ["h", "m"] as const)
		if (ms % UNIT_MS[unit] === 0) return `${ms / UNIT_MS[unit]}${unit}`;
	return `${ms / UNIT_MS.s}s`;
}

const tooLong = (value?: TimeoutSetting) =>
	typeof value === "string" && (durationMs(value) ?? 0) > MAX_TIMEOUT_MS;

/** The `alarms` times over 24 hours, once the schema has passed. */
export function alarmTimesTooLong(
	section?: NotificationsSection,
): Array<"ringFor" | "ringAgainAfter"> {
	return (["ringFor", "ringAgainAfter"] as const).filter((k) =>
		tooLong(section?.alarms?.[k]),
	);
}

/** A reason the timeouts cannot be used, once the schema has passed: one is over 24 hours. */
export function notificationTimeoutsProblem(
	section?: NotificationsSection,
): HealthMessage | undefined {
	const over = URGENCIES.filter((u) => tooLong(section?.timeouts?.[u]));
	return over.length
		? message("problems.config.timeoutsTooLong", { urgencies: list(over) })
		: undefined;
}

/**
 * The core's default timeouts for a `notifications` section (absent: the defaults): each urgency
 * as the administrator set it, in any order, null for one set to never (false), or its default
 * where it is left out.
 */
export function notificationTimeoutsFrom(
	section?: NotificationsSection,
): Record<Urgency, number | null> {
	const d = DEFAULT_NOTIFICATION_POLICY.defaultTimeoutMs;
	const ms = (urgency: Urgency) => {
		const value: TimeoutSetting | undefined = section?.timeouts?.[urgency];
		if (value === undefined) return d[urgency];
		if (value === false) return null;
		return durationMs(value) ?? d[urgency];
	};
	return {
		info: ms("info"),
		notice: ms("notice"),
		alarm: ms("alarm"),
		interrupt: ms("interrupt"),
	};
}

/** How alarms ring for a `notifications` section; what is left out uses its default. */
export function alarmRingPolicyFrom(
	section?: NotificationsSection,
): AlarmRingPolicy {
	const d = DEFAULT_ALARM_RING_POLICY;
	const ms = (value: TimeoutSetting | undefined, fallback: number | null) =>
		value === undefined
			? fallback
			: value === false
				? null
				: (durationMs(value) ?? fallback);
	return {
		ringForMs: ms(section?.alarms?.ringFor, d.ringForMs),
		ringAgainAfterMs: ms(section?.alarms?.ringAgainAfter, d.ringAgainAfterMs),
	};
}

/** Whether the notification center keeps ended interrupts. */
export const keepInterruptsFrom = (section?: NotificationsSection): boolean =>
	section?.center?.interrupts ?? DEFAULT_NOTIFICATION_POLICY.keepInterrupts;
