/**
 * Display power settings (design 4.7) from the `displayPower` section of config.jsonc: when the
 * display dims and turns off, and what counts as activity. Administrator only: the panel's own
 * settings do not show them. Applied to the core's idle rules at start and on each save.
 */
import {
	DEFAULT_IDLE_POLICY,
	type IdlePolicy,
	type JsonSchema,
} from "@skyhold/core";
import type { DisplayPowerSection } from "./config-types";

const minutes: JsonSchema = {
	anyOf: [{ const: false }, { type: "number", minimum: 1, maximum: 1440 }],
};

export const DISPLAY_POWER_SCHEMA: JsonSchema = {
	type: "object",
	additionalProperties: false,
	properties: {
		offAfterMinutes: minutes,
		activity: {
			type: "array",
			minItems: 1,
			maxItems: 2,
			items: { enum: ["presence", "touch"] },
		},
		dimAfterMinutes: minutes,
		dimBrightness: { type: "integer", minimum: 1, maximum: 99 },
		wakeGuardSeconds: { type: "number", minimum: 0, maximum: 10 },
	},
};

const ms = (m: number | false | undefined): number | null | undefined =>
	m === undefined ? undefined : m === false ? null : Math.round(m * 60_000);

/** The core's idle policy for a `displayPower` section (absent: the defaults). */
export function idlePolicyFrom(section?: DisplayPowerSection): IdlePolicy {
	const off = ms(section?.offAfterMinutes);
	const dim = ms(section?.dimAfterMinutes);
	return {
		...DEFAULT_IDLE_POLICY,
		...(off !== undefined
			? { sleepAfterMs: off, presenceSleepAfterMs: off }
			: {}),
		...(section?.activity?.length ? { activity: [...section.activity] } : {}),
		...(dim !== undefined ? { dimAfterMs: dim } : {}),
		...(section?.dimBrightness !== undefined
			? { dimBrightnessPct: section.dimBrightness }
			: {}),
		...(section?.wakeGuardSeconds !== undefined
			? { wakeGuardMs: Math.round(section.wakeGuardSeconds * 1000) }
			: {}),
	};
}
