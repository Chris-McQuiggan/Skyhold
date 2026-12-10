/** Calendar colours and initials (design 8.3): calendars can be told apart without colour alone. */
import type { CalendarInfo } from "@skyhold/sdk";

const PALETTE = [
	"#1d5fb4",
	"#8e44ad",
	"#2e7d32",
	"#b8540c",
	"#c2185b",
	"#00838f",
	"#6d4c41",
];

export interface CalendarMeta {
	name: string;
	initial: string;
	color: string;
}

export function calendarMeta(
	calendars: CalendarInfo[],
): Record<string, CalendarMeta> {
	return Object.fromEntries(
		calendars.map((c, i) => [
			c.id,
			{
				name: c.name,
				initial: [...c.name.trim()][0]?.toUpperCase() ?? "?",
				color: PALETTE[i % PALETTE.length]!,
			},
		]),
	);
}
