/**
 * `entities` capability, schema version 1 (design 4.1, 5.5; capability catalog). Provider-neutral
 * household entities with their state and the provider's access policy for each, so the core can
 * apply it to `entities.call` (docs/plugins/home-assistant.md, "Entity access policy").
 *
 * - `access`: `read` (no actions), `allowed` (UI and other channels), or `confirm` (UI allowed;
 *   a non-UI request stays pending until confirmed on the device).
 * - `pinActions`: actions that need the settings PIN, when one is set, both from the UI and to
 *   approve a pending request.
 *
 * Entity ids are the provider's own; consumers see them prefixed (ADR-020).
 */

import { isObj } from "./check";
import {
	bool,
	check,
	exactly,
	id,
	instant,
	list,
	matching,
	nullable,
	num,
	oneOf,
	opt,
	record,
	refine,
	scalar,
	text,
	type Spec,
} from "./project";

export type EntityAccess = "read" | "allowed" | "confirm";

/**
 * What a light can do and how it is set now. Optional values are unknown or do not apply, for
 * example while it is off. Set with `turn_on` and the data of {@link LightTurnOnData}.
 */
export interface LightInfo {
	dimmable: boolean;
	/** Percent, 1 to 100. */
	brightness?: number;
	/** White temperature in kelvin: the range it supports and, in white mode, the current one. */
	temperature?: { min: number; max: number; value?: number };
	/** Whether a colour can be chosen. */
	color: boolean;
	/** The shade it shows now, in either mode: degrees 0 to 360, and percent 0 to 100. */
	shade?: { hue: number; saturation: number };
}

/** Data for a light's `turn_on` action. Send a temperature or a colour, not both. */
export interface LightTurnOnData {
	brightness_pct?: number;
	color_temp_kelvin?: number;
	/** Hue 0 to 360, saturation 0 to 100. */
	hs_color?: [number, number];
}

export interface EntityInfo {
	id: string;
	name: string;
	domain: string;
	state: string;
	/** A small, display-safe subset of attributes. */
	attributes?: Record<string, string | number | boolean | null>;
	area?: string;
	/** A group's member entity ids (for example a room's light group). */
	members?: string[];
	/** For lights whose provider says what they support. */
	light?: LightInfo;
	access: EntityAccess;
	/** Actions the provider accepts for it. */
	actions: string[];
	pinActions?: string[];
}

export interface EntitiesState {
	version: 1;
	entities: EntityInfo[];
	updatedAt: string;
}

export const ENTITY_LIMITS = {
	entities: 2000,
	actions: 30,
	members: 200,
	dataBytes: 2048,
} as const;

/** Domains whose non-UI actions always need on-device confirmation (design 4.1 policy floor). */
export const CONFIRM_FLOOR_DOMAINS: readonly string[] = [
	"lock",
	"alarm_control_panel",
	"cover",
];

const NAME = /^[a-z0-9_]{1,64}$/;

/**
 * Check entities state against its spec (ADR-041): the problem that refuses it, or null. Invalid
 * optional values are not problems: the core drops them.
 */
export function checkEntitiesState(data: unknown): string | null {
	return check(ENTITIES_STATE_SPEC, data);
}

export function mapEntityIds(
	where: "state" | "params" | "result",
	_q: string,
	value: unknown,
	fn: (id: string) => string,
): unknown {
	if (where !== "state" || !isObj(value) || !Array.isArray(value.entities))
		return value;
	return {
		...value,
		entities: (value.entities as EntityInfo[]).map((e) => ({
			...e,
			id: fn(e.id),
			...(e.members ? { members: e.members.map(fn) } : {}),
		})),
	};
}

// ---- Projection (ADR-041) -------------------------------------------------------------------

const kelvin = () => num({ min: 500, max: 20_000 });

export const ENTITIES_STATE_SPEC: Spec<EntitiesState> = {
	version: exactly(1),
	entities: list(
		{
			id: id(),
			name: text(),
			domain: matching(NAME),
			// Shown, never sent back: a provider's odd value is cleaned, not refused.
			state: text(255),
			attributes: opt(record(nullable(scalar()))),
			area: opt(text()),
			members: opt(list(id(), ENTITY_LIMITS.members)),
			light: opt({
				dimmable: bool,
				brightness: opt(num({ min: 1, max: 100 })),
				temperature: opt(
					refine<NonNullable<LightInfo["temperature"]>>(
						{ min: kelvin(), max: kelvin(), value: opt(kelvin()) },
						(k) => (k.max >= k.min ? null : "max is below min"),
					),
				),
				color: bool,
				shade: opt({
					hue: num({ min: 0, max: 360 }),
					saturation: num({ min: 0, max: 100 }),
				}),
			}),
			access: oneOf({ read: true, allowed: true, confirm: true }),
			actions: list(matching(NAME), ENTITY_LIMITS.actions),
			pinActions: opt(list(id(), ENTITY_LIMITS.actions)),
		},
		ENTITY_LIMITS.entities,
	),
	updatedAt: instant(),
};
