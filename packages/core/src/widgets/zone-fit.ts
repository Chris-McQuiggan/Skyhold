/**
 * How elements fit their zones (ADR-024): whether an element scrolls, what the layout resolver
 * needs to know of each slot, and which zones of the saved layouts their bands overflow.
 */
import { slotMinHeight, type SlotInfo } from "../layout/resolve";
import {
	ZONES,
	type ElementOptions,
	type LayoutTemplate,
	type Zone,
	type ZoneSpans,
} from "../layout/types";
import { applySplits } from "../layout/zones";
import { resolveElementOptions, type WidgetType } from "./catalog";
import type { WidgetInstance } from "./model";

type Types = ReadonlyMap<string, WidgetType>;

/** Saved layouts' slots name element types, never widget instances. */
const NO_INSTANCES: ReadonlyMap<string, WidgetInstance> = new Map();

/** A zone of a saved layout whose bands do not fit their minimums. */
export interface Misfit {
	templateId: string;
	zone: Zone;
}

/** Whether the element in a slot scrolls: its own setting, else its type's default. */
export function scrolls(
	types: Types,
	slot: { element?: string; scroll?: boolean },
): boolean {
	const decl = slot.element ? types.get(slot.element)?.element : undefined;
	if (!decl || decl.scroll === "unsupported") return false;
	return slot.scroll ?? decl.scroll === "on";
}

/** What the layout resolver needs of a slot: its element's sizes, scrolling and options. */
export function slotInfo(
	types: Types,
	instances: ReadonlyMap<string, WidgetInstance>,
	slot: {
		element?: string;
		scroll?: boolean;
		widgetId?: string | null;
		options?: ElementOptions;
	},
): SlotInfo {
	const type =
		slot.element ??
		(slot.widgetId ? instances.get(slot.widgetId)?.type : undefined);
	const decl = type ? types.get(type)?.element : undefined;
	const info: SlotInfo = {
		scroll: scrolls(types, { ...slot, element: type }),
		canScroll: !!decl && decl.scroll !== "unsupported",
		contentHeightPx: decl?.minHeightPx ?? 0,
		minWidthPx: decl?.minWidthPx ?? 0,
	};
	if (decl?.options)
		info.options = resolveElementOptions(decl.options, slot.options);
	if (slot.element && !types.has(slot.element)) info.unavailable = slot.element;
	return info;
}

/**
 * Zones of the layouts whose bands' minimum heights exceed the zone's space above the dock. With
 * `assumeScrolling`, every element that can scroll counts at its scroll-control height.
 */
export function misfits(
	templates: Iterable<LayoutTemplate>,
	types: Types,
	zones: ZoneSpans,
	{ dockPx, assumeScrolling }: { dockPx: number; assumeScrolling: boolean },
): Misfit[] {
	const dockTop = zones.shared.bottomPx - dockPx;
	const out: Misfit[] = [];
	for (const template of templates) {
		// A layout that moved its own band boundaries keeps them when the reach zones move.
		const spans = applySplits(zones, template.splits);
		for (const zone of ZONES) {
			const span = Math.min(spans[zone].bottomPx, dockTop) - spans[zone].topPx;
			let needed = 0;
			for (const band of template.bands) {
				if (band.zone !== zone) continue;
				if (band.fixedPx !== undefined) {
					needed += band.fixedPx;
					continue;
				}
				let min = 0;
				for (const slot of band.slots) {
					const info = slotInfo(types, NO_INSTANCES, slot);
					min = Math.max(
						min,
						slotMinHeight({
							...info,
							scroll: !!info.scroll || (assumeScrolling && !!info.canScroll),
						}),
					);
				}
				needed += min;
			}
			if (needed > Math.max(0, span))
				out.push({ templateId: template.id, zone });
		}
	}
	return out;
}
