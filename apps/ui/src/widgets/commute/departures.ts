/** Which of a board's trains are still to come, and in how many minutes. */
import type { Departure, DepartureBoard } from "@skyhold/sdk";

/** A delayed train with no known time may go long after it should have: kept this long. */
const DELAYED_MS = 60 * 60_000;

const at = (d: Departure): number =>
	Date.parse(
		(d.state === "cancelled" ? d.scheduledAt : d.expectedAt) ??
			d.scheduledAt ??
			d.expectedAt!,
	);

/** Trains whose time has passed go, also while no update comes. */
export const upcoming = (
	list: readonly Departure[],
	nowMs: number,
): Departure[] =>
	list.filter((d) =>
		d.state === "delayed" ? at(d) + DELAYED_MS >= nowMs : at(d) >= nowMs,
	);

export const dueMinutes = (d: Departure, nowMs: number): number =>
	Math.max(0, Math.floor((at(d) - nowMs) / 60_000));

/** A board that answered this recently is current, whatever else its provider is failing at. */
const CURRENT_MS = 2 * 60_000;

/** When a board's data is from, if it has a problem or is old; null while it is current. */
export function boardSince(
	s: { item: DepartureBoard | null; staleSince: number | null },
	nowMs: number,
): number | null {
	if (!s.item) return null;
	const updatedAt = s.item.updatedAt ? Date.parse(s.item.updatedAt) : null;
	if (updatedAt === null) return s.item.problem ? null : s.staleSince;
	return s.item.problem ||
		(s.staleSince !== null && nowMs - updatedAt > CURRENT_MS)
		? updatedAt
		: null;
}
