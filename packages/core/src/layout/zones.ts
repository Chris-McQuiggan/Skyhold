/**
 * Reach zones computed from the recorded mounting height (design 8, ADR-015).
 *
 * Zone boundaries are physical heights above the floor: above `stretchFromCm` is the stretch
 * zone, between `sharedBelowCm` and `stretchFromCm` the adult zone, below `sharedBelowCm` the
 * shared zone. They are mapped onto the logical canvas from the height of the panel's top edge.
 */

import type { Zone, ZoneSplits, ZoneSpans } from "./types";

export interface Mounting {
	/** Height of the top edge of the active area above the floor, from the setup wizard. */
	topEdgeCm: number;
	/**
	 * Physical height of the active area, from the setup wizard. Until recorded, that of a 55-inch
	 * panel of the canvas's shape (about 121 cm in portrait, 68 cm in landscape).
	 */
	activeHeightCm: number;
	/** Width of the logical canvas in CSS px (design 7.1). */
	canvasWidthPx: number;
	/** Height of the logical canvas in CSS px. */
	canvasHeightPx: number;
	/**
	 * Reach thresholds. An average adult's eyes are about 162 cm above the floor, so up to 180 cm
	 * is within easy reach; above it is a stretch for shorter adults.
	 */
	stretchFromCm: number;
	sharedBelowCm: number;
}

export const DEFAULT_MOUNTING: Mounting = {
	topEdgeCm: 200,
	activeHeightCm: 121,
	canvasWidthPx: 1080,
	canvasHeightPx: 1920,
	stretchFromCm: 180,
	sharedBelowCm: 115,
};

/** The canvas's short edge in CSS px, whichever way up the display is (design 7.1). */
export const CANVAS_SHORT_EDGE_PX = 1080;
/** The long edge is at most this many times the short one, for very wide windows. */
const MAX_ASPECT = 2.5;

export interface CanvasSize {
	widthPx: number;
	heightPx: number;
}

/**
 * The logical canvas for a display or window of this shape: the short edge is
 * `CANVAS_SHORT_EDGE_PX`, the long edge follows the aspect ratio, in portrait or landscape.
 */
export function canvasFor(viewport: CanvasSize): CanvasSize {
	const { widthPx: w, heightPx: h } = viewport;
	if (!(w > 0) || !(h > 0))
		return {
			widthPx: DEFAULT_MOUNTING.canvasWidthPx,
			heightPx: DEFAULT_MOUNTING.canvasHeightPx,
		};
	const ratio = Math.min(MAX_ASPECT, Math.max(w, h) / Math.min(w, h));
	const long = Math.round((CANVAS_SHORT_EDGE_PX * ratio) / 2) * 2;
	return w >= h
		? { widthPx: long, heightPx: CANVAS_SHORT_EDGE_PX }
		: { widthPx: CANVAS_SHORT_EDGE_PX, heightPx: long };
}

/**
 * The active height of a panel as large as the reference one (55 inches) with this canvas's
 * shape: the default until setup records the real height.
 */
export function defaultActiveHeightCm(canvas: CanvasSize): number {
	const share = (c: CanvasSize) =>
		c.heightPx / Math.hypot(c.widthPx, c.heightPx);
	const reference = {
		widthPx: DEFAULT_MOUNTING.canvasWidthPx,
		heightPx: DEFAULT_MOUNTING.canvasHeightPx,
	};
	return Math.round(
		(DEFAULT_MOUNTING.activeHeightCm * share(canvas)) / share(reference),
	);
}

/**
 * The mounting assumed for a canvas of another shape than the reference panel's, until setup
 * records the real one: a 55-inch panel of that shape, hung so that the stretch zone takes the
 * same share of it as on the reference panel, and never higher than that panel.
 */
function reshapedDefaults(canvas: CanvasSize): RecordedMounting {
	const activeHeightCm = defaultActiveHeightCm(canvas);
	const stretchShare =
		(DEFAULT_MOUNTING.topEdgeCm - DEFAULT_MOUNTING.stretchFromCm) /
		DEFAULT_MOUNTING.activeHeightCm;
	const topEdgeCm = Math.min(
		DEFAULT_MOUNTING.topEdgeCm,
		Math.round(DEFAULT_MOUNTING.stretchFromCm + activeHeightCm * stretchShare),
	);
	return { activeHeightCm, topEdgeCm };
}

/**
 * The mounting on a canvas: `base` at the canvas's size, with the defaults for its shape where
 * that is not `base`'s, then what setup recorded.
 */
export function mountingFor(
	base: Mounting,
	canvas: CanvasSize,
	recorded?: RecordedMounting | null,
): Mounting {
	const reshaped =
		canvas.widthPx !== base.canvasWidthPx ||
		canvas.heightPx !== base.canvasHeightPx;
	return {
		...base,
		canvasWidthPx: canvas.widthPx,
		canvasHeightPx: canvas.heightPx,
		...(reshaped ? reshapedDefaults(canvas) : {}),
		...recorded,
	};
}

const round10 = (px: number) => Math.round(px / 10) * 10;

