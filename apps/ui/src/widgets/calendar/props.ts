import type { CalendarEvent } from "@skyhold/sdk";
import type { CalendarMeta } from "./meta";

/** Props every calendar view receives. */
export interface ViewProps {
	events: CalendarEvent[];
	meta: Record<string, CalendarMeta>;
	/** The day the view is positioned on. */
	anchor: Temporal.PlainDate;
	today: Temporal.PlainDate;
	now: Temporal.Instant;
	locale: string;
	timeZone: string;
	firstDay: number;
	/** The small ambient element rather than the full widget. */
	compact: boolean;
}
