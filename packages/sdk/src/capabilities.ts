/**
 * Capability identifiers (design 5.3, docs/architecture/capabilities.md). Each capability's data
 * schema is in `capability-data.ts` and its queries in `queries.ts`.
 */

export const CAPABILITY_IDS = [
	"calendar.events",
	"weather.current",
	"weather.forecast",
	"photos",
	"recipes",
	"media.library",
	"media.players",
	"video.library",
	"tv.live",
	"spoken.library",
	"camera.stream",
	"entities",
	"presence",
	"travel.time",
	"transit.status",
	"transit.departures",
	"lists",
	"timers",
	"reminders",
	"assistant.presence",
	"display.control",
] as const;

export type CapabilityId = (typeof CAPABILITY_IDS)[number];

export function isCapabilityId(value: string): value is CapabilityId {
	return (CAPABILITY_IDS as readonly string[]).includes(value);
}
