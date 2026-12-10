/**
 * Where an element can go in edit mode, kept pure. Everything is worked out from the layout at
 * rest, never from the preview, so what moves out of the way cannot change what is meant.
 *
 * The middle of a row means between its elements. A row's top and bottom edges mean a new row
 * there. Where two zones meet, the side of the line the pointer is on decides the zone.
 */
import {
	MAX_SLOTS_PER_BAND,
	ZONES,
	type ResolvedBand,
	type Zone,
	type ZoneSpans,
} from "@skyhold/core";

export interface From {
	bandId: string;
	slotId: string;
}

export type Drop =
	| { kind: "row"; bandId: string; zone: Zone; index: number }
	/** A new row above `bands[at]`, or after the last. */
	| { kind: "new"; zone: Zone; at: number; beforeBandId?: string };

export interface Rows {
	bands: readonly ResolvedBand[];
	spans: ZoneSpans;
	dockTopPx: number;
	/** The element being moved, which makes no difference to where others go. */
	from: From | null;
	/** Rows nothing can be put in: a widget someone opened is there, or the status strip. */
	closed: (band: ResolvedBand) => boolean;
}

/** How much of a row's top and bottom means a new row there. */
const EDGE_PX = 56;
const EDGE_SHARE = 0.22;

const others = (band: ResolvedBand, from: From | null) =>
	band.slots.filter(
		(s) => !(from?.bandId === band.bandId && from.slotId === s.slotId),
	);

/** The line above `bands[at]`, or below the last band, in canvas px. */
const lineAt = (bands: readonly ResolvedBand[], at: number) => {
	const above = bands[at - 1];
	return bands[at]?.topPx ?? (above ? above.topPx + above.heightPx : 0);
};

export const hasRoom = (band: ResolvedBand, r: Rows) =>
	!r.closed(band) && others(band, r.from).length < MAX_SLOTS_PER_BAND;

/** The zones a new row above `bands[at]` could be in. */
function zonesAt(at: number, r: Rows): Zone[] {
	const above = r.bands[at - 1];
	const below = r.bands[at];
	// The status strip stays at the top.
	if (below?.role === "status") return [];
	const first = above ? ZONES.indexOf(above.zone) : 0;
	const last = below ? ZONES.indexOf(below.zone) : ZONES.length - 1;
	return ZONES.slice(first, last + 1);
}

const newRow = (zone: Zone, at: number, r: Rows): Drop => {
	const below = r.bands[at];
	return {
		kind: "new",
		zone,
		at,
		...(below?.zone === zone ? { beforeBandId: below.bandId } : {}),
	};
};

/** What a point means: `x` from 0 to 1 across the rows, `y` in canvas px. */
export function dropAt(x: number, y: number, r: Rows): Drop | null {
	if (y < 0 || y >= r.dockTopPx) return null;
	const index = r.bands.findIndex((b) => y < b.topPx + b.heightPx);
	const i = index < 0 ? r.bands.length - 1 : index;
	const band = r.bands[i];
	let at = 0;
	if (band) {
		const into = y - band.topPx;
		const edge = Math.min(EDGE_PX, band.heightPx * EDGE_SHARE);
		const room = hasRoom(band, r);
		if (room && into >= edge && into <= band.heightPx - edge) {
			const centres = others(band, r.from).map((s) => s.left + s.width / 2);
			return {
				kind: "row",
				bandId: band.bandId,
				zone: band.zone,
				index: centres.filter((c) => c < x).length,
			};
		}
		at = into < band.heightPx / 2 ? i : i + 1;
	}
	const zones = zonesAt(at, r);
	if (!zones.length) return null;
	const edgePx = band ? (r.bands[at]?.topPx ?? r.dockTopPx) : null;
	// On a line between rows of two zones, the row it is over; with an empty zone there too, the
	// zone that part of the screen is in.
	const zone =
		zones.find((z) => y >= r.spans[z].topPx && y < r.spans[z].bottomPx) ??
		(edgePx !== null && y < edgePx ? zones[0]! : zones.at(-1)!);
	return newRow(
		zones.length === 2 && edgePx !== null && band && at > 0 && r.bands[at]
			? y < edgePx
				? zones[0]!
				: zones[1]!
			: zone,
		at,
		r,
	);
}

/** Every place there is, for choosing one by tapping. */
export function allDrops(r: Rows): Drop[] {
	const out: Drop[] = [];
	r.bands.forEach((band, i) => {
		for (const zone of zonesAt(i, r)) out.push(newRow(zone, i, r));
		if (!hasRoom(band, r)) return;
		for (let index = 0; index <= others(band, r.from).length; index++)
			out.push({ kind: "row", bandId: band.bandId, zone: band.zone, index });
	});
	for (const zone of zonesAt(r.bands.length, r))
		out.push(newRow(zone, r.bands.length, r));
	return out.filter((d) => !isNoop(d, r));
}

/** A place marked for a tap: what it means, and its centre in canvas px (`x` inline). */
export interface TapPlace {
	drop: Drop;
	x: number;
	y: number;
}

/** How far apart the places for new rows of two or three zones are, on one line. */
const PLACE_STEP_PX = 72;

/**
 * Where each place to tap goes (allDrops), on a canvas `widthPx` wide whose rows sit `railPx` in
 * from each side. A place in a row is on the line where the element would land, towards the foot
 * of the row and clear of the names. A new row's is in the gutter at the end, on the line between
 * rows; where zones meet, each zone's is on its own side of the line.
 */
