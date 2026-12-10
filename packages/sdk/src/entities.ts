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
	dataBytes: 2048,
} as const;

/** Domains whose non-UI actions always need on-device confirmation (design 4.1 policy floor). */
export const CONFIRM_FLOOR_DOMAINS: readonly string[] = [
	"lock",
	"alarm_control_panel",
	"cover",
];

const NAME = /^[a-z0-9_]{1,64}$/;

const within = (v: unknown, min: number, max: number) =>
	typeof v === "number" && v >= min && v <= max;

function lightOk(l: unknown): boolean {
	if (!isObj(l)) return false;
	if (typeof l.dimmable !== "boolean" || typeof l.color !== "boolean")
		return false;
	if (l.brightness !== undefined && !within(l.brightness, 1, 100)) return false;
	if (l.temperature !== undefined) {
		const k = l.temperature;
		if (
			!isObj(k) ||
			!within(k.min, 500, 20_000) ||
			!within(k.max, k.min as number, 20_000) ||
			(k.value !== undefined && !within(k.value, 500, 20_000))
		)
			return false;
	}
	if (l.shade === undefined) return true;
	return (
		isObj(l.shade) &&
		within(l.shade.hue, 0, 360) &&
		within(l.shade.saturation, 0, 100)
	);
}

export function checkEntitiesState(data: unknown): string | null {
	if (!isObj(data) || data.version !== 1) return "unsupported version";
	if (
		!Array.isArray(data.entities) ||
		data.entities.length > ENTITY_LIMITS.entities
	)
		return `needs at most ${ENTITY_LIMITS.entities} entities`;
	for (const e of data.entities) {
		if (!isObj(e) || typeof e.id !== "string" || typeof e.name !== "string")
			return "entity needs an id and a name";
		if (typeof e.domain !== "string" || !NAME.test(e.domain))
			return "bad domain";
		if (typeof e.state !== "string") return "entity needs a state";
		if (!["read", "allowed", "confirm"].includes(e.access as string))
			return "bad access";
		if (
			!Array.isArray(e.actions) ||
			e.actions.length > ENTITY_LIMITS.actions ||
			!e.actions.every((a) => typeof a === "string" && NAME.test(a))
		)
			return "bad actions";
		if (
			e.pinActions !== undefined &&
			!(
				Array.isArray(e.pinActions) &&
				e.pinActions.every((a) => typeof a === "string")
			)
		)
			return "bad pinActions";
		if (
			e.members !== undefined &&
			!(
				Array.isArray(e.members) &&
				e.members.length <= 200 &&
				e.members.every((m) => typeof m === "string")
			)
		)
			return "bad members";
		if (e.light !== undefined && !lightOk(e.light)) return "bad light";
		if (e.attributes !== undefined) {
			if (!isObj(e.attributes)) return "bad attributes";
			for (const v of Object.values(e.attributes))
				if (v !== null && !["string", "number", "boolean"].includes(typeof v))
					return "attributes must be plain values";
		}
	}
	return typeof data.updatedAt === "string" ? null : "needs updatedAt";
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
