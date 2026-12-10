/**
 * Band layout data model (design 4.2, 8, ADR-015).
 *
 * A layout is a vertical stack of full-width bands in reach zones. A band holds one widget or
 * splits into a few side-by-side slots. Widgets snap to slots and never overlap. Saved layouts
 * (templates) are data; the current layout is a copy of a template whose slots hold widget
 * instance ids.
 */

export const ZONES = ["stretch", "adult", "shared"] as const;
export type Zone = (typeof ZONES)[number];

/** Zones a widget may be opened into (never the stretch zone). */
export const OPENABLE_ZONES = ["adult", "shared"] as const;
export type OpenableZone = (typeof OPENABLE_ZONES)[number];

/**
 * How a band behaves as a tap-to-target destination:
 * - "band": a target that opens into (or replaces the content of) this band;
 * - "apply-working": the whole zone is one target. A stored name from when opening there applied
 *   the working layout; in an ambient layout every openable zone is one target now (ADR-015), whatever its bands say;
 * - "none": never a target (status strip, stretch zone).
 */
export type BandTarget = "band" | "apply-working" | "none";

/**
 * Per-element settings, chosen from the element in edit mode (for example the calendar's view).
 * Keys and values are declared by the element type (`ElementDecl.options`); absent keys take
 * the declared default.
 */
export type ElementOptions = Record<
	string,
	string | number | boolean | readonly string[]
>;

export interface TemplateSlot {
	id: string;
	/** Relative width within the band. */
	weight: number;
	/** A layout element: a widget type that belongs to this layout (clock, calendar, ...). */
	element?: string;
	/** Scroll when the element does not fit (ADR-024). Absent: the element type's default. */
	scroll?: boolean;
	/** The element's own settings (ADR-025). */
	options?: ElementOptions;
	/**
	 * The element's instance id when it is not the one its place gives it, because it was moved
	 * here. What is kept per instance (a slideshow's settings) stays with the element.
	 */
	instanceId?: string;
}

export interface TemplateBand {
	id: string;
	zone: Zone;
	/** Relative height among the flexible bands of the same zone. Ignored when fixedPx is set. */
	weight: number;
	/** Fixed height in canvas px (for example the compact status strip). */
	fixedPx?: number;
	slots: TemplateSlot[];
	/** Collapse when no slot shows anything (design 8.1, 8.2). */
	collapsible?: boolean;
	/**
	 * Take the free space of the zone directly above when that zone has no flexible band
	 * showing. The part above this band's own zone is read-only: the frame keeps every control
	 * in the band's own zone (design 4.2 "growing into free space", 8.2).
	 */
	growsUp?: boolean;
	target: BandTarget;
	/** Status strip and other non-widget bands. */
	role?: "status" | "widget" | "elements";
}

export type TemplateKind = "ambient" | "working" | "custom";

/**
 * Where one layout places its bands across the zone boundaries, in canvas px (ADR-024). Absent:
 * at the reach zone boundaries. It moves only this layout's bands; the reach zones, which decide
 * what is recommended where and what is in reach, are unchanged.
 */
export interface ZoneSplits {
	stretchBottomPx?: number;
	adultBottomPx?: number;
}

export interface LayoutTemplate {
	id: string;
	kind: TemplateKind;
	bands: TemplateBand[];
	splits?: ZoneSplits;
}

export interface CurrentSlot {
	id: string;
	weight: number;
	widgetId: string | null;
	/**
	 * The element type this slot shows. Kept when the type is unknown (for example its plugin was
	 * removed), so the slot survives and the element returns when the type does (ADR-024).
	 */
	element?: string;
	/** Scroll when the element does not fit (ADR-024). */
	scroll?: boolean;
	/** The element's own settings (ADR-025). */
	options?: ElementOptions;
}

export interface CurrentBand extends Omit<TemplateBand, "slots"> {
	slots: CurrentSlot[];
	/**
	 * Holds an app opened over an ambient layout (ADR-015). It takes its reach zone
	 * and hides the layout's own bands there, which stay as they are. Never saved in a template.
	 */
	app?: boolean;
}

export interface CurrentLayout {
	templateId: string;
	kind: TemplateKind;
	bands: CurrentBand[];
	splits?: ZoneSplits;
}

/** Zone spans in canvas px from the top of the canvas. */
export type ZoneSpans = Record<Zone, { topPx: number; bottomPx: number }>;

export interface ResolvedSlot {
	slotId: string;
	widgetId: string | null;
	/** Fractions of the band width. */
	left: number;
	width: number;
	/** The element scrolls when it does not fit (ADR-024). */
	scroll: boolean;
	/** Height at which the element's content fits without scrolling, in canvas px (0: none). */
	contentHeightPx: number;
	/** Smallest width the element may be resized to, in canvas px (0: none). */
	minWidthPx: number;
	/** Draw the element this much smaller (below 1): an app has squeezed it below its minimum. */
	scale?: number;
	/** An element whose widget type is unknown: hidden, shown as unavailable in edit mode. */
	unavailable?: string;
	/** The element's settings with defaults filled in, when its type declares any (ADR-025). */
	options?: ElementOptions;
}

export interface ResolvedBand {
	bandId: string;
	zone: Zone;
	role: TemplateBand["role"];
	topPx: number;
	heightPx: number;
	/**
	 * Canvas px from the top of the band above which the band shows read-only content only,
	 * because it has grown into a zone above its own. 0 when it has not grown.
	 */
	readOnlyPx: number;
	/** True when this band has grown into the zone above. */
	grown: boolean;
	/** True when an expanded widget spans this band and its free neighbours. */
	expanded?: boolean;
	/** An app's band while the ambient layout under it is edited: keep it mounted, show nothing. */
	suspended?: boolean;
	/**
	 * Smallest height the band may be resized to: the largest minimum among its slots, where a
	 * scrolling element counts as its scroll-control height (ADR-024).
	 */
	minHeightPx: number;
	/** The band is smaller than its minimum, for example after the zones changed. */
	tooSmall: boolean;
	slots: ResolvedSlot[];
}

export interface ResolvedLayout {
	/** Where this layout's bands of each zone sit: the reach zones moved by its splits. */
	spans: ZoneSpans;
	/** The logical canvas (design 7.1): its short edge is 1080 px, its long edge follows the display. */
	canvasWidthPx: number;
	canvasHeightPx: number;
	/** Top of the dock in canvas px; bands never extend below it. */
	dockTopPx: number;
	bands: ResolvedBand[];
}

export interface Target {
	targetId: string;
	zone: OpenableZone;
	/** "zone": opens over an ambient layout's whole zone, hiding its elements there. */
	kind: "band" | "zone";
	bandId: string;
	/** Widgets the target would replace. Empty for a free band. */
	replaces: string[];
	/** True when a replaced widget currently holds the view (labelled "in use"). */
	inUse: boolean;
	/** True when opening here shrinks a grown shared-band widget rather than replacing it. */
	shrinks: string | null;
}