export function tapPlaces(
	r: Rows,
	widthPx: number,
	railPx: number,
): TapPlace[] {
	const drops = allDrops(r);
	return drops.map((drop) => {
		if (drop.kind === "row") {
			const band = r.bands.find((b) => b.bandId === drop.bandId)!;
			const rest = others(band, r.from);
			const next = rest[drop.index];
			const last = rest.at(-1);
			const at = next ? next.left : last ? last.left + last.width : 0.5;
			// The first and last stay inside the row.
			const x = Math.min(
				Math.max(railPx + at * (widthPx - 2 * railPx), railPx + 40),
				widthPx - railPx - 40,
			);
			const y = band.topPx + band.heightPx - Math.min(56, band.heightPx / 2);
			return { drop, x, y };
		}
		const zones = [
			...new Set(
				drops
					.filter((o) => o.kind === "new" && o.at === drop.at)
					.map((o) => o.zone),
			),
		];
		const i = zones.indexOf(drop.zone);
		const centred =
			lineAt(r.bands, drop.at) + (i - (zones.length - 1) / 2) * PLACE_STEP_PX;
		// Clear of the top of the screen and of the dock, keeping their order.
		const y = Math.min(
			Math.max(centred, (i + 0.5) * PLACE_STEP_PX),
			r.dockTopPx - (zones.length - i - 0.5) * PLACE_STEP_PX,
		);
		return { drop, x: widthPx - railPx / 2, y };
	});
}

/** The element would end up where it already is. */
export function isNoop(drop: Drop, r: Rows): boolean {
	if (!r.from) return false;
	const at = r.bands.findIndex((b) => b.bandId === r.from!.bandId);
	const band = r.bands[at];
	if (!band) return false;
	if (drop.kind === "row")
		return (
			drop.bandId === band.bandId &&
			drop.index === band.slots.findIndex((s) => s.slotId === r.from!.slotId)
		);
	return (
		band.slots.length === 1 &&
		band.role !== "widget" &&
		drop.zone === band.zone &&
		(drop.at === at || drop.at === at + 1)
	);
}

export interface Cell {
	left: number;
	width: number;
}

/**
 * A row as it would be: where each element goes, and the gap (at `index`, when the element would
 * go here). The moved element is left out; it is under the finger.
 */
export function previewRow(
	band: ResolvedBand,
	from: From | null,
	index: number | null,
): { slots: Map<string, Cell>; gap: Cell | null } {
	const rest = others(band, from);
	const own = band.slots.length !== rest.length;
	const moved = band.slots.find((s) => !rest.includes(s));
	const mean = rest.length
		? rest.reduce((sum, s) => sum + s.width, 0) / rest.length
		: 1;
	// Within its own row an element keeps its width; elsewhere it takes an even share.
	const gapWidth = index === null ? 0 : own && moved ? moved.width : mean;
	const total = rest.reduce((sum, s) => sum + s.width, 0) + gapWidth || 1;
	const slots = new Map<string, Cell>();
	let gap: Cell | null = null;
	let left = 0;
	const place = (width: number): Cell => {
		const cell = { left, width: width / total };
		left += cell.width;
		return cell;
	};
	rest.forEach((s, i) => {
		if (i === index) gap = place(gapWidth);
		slots.set(s.slotId, place(s.width));
	});
	if (index !== null && index >= rest.length) gap = place(gapWidth);
	return { slots, gap };
}

/** Height of the gap shown where a new row would go. */
export const NEW_ROW_PX = 112;

/** The rows with a gap opened for a new one; where two zones meet, inside the drop's own zone. */
export function previewNewRow(
	bands: readonly ResolvedBand[],
	drop: Drop & { kind: "new" },
	dockTopPx: number,
): { bands: ResolvedBand[]; gap: { topPx: number; heightPx: number } } {
	const above = bands[drop.at - 1];
	const below = bands[drop.at];
	if (!above && !below)
		return { bands: [], gap: { topPx: 0, heightPx: dockTopPx } };
	const fromAbove = !above
		? 0
		: !below || (above.zone === drop.zone && below.zone !== drop.zone)
			? NEW_ROW_PX
			: below.zone === drop.zone && above.zone !== drop.zone
				? 0
				: NEW_ROW_PX / 2;
	const fromBelow = NEW_ROW_PX - fromAbove;
	return {
		bands: bands.map((b) =>
			b === above
				? { ...b, heightPx: b.heightPx - fromAbove }
				: b === below
					? {
							...b,
							topPx: b.topPx + fromBelow,
							heightPx: b.heightPx - fromBelow,
						}
					: b,
		),
		gap: { topPx: lineAt(bands, drop.at) - fromAbove, heightPx: NEW_ROW_PX },
	};
}

/** Each zone's part of the screen as its rows are shown. */
export function zoneAreas(
	bands: readonly ResolvedBand[],
	spans: ZoneSpans,
	dockTopPx: number,
): Array<{ zone: Zone; topPx: number; heightPx: number }> {
	let top = 0;
	return ZONES.map((zone, i) => {
		const next = ZONES[i + 1];
		let bottom = dockTopPx;
		if (next) {
			const first = bands.find((b) => b.zone === next);
			const line =
				first && !first.grown && bands.some((b) => b.zone === zone)
					? first.topPx
					: spans[zone].bottomPx;
			bottom = Math.min(Math.max(line, top), dockTopPx);
		}
		const area = { zone, topPx: top, heightPx: bottom - top };
		top = bottom;
		return area;
	});
}
