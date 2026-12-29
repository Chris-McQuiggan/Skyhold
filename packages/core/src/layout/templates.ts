/**
 * Shipped layout templates: the ambient view (design 8.1) and the working layout (8.2).
 * Starting values; tune on the panel. Users may edit saved copies in edit mode.
 */

import { AMBIENT_LAYOUT } from "@skyhold/sdk";
import type { LayoutTemplate } from "./types";

export const AMBIENT_TEMPLATE_ID = AMBIENT_LAYOUT;
export const WORKING_TEMPLATE_ID = "working";

export const AMBIENT_TEMPLATE: LayoutTemplate = {
	id: AMBIENT_TEMPLATE_ID,
	kind: "ambient",
	bands: [
		{
			id: "glance",
			zone: "stretch",
			weight: 1,
			role: "elements",
			target: "none",
			slots: [
				{ id: "clock", weight: 3, element: "clock" },
				{ id: "weather", weight: 2, element: "weather" },
				{ id: "assistant", weight: 1, element: "assistant" },
			],
		},
		{
			id: "photos",
			zone: "adult",
			weight: 1,
			role: "elements",
			target: "apply-working",
			collapsible: true,
			slots: [{ id: "photos", weight: 1, element: "photos" }],
		},
		{
			id: "agenda",
			zone: "adult",
			weight: 1,
			role: "elements",
			target: "apply-working",
			collapsible: true,
			slots: [
				{ id: "calendar", weight: 3, element: "agenda" },
				{ id: "commute", weight: 2, element: "commute" },
			],
		},
		{
			id: "shared",
			zone: "shared",
			weight: 1,
			role: "elements",
			target: "band",
			collapsible: true,
			slots: [
				{ id: "timers", weight: 3, element: "ambient-timers" },
				{ id: "now-playing", weight: 2, element: "now-playing" },
			],
		},
	],
};

export const WORKING_TEMPLATE: LayoutTemplate = {
	id: WORKING_TEMPLATE_ID,
	kind: "working",
	bands: [
		{
			id: "status",
			zone: "stretch",
			weight: 1,
			fixedPx: 120,
			role: "status",
			target: "none",
			slots: [{ id: "status", weight: 1, element: "status-strip" }],
		},
		{
			id: "main",
			zone: "adult",
			weight: 1,
			role: "widget",
			target: "band",
			collapsible: true,
			growsUp: true,
			slots: [{ id: "main", weight: 1 }],
		},
		{
			id: "shared",
			zone: "shared",
			weight: 1,
			role: "widget",
			target: "band",
			collapsible: true,
			growsUp: true,
			slots: [{ id: "shared", weight: 1 }],
		},
	],
};

export const DEFAULT_TEMPLATES: readonly LayoutTemplate[] = [
	AMBIENT_TEMPLATE,
	WORKING_TEMPLATE,
];

/** A layout element's instance id: stable, so its settings survive while another layout shows. */
export const elementId = (templateId: string, bandId: string, slotId: string) =>
	`el-${templateId}-${bandId}-${slotId}`;

/** Ids of every element of a type in these saved layouts, shown or not. */
export function elementIdsOf(
	templates: Iterable<LayoutTemplate>,
	type: string,
): string[] {
	const ids: string[] = [];
	for (const t of templates)
		for (const band of t.bands)
			for (const slot of band.slots)
				if (slot.element === type)
					ids.push(slot.instanceId ?? elementId(t.id, band.id, slot.id));
	return ids;
}
