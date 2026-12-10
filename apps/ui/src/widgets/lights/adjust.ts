/**
 * Brightness, warmth and colour for one light or for a room's lights together. What can be
 * adjusted is what any of them supports, and a change goes only to those that support it.
 */
import type { EntityInfo, LightTurnOnData } from "@skyhold/sdk";
import { canSwitch, isAvailable, isOn, type Room } from "./rooms";

export interface Adjustable {
	dimmable: boolean;
	color: boolean;
	/** The value is null when none shows a white, for example in colour mode. */
	temperature: { min: number; max: number; value: number | null } | null;
	/** The average of those that are on; 0 when none is. */
	brightness: number;
	shade: { hue: number; saturation: number } | null;
	/** CSS colour the light shows now, or null when it is off or does not say. */
	tint: string | null;
}

export type Change =
	| { brightness: number }
	| { temperature: number }
	| { hue: number; saturation: number };

export interface LightCall {
	entity: string;
	action: "turn_on" | "turn_off";
	data?: LightTurnOnData;
}

const usable = (e: EntityInfo) => isAvailable(e) && canSwitch(e);
const supports = (e: EntityInfo, change: Change) =>
	"brightness" in change
		? !!e.light?.dimmable
		: "temperature" in change
			? !!e.light?.temperature
			: !!e.light?.color;

/** Some of its lights are on and some off; not known when any of them is unlisted. */
export function partlyLit(r: Room): { on: number; total: number } | null {
	const total = r.lights.filter(isAvailable).length;
	const on = r.lights.filter((e) => isAvailable(e) && isOn(e)).length;
	return !r.unlisted && on > 0 && on < total ? { on, total } : null;
}

/**
 * A partly lit room adjusts only the lights that are on, so dimming does not light the rest.
 * Otherwise it adjusts what its switch acts on, unless that cannot be adjusted and its lights
 * can.
 */
export function adjustTargets(r: Room): EntityInfo[] {
	const lights = r.lights.filter(usable);
	if (partlyLit(r)) return lights.filter(isOn);
	const can = (e: EntityInfo) =>
		e.light?.dimmable || e.light?.color || e.light?.temperature;
	return r.targets.some(can) || !lights.some(can) ? r.targets : lights;
}

export const cssColor = (hue: number, saturation: number) =>
	`hsl(${Math.round(hue)} 100% ${Math.round(100 - saturation / 2)}%)`;

export function adjustable(entities: EntityInfo[]): Adjustable {
	const usableLights = entities.filter((e) => usable(e) && e.light);
	const lit = usableLights.filter(isOn);
	const levels = lit.flatMap((e) =>
		e.light!.dimmable && e.light!.brightness ? [e.light!.brightness] : [],
	);
	const ranges = usableLights.flatMap((e) => e.light!.temperature ?? []);
	const min = Math.min(...ranges.map((r) => r.min));
	const max = Math.max(...ranges.map((r) => r.max));
	const value = lit.find((e) => e.light!.temperature?.value)?.light!
		.temperature!.value;
	const shade = lit.find((e) => e.light!.shade)?.light!.shade ?? null;
	return {
		dimmable: usableLights.some((e) => e.light!.dimmable),
		color: usableLights.some((e) => e.light!.color),
		temperature: ranges.length ? { min, max, value: value ?? null } : null,
		brightness: levels.length
			? Math.round(levels.reduce((a, b) => a + b, 0) / levels.length)
			: 0,
		shade,
		tint: shade && cssColor(shade.hue, shade.saturation),
	};
}

export const canAdjust = (a: Adjustable) =>
	a.dimmable || a.color || a.temperature !== null;

export function adjustCalls(
	entities: EntityInfo[],
	change: Change,
): LightCall[] {
	return entities
		.filter((e) => usable(e) && supports(e, change))
		.map((e) => {
			if ("brightness" in change)
				return change.brightness < 1
					? { entity: e.id, action: "turn_off" }
					: {
							entity: e.id,
							action: "turn_on",
							data: { brightness_pct: change.brightness },
						};
			if ("temperature" in change) {
				const { min, max } = e.light!.temperature!;
				const kelvin = Math.min(max, Math.max(min, change.temperature));
				return {
					entity: e.id,
					action: "turn_on",
					data: { color_temp_kelvin: kelvin },
				};
			}
			return {
				entity: e.id,
				action: "turn_on",
				data: { hs_color: [change.hue, change.saturation] },
			};
		});
}
