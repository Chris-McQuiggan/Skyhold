/**
 * Limits and results of dragging a boundary in edit mode (ADR-024), kept pure so the live
 * preview stops exactly where the core would refuse the change on release.
 *
 * - Between two bands of one zone, only those two bands change, by weight.
 * - Between two zones, the zone boundary moves and every flexible band of both zones shares the
 *   change by weight, so each of them limits how far it can go.
 * - Weights the core accepts lie between {@link MIN_WEIGHT} and {@link MAX_WEIGHT}.
 */

/** The range `widget.resize` accepts for a weight. */
export const MIN_WEIGHT = 0.25;
export const MAX_WEIGHT = 8;
/** Zone boundaries are stored in steps of this many canvas px. */
export const ZONE_STEP_PX = 10;

export interface DragBand {
	id: string;
	zone: string;
	heightPx: number;
	minPx: number;
	weight: number;
	/** Fixed-height bands do not take part in sharing a zone. */
	fixed: boolean;
}

/** Clamp `raw` into `[lo, hi]`, where `lo <= 0 <= hi` (a drag can always stay put). */
const clamp = (raw: number, lo: number, hi: number) =>
	Math.max(Math.min(0, lo), Math.min(Math.max(0, hi), raw));

/**
 * The delta range for the boundary between two neighbours `a` (above or start) and `b`, each
 * with its size and minimum, when their weights must stay within the accepted range.
 */
export function pairLimits(
	a: { sizePx: number; minPx: number; weight: number },
	b: { sizePx: number; minPx: number; weight: number },
): { lo: number; hi: number } {
	const sum = a.sizePx + b.sizePx;
	const total = a.weight + b.weight;
	// A size whose weight is total * size / sum must stay within [MIN_WEIGHT, MAX_WEIGHT].
	const floor = (MIN_WEIGHT * sum) / total;
	const ceil = (MAX_WEIGHT * sum) / total;
	return {
		lo: Math.max(Math.max(a.minPx, floor) - a.sizePx, b.sizePx - ceil),
		hi: Math.min(b.sizePx - Math.max(b.minPx, floor), ceil - a.sizePx),
	};
}

/** Each flexible band of a zone with how much of a change to the zone's height it takes. */
function shares(bands: readonly DragBand[], zone: string) {
	const flexible = bands.filter((b) => b.zone === zone && !b.fixed);
	const total =
		flexible.reduce((sum, b) => sum + Math.max(0, b.weight), 0) ||
		flexible.length;
	return flexible.map((band) => ({
		band,
		share: (Math.max(0, band.weight) || 1) / total,
	}));
}

/** How far a zone can shrink before one of its flexible bands passes its minimum. */
function zoneShrinkLimit(bands: readonly DragBand[], zone: string): number {
	let limit = Infinity;
	for (const { band, share } of shares(bands, zone))
		if (share > 0)
			limit = Math.min(limit, Math.max(0, band.heightPx - band.minPx) / share);
	return limit === Infinity ? 0 : limit;
}

/** The delta range for the boundary between the last band of `above` and the first of `below`. */
export function zoneLimits(
	bands: readonly DragBand[],
	above: string,
	below: string,
): { lo: number; hi: number } {
	// Kept whole steps inside, so rounding to a step never passes a minimum.
	const step = (px: number) => Math.floor(px / ZONE_STEP_PX) * ZONE_STEP_PX;
	return {
		lo: -step(zoneShrinkLimit(bands, above)),
		hi: step(zoneShrinkLimit(bands, below)),
	};
}

/** Clamp a raw drag between two bands to where the core accepts it. */
export function clampBandDrag(
	bands: readonly DragBand[],
	a: string,
	b: string,
	raw: number,
	zone?: { above: string; below: string },
): number {
	if (zone) {
		const { lo, hi } = zoneLimits(bands, zone.above, zone.below);
		return Math.round(clamp(raw, lo, hi) / ZONE_STEP_PX) * ZONE_STEP_PX;
	}
	const ba = bands.find((x) => x.id === a);
	const bb = bands.find((x) => x.id === b);
	if (!ba || !bb) return 0;
	const { lo, hi } = pairLimits(
		{ sizePx: ba.heightPx, minPx: ba.minPx, weight: ba.weight },
		{ sizePx: bb.heightPx, minPx: bb.minPx, weight: bb.weight },
	);
	return clamp(raw, lo, hi);
}

/**
 * Height change of every band for a zone boundary moved by `delta`: the zone above grows by
 * `delta` and the zone below shrinks by it, each shared by weight among its flexible bands.
 */
export function zoneDragHeights(
	bands: readonly DragBand[],
	above: string,
	below: string,
	delta: number,
): Map<string, number> {
	const out = new Map<string, number>();
	for (const { band, share } of shares(bands, above))
		out.set(band.id, delta * share);
	for (const { band, share } of shares(bands, below))
		out.set(band.id, -delta * share);
	return out;
}

/**
 * The two weights for a resize between `a` and `b`, in the order to send them: the growing
 * band first, so the shrinking band never passes below its final height on the way.
 */
export function pairWeights(
	a: { id: string; sizePx: number; weight: number },
	b: { id: string; sizePx: number; weight: number },
	delta: number,
): Array<{ id: string; weight: number }> {
	const total = a.weight + b.weight;
	const sum = a.sizePx + b.sizePx;
	// Fine enough that rounding moves a band by well under the core's 2 px allowance.
	const round = (w: number) =>
		Math.min(MAX_WEIGHT, Math.max(MIN_WEIGHT, Math.round(w * 10000) / 10000));
	const wa = { id: a.id, weight: round((total * (a.sizePx + delta)) / sum) };
	const wb = { id: b.id, weight: round((total * (b.sizePx - delta)) / sum) };
	return delta >= 0 ? [wa, wb] : [wb, wa];
}
