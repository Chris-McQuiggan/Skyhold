/**
 * Lights grouped into rooms for the Lights widget, from the `entities` capability.
 *
 * - A room is an area. Its lights are the area's `light` entities that are not groups.
 * - A room's switch acts on the room's groups (for example a Hue room) when it has any, so the
 *   provider switches the room in one action; otherwise on each light.
 * - A group without an area that spans rooms ("Upstairs", "Home") is a house switch of its own.
 *   Its lights are its members, through groups within it; members the provider does not publish
 *   (hidden, say) are counted as unlisted. It is on when the group says so.
 * - Lights with no area and no group are listed under "Other".
 * - A room is on when any of its available lights is on. Unavailable lights are listed but not
 *   counted, and cannot be switched.
 */
import type { EntityInfo } from "@skyhold/sdk";

export interface Room {
	/** The area name, or null for lights without one. */
	name: string | null;
	lights: EntityInfo[];
	/** What the room's switch acts on. */
	targets: EntityInfo[];
	on: number;
	available: number;
	/** A house group's members that are not published. */
	unlisted: number;
}

export const isOn = (e: EntityInfo) => e.state === "on";
export const isAvailable = (e: EntityInfo) =>
	e.state !== "unavailable" && e.state !== "unknown";
export const canSwitch = (e: EntityInfo) =>
	e.access !== "read" &&
	e.actions.includes("turn_on") &&
	e.actions.includes("turn_off");

export function lightRooms(
	entities: EntityInfo[],
	locale: string,
): {
	rooms: Room[];
	house: Room[];
} {
	const lights = entities.filter((e) => e.domain === "light");
	const groups = lights.filter((e) => e.members?.length);
	const singles = lights.filter((e) => !e.members?.length);
	const byArea = new Map<string | null, EntityInfo[]>();
	for (const l of singles) {
		const key = l.area ?? null;
		byArea.set(key, [...(byArea.get(key) ?? []), l]);
	}
	// A group in an area with no lights of its own (its bulbs are hidden) still makes a room.
	for (const g of groups)
		if (g.area && !byArea.has(g.area)) byArea.set(g.area, []);
	const room = (
		name: string | null,
		members: EntityInfo[],
		own: EntityInfo[],
	): Room => {
		// A room whose lights are all hidden is counted by its groups.
		const counted = (members.length ? members : own).filter(isAvailable);
		return {
			name,
			lights: [...members].sort((a, b) => a.name.localeCompare(b.name, locale)),
			targets: (own.length ? own : members).filter(
				(e) => isAvailable(e) && canSwitch(e),
			),
			on: counted.filter(isOn).length,
			available: counted.length,
			unlisted: 0,
		};
	};
	const rooms = [...byArea.entries()]
		.map(([area, members]) =>
			room(
				area,
				members,
				area === null ? [] : groups.filter((g) => g.area === area),
			),
		)
		.filter((r) => r.lights.length || r.targets.length)
		.sort((a, b) =>
			a.name === null
				? 1
				: b.name === null
					? -1
					: a.name.localeCompare(b.name, locale),
		);
	const byId = new Map(lights.map((l) => [l.id, l]));
	/** A group's lights, through groups within it (which may name each other). */
	const membersOf = (group: EntityInfo) => {
		const found: EntityInfo[] = [];
		const seen = new Set([group.id]);
		let unlisted = 0;
		const walk = (ids: string[]) => {
			for (const id of ids) {
				if (seen.has(id)) continue;
				seen.add(id);
				const e = byId.get(id);
				if (!e) unlisted++;
				else if (e.members?.length) walk(e.members);
				else found.push(e);
			}
		};
		walk(group.members ?? []);
		found.sort((a, b) => a.name.localeCompare(b.name, locale));
		return { lights: found, unlisted };
	};
	const house = groups
		.filter((g) => !g.area)
		.map((g) => ({ ...room(g.name, [], [g]), ...membersOf(g) }))
		.filter((r) => r.targets.length)
		.sort((a, b) => a.name!.localeCompare(b.name!, locale));
	return { rooms, house };
}