export function computeZones(m: Mounting): ZoneSpans {
	if (!(m.activeHeightCm > 0) || !(m.canvasHeightPx > 0))
		throw new Error("Invalid mounting dimensions");
	if (m.sharedBelowCm > m.stretchFromCm)
		throw new Error("Shared threshold must be below the stretch threshold");
	const pxPerCm = m.canvasHeightPx / m.activeHeightCm;
	const toPx = (heightCm: number) =>
		Math.min(
			m.canvasHeightPx,
			Math.max(0, round10((m.topEdgeCm - heightCm) * pxPerCm)),
		);
	const stretchBottom = toPx(m.stretchFromCm);
	const adultBottom = Math.max(stretchBottom, toPx(m.sharedBelowCm));
	return {
		stretch: { topPx: 0, bottomPx: stretchBottom },
		adult: { topPx: stretchBottom, bottomPx: adultBottom },
		shared: { topPx: adultBottom, bottomPx: m.canvasHeightPx },
	};
}

/** The zone containing a canvas y coordinate. */
export function zoneAt(zones: ZoneSpans, yPx: number): Zone {
	if (yPx < zones.stretch.bottomPx) return "stretch";
	if (yPx < zones.adult.bottomPx) return "adult";
	return "shared";
}

/**
 * Reach zone override (ADR-024): by default the zones are computed from the mounting height;
 * the user may instead set the two boundaries in canvas px.
 */
export type ReachZones =
	| { mode: "mounting" }
	| {
			mode: "custom";
			stretchBottomPx: number;
			adultBottomPx: number;
			/** The canvas height they were set on; on another, they scale with it. */
			canvasHeightPx?: number;
	  };

/**
 * The shared zone must hold the dock and this much above it: the only hard limit. An app there
 * then has room for a field above the three-row keyboard, with its controls in a rail beside it.
 */
export const SHARED_MIN_ABOVE_DOCK_PX = 320;
/**
 * The shipped glance elements (clock, weather) and the working layout's status strip fit.
 * Recommended for zones set by hand; zones computed from the mounting are never smaller.
 */
export const RECOMMENDED_STRETCH_MIN_PX = 200;
/**
 * A widget with its on-screen keyboard and control bar fits. Recommended for zones set by hand;
 * zones computed from the mounting are never smaller.
 */
export const RECOMMENDED_ADULT_MIN_PX = 600;

/** Zone spans from custom boundaries. Boundaries are clamped into the canvas, in order. */
export function customZones(
	canvasHeightPx: number,
	stretchBottomPx: number,
	adultBottomPx: number,
): ZoneSpans {
	const stretchBottom = Math.min(canvasHeightPx, Math.max(0, stretchBottomPx));
	const adultBottom = Math.min(
		canvasHeightPx,
		Math.max(stretchBottom, adultBottomPx),
	);
	return {
		stretch: { topPx: 0, bottomPx: stretchBottom },
		adult: { topPx: stretchBottom, bottomPx: adultBottom },
		shared: { topPx: adultBottom, bottomPx: canvasHeightPx },
	};
}

/** Limits on a recorded mounting (cm): generous, to catch slips rather than to judge. */
export const MOUNTING_LIMITS = {
	topEdgeCm: { min: 60, max: 300 },
	activeHeightCm: { min: 20, max: 200 },
} as const;

/** What the setup wizard records about the panel (design 8). */
export type RecordedMounting = Pick<Mounting, "topEdgeCm" | "activeHeightCm">;

/**
 * The zones in effect: custom boundaries when set, else computed from the mounting height. A
 * computed zone is never smaller than its minimum: the shared zone `sharedMinPx` (the dock and
 * every stop control), the adult zone `RECOMMENDED_ADULT_MIN_PX`, the stretch zone
 * `RECOMMENDED_STRETCH_MIN_PX`. A zone grows to its minimum only into what its neighbours have
 * beyond theirs; where the canvas cannot hold all three, the adult zone gives way first, then the
 * stretch zone, and the shared zone never.
 */
export function effectiveZones(
	m: Mounting,
	reach: ReachZones,
	sharedMinPx = 0,
): ZoneSpans {
	if (reach.mode === "custom") {
		const k =
			reach.canvasHeightPx && reach.canvasHeightPx > 0
				? m.canvasHeightPx / reach.canvasHeightPx
				: 1;
		return customZones(
			m.canvasHeightPx,
			Math.round(reach.stretchBottomPx * k),
			Math.round(reach.adultBottomPx * k),
		);
	}
	const zones = computeZones(m);
	const limit = Math.max(0, m.canvasHeightPx - sharedMinPx);
	let stretch = Math.max(zones.stretch.bottomPx, RECOMMENDED_STRETCH_MIN_PX);
	const adult = Math.min(
		limit,
		Math.max(zones.adult.bottomPx, stretch + RECOMMENDED_ADULT_MIN_PX),
	);
	stretch = Math.min(
		stretch,
		Math.max(RECOMMENDED_STRETCH_MIN_PX, adult - RECOMMENDED_ADULT_MIN_PX),
	);
	return customZones(m.canvasHeightPx, stretch, adult);
}

/** Approximate height above the floor of a canvas y coordinate, in cm (for labels). */
export function heightAboveFloorCm(m: Mounting, yPx: number): number {
	return Math.round(m.topEdgeCm - (yPx * m.activeHeightCm) / m.canvasHeightPx);
}

/** Where a layout's bands go: the reach zones, with the layout's own splits applied (ADR-024). */
export function applySplits(
	zones: ZoneSpans,
	splits: ZoneSplits | undefined,
): ZoneSpans {
	if (!splits) return zones;
	return customZones(
		zones.shared.bottomPx,
		splits.stretchBottomPx ?? zones.stretch.bottomPx,
		splits.adultBottomPx ?? zones.adult.bottomPx,
	);
}
