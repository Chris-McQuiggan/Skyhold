/**
 * Pure geometry for the band layout (ADR-015): which bands show, how tall they are, and where
 * a band has grown into the zone above.
 *
 * Rules:
 * - A collapsible band with nothing to show collapses. Hidden slots give their width to the
 *   others in the band.
 * - Within a zone, fixed-height bands keep their height and flexible bands share the rest by
 *   weight. The dock occupies the bottom of the canvas, inside the shared zone.
 * - When a zone has free space and no flexible band showing, the space goes to the next band
 *   below if it has `growsUp` and sits in the zone directly below (the grown part is read-only);
 *   otherwise to the last band showing in the zone; otherwise to the band above, extending down.
 * - An app open over an ambient layout takes its reach zone, wherever the layout's own bands meet
 *   (ADR-015, `resolveOverApps`).
 * - Otherwise element minimum sizes do not change the geometry. Each band reports its minimum height and
 *   whether it is below it, so edit mode can stop a resize there and flag a band that no longer
 *   fits (ADR-024).
 */

import {
	ZONES,
	type CurrentBand,
	type CurrentSlot,
	type CurrentLayout,
	type ElementOptions,
	type ResolvedBand,
	type ResolvedLayout,
	type Zone,
	type ZoneSpans,
} from "./types";

/** Height of a scrolling element's up and down controls: its smallest height (ADR-024). */
export const SCROLL_MIN_PX = 160;

/** Height of the status strip above an expanded app: one line of large text. */
export const STATUS_STRIP_PX = 64;
/** The status strip's band above an app expanded over an ambient layout. */
export const APP_STATUS_BAND = "app-status";

/** What the resolver needs to know about the element in a slot (ADR-024). */
export interface SlotInfo {
	scroll: boolean;
	/** The element can scroll, whether or not it is set to. */
	canScroll?: boolean;
	contentHeightPx: number;
	minWidthPx: number;
	unavailable?: string;
	options?: ElementOptions;
}

const NO_SLOT_INFO: SlotInfo = {
	scroll: false,
	contentHeightPx: 0,
	minWidthPx: 0,
};

/** A slot's smallest height: its content height, or its scroll controls when it scrolls. */
export function slotMinHeight(info: SlotInfo): number {
	return info.scroll
		? Math.min(SCROLL_MIN_PX, info.contentHeightPx)
		: info.contentHeightPx;
}

export interface ResolveOptions {
	/** Where this layout's bands go: the reach zones with its splits applied. */
	zones: ZoneSpans;
	/** The reach zones themselves, which apps take (default: `zones`). */
	reachZones?: ZoneSpans;
	dockPx: number;
	/** Width of the logical canvas (default 1080). */
	canvasWidthPx?: number;
	/** Whether a widget in a slot has something to show (for example, its capability has a provider). */
	isVisible: (widgetId: string) => boolean;
	/** In edit mode every band and slot shows, so empty ones can be arranged. */
	showEmpty?: boolean;
	/** Widgets the user has expanded: each spans the neighbouring bands that hold no app widget. */
	expandedWidgetIds?: ReadonlySet<string>;
	/** The status strip shown above an app expanded to the top of an ambient layout. */
	statusStripId?: string;
	/** Whether a widget is an app (opened by someone) rather than a layout element. */
	isApp?: (widgetId: string) => boolean;
	/** Element minimum sizes and scrolling, per slot. */
	slotInfo?: (slot: CurrentSlot) => SlotInfo;
}

interface Working {
	band: CurrentBand;
	visibleSlots: CurrentBand["slots"];
	heightPx: number;
	readOnlyPx: number;
	grown: boolean;
	/** Space added below the band's own share (extending down into the next zone). */
}

export function resolveLayout(
	layout: CurrentLayout,
	options: ResolveOptions,
): ResolvedLayout {
	const apps = layout.bands.filter((b) => b.app);
	if (apps.length === 0) return resolveBands(layout, options);
	return resolveOverApps(layout, apps, options);
}

/**
 * An ambient layout with apps open over it (ADR-015). Each app takes its own reach
 * zone and hides the layout's bands there. The others compress into what is left: above the app
 * and below it, or everything above a shared app. An app fills the space on a side where nothing
 * shows; what it adds in a zone above its own is read-only. In edit mode the layout shows alone
 * and the apps are suspended.
 */
function resolveOverApps(
	layout: CurrentLayout,
	apps: CurrentBand[],
	options: ResolveOptions,
): ResolvedLayout {
	const reach = options.reachZones ?? options.zones;
	const base = resolveBands(
		{ ...layout, bands: layout.bands.filter((b) => !b.app) },
		{ ...options, expandedWidgetIds: undefined },
	);
	const lineTop = Math.min(reach.shared.topPx, base.dockTopPx);
	const adultTop = Math.min(reach.adult.topPx, lineTop);
	const appBand = (zone: Zone): ResolvedBand | undefined => {
		const band = apps.find((b) => b.zone === zone);
		const slot = band?.slots[0];
		if (!band || !slot) return undefined;
		return {
			bandId: band.id,
			zone,
			role: band.role,
			topPx: zone === "shared" ? lineTop : adultTop,
			heightPx:
				zone === "shared" ? base.dockTopPx - lineTop : lineTop - adultTop,
			readOnlyPx: 0,
			grown: false,
			minHeightPx: 0,
			tooSmall: false,
			slots: [
				{
					slotId: slot.id,
					widgetId: slot.widgetId,
					left: 0,
					width: 1,
					scroll: false,
					contentHeightPx: 0,
					minWidthPx: 0,
				},
			],
		};
	};
	const adult = appBand("adult");
	const shared = appBand("shared");
	// Suspended apps keep their place in the order, so the renderer never moves them in the
	// document, which would reload a widget's frame.
	if (options.showEmpty) {
		const suspend = (b?: ResolvedBand) =>
			b ? [{ ...b, suspended: true }] : [];
		return {
			...base,
			bands: [
				...base.bands.filter((b) => b.zone === "stretch"),
				...suspend(adult),
				...base.bands.filter((b) => b.zone !== "stretch"),
				...suspend(shared),
			],
		};
	}

	const slotInfo = new Map<string, SlotInfo>();
	for (const band of layout.bands)
		for (const slot of band.slots)
			slotInfo.set(
				`${band.id}/${slot.id}`,
				options.slotInfo?.(slot) ?? NO_SLOT_INFO,
			);
	const info = (band: ResolvedBand, slotId: string) =>
		slotInfo.get(`${band.bandId}/${slotId}`) ?? NO_SLOT_INFO;
	// Rows above the line: only the stretch ones stay over an adult app. A band in a reach zone
	// of no height has nowhere to go and hides.
	const above = base.bands.filter((b) =>
		adult ? b.zone === "stretch" && adultTop > 0 : b.zone !== "shared",
	);
	const below = base.bands.filter((b) => b.zone === "shared");
	if (adult && above.length === 0 && adultTop > 0) {
		adult.topPx = 0;
		adult.heightPx += adultTop;
		adult.readOnlyPx = adultTop;
		adult.grown = true;
	}
	if (adult && !shared && below.length === 0) {
		adult.heightPx = base.dockTopPx - adult.topPx;
		adult.grown = true;
	}
	if (shared && !adult && above.length === 0) {
		shared.topPx = 0;
		shared.heightPx = base.dockTopPx;
		shared.readOnlyPx = lineTop;
		shared.grown = true;
	}
	return {
		...base,
		bands: withStatusStrip(
			expand(
				[
					...compress(above, 0, adult ? adultTop : lineTop, info),
					...(adult ? [adult] : []),
					...(shared
						? [shared]
						: compress(below, lineTop, base.dockTopPx - lineTop, info)),
				],
				reach,
				options.expandedWidgetIds,
				options.isApp ?? (() => false),
			),
			reach,
			options.statusStripId,
		),
	};
}

/** Keeps the time in view: an app expanded to the top starts below a compact status strip. */
function withStatusStrip(
	bands: ResolvedBand[],
	zones: ZoneSpans,
	widgetId: string | undefined,
): ResolvedBand[] {
	const [first, ...rest] = bands;
	if (!widgetId || !first?.expanded || first.topPx > 0) return bands;
	const strip: ResolvedBand = {
		bandId: APP_STATUS_BAND,
		zone: "stretch",
		role: "status",
		topPx: 0,
		heightPx: STATUS_STRIP_PX,
		readOnlyPx: 0,
		grown: false,
		minHeightPx: 0,
		tooSmall: false,
		slots: [
			{
				slotId: "status",
				widgetId,
				left: 0,
				width: 1,
				scroll: false,
				contentHeightPx: 0,
				minWidthPx: 0,
			},
		],
	};
	const app: ResolvedBand = {
		...first,
		topPx: STATUS_STRIP_PX,
		heightPx: first.heightPx - STATUS_STRIP_PX,
		readOnlyPx: Math.max(0, zones[first.zone].topPx - STATUS_STRIP_PX),
	};
	return [strip, app, ...rest];
}

/**
 * Fit bands into a space, each keeping its share of it, but no band below its minimum while the
 * others have room. An element that can scroll scrolls when it does not fit, whatever its
 * setting. When even the minimums do not fit, they shrink together and the elements are drawn
 * smaller (`scale`).
 */
function compress(
	bands: ResolvedBand[],
	topPx: number,
	spacePx: number,
	info: (band: ResolvedBand, slotId: string) => SlotInfo,
): ResolvedBand[] {
	const items = bands.map((band) => {
		const slotMins = band.slots.map((s) => {
			const i = info(band, s.slotId);
			return slotMinHeight({ ...i, scroll: i.scroll || !!i.canScroll });
		});
		return { band, slotMins, minPx: Math.max(0, ...slotMins) };
	});
	const heights = items.map(() => 0);
	const totalMin = items.reduce((sum, i) => sum + i.minPx, 0);
	if (totalMin >= spacePx) {
		items.forEach((item, i) => {
			heights[i] = totalMin ? (spacePx * item.minPx) / totalMin : 0;
		});
	} else {
		// Bands whose share is below their minimum take it; the rest share what is left.
		let open = items.map((_, i) => i);
		let free = spacePx;
		while (open.length > 0) {
			const total = open.reduce((s, i) => s + items[i]!.band.heightPx, 0);
			const share = (i: number) =>
				total ? (free * items[i]!.band.heightPx) / total : free / open.length;
			const short = open.filter((i) => share(i) < items[i]!.minPx);
			if (short.length === 0) {
				for (const i of open) heights[i] = share(i);
				break;
			}
			for (const i of short) {
				heights[i] = items[i]!.minPx;
				free -= items[i]!.minPx;
			}
			open = open.filter((i) => !short.includes(i));
		}
	}
	// Edges are rounded rather than heights, so the bands fill the space exactly.
	let edge = topPx;
	return items.map(({ band, slotMins, minPx }, i) => {
		const top = Math.round(edge);
		edge += heights[i]!;
		const heightPx = Math.round(edge) - top;
		return {
			...band,
			topPx: top,
			heightPx,
			readOnlyPx: 0,
			grown: false,
			minHeightPx: minPx,
			tooSmall: heightPx < minPx,
			slots: band.slots.map((slot, n) => {
				const { canScroll } = info(band, slot.slotId);
				const out = {
					...slot,
					scroll:
						slot.scroll || (!!canScroll && heightPx < slot.contentHeightPx),
				};
				if (heightPx < slotMins[n]!) out.scale = heightPx / slotMins[n]!;
				return out;
			}),
		};
	});
}

function resolveBands(
	layout: CurrentLayout,
	options: ResolveOptions,
): ResolvedLayout {
	const { zones, isVisible, showEmpty = false } = options;
	const canvasHeightPx = zones.shared.bottomPx;
	const dockTopPx = Math.max(
		zones.shared.topPx,
		canvasHeightPx - options.dockPx,
	);
	const span = (zone: Zone) => {
		const z = zones[zone];
		return Math.max(0, Math.min(z.bottomPx, dockTopPx) - z.topPx);
	};

	const visible: Working[] = [];
	for (const band of layout.bands) {
		const visibleSlots = band.slots.filter(
			(s) => showEmpty || (s.widgetId !== null && isVisible(s.widgetId)),
		);
		if (band.collapsible && visibleSlots.length === 0 && !showEmpty) continue;
		visible.push({
			band,
			visibleSlots,
			heightPx: 0,
			readOnlyPx: 0,
			grown: false,
		});
	}

	// Space no band could take, keyed by the zone it belongs to (rendered as an empty gap).
	const gapAfter = new Map<Working | null, number>();
	for (const [zoneIndex, zone] of ZONES.entries()) {
		const inZone = visible.filter((w) => w.band.zone === zone);
		let free = span(zone);
		for (const w of inZone) {
			if (w.band.fixedPx !== undefined) {
				w.heightPx = Math.min(w.band.fixedPx, free);
				free -= w.heightPx;
			}
		}
		const flexible = inZone.filter((w) => w.band.fixedPx === undefined);
		if (flexible.length > 0) {
			const total =
				flexible.reduce((sum, w) => sum + Math.max(0, w.band.weight), 0) ||
				flexible.length;
			let assigned = 0;
			flexible.forEach((w, i) => {
				const share =
					i === flexible.length - 1
						? free - assigned
						: Math.round((free * (Math.max(0, w.band.weight) || 1)) / total);
				w.heightPx += share;
				assigned += share;
			});
			continue;
		}
		if (free <= 0) continue;
		const lastInZone = inZone.at(-1);
		const lastIndex = lastInZone
			? visible.indexOf(lastInZone)
			: lastIndexBefore(visible, zoneIndex);
		const next = visible[lastIndex + 1];
		if (next && next.band.growsUp && next.band.zone === ZONES[zoneIndex + 1]) {
			next.heightPx += free;
			next.readOnlyPx += free;
			next.grown = true;
		} else if (lastInZone) {
			lastInZone.heightPx += free;
		} else if (lastIndex >= 0) {
			visible[lastIndex]!.heightPx += free;
		} else {
			const key = null;
			gapAfter.set(key, (gapAfter.get(key) ?? 0) + free);
		}
	}

	const slotInfo = options.slotInfo ?? (() => NO_SLOT_INFO);
	let cursor = gapAfter.get(null) ?? 0;
	const bands: ResolvedBand[] = visible.map((w) => {
		const totalWeight =
			w.visibleSlots.reduce((sum, s) => sum + Math.max(0, s.weight), 0) ||
			w.visibleSlots.length;
		let left = 0;
		let minHeightPx = 0;
		const slots = w.visibleSlots.map((s) => {
			const width = (Math.max(0, s.weight) || 1) / totalWeight;
			const info = slotInfo(s);
			minHeightPx = Math.max(minHeightPx, slotMinHeight(info));
			const slot: ResolvedBand["slots"][number] = {
				slotId: s.id,
				widgetId: s.widgetId,
				left,
				width,
				scroll: info.scroll,
				contentHeightPx: info.contentHeightPx,
				minWidthPx: info.minWidthPx,
			};
			if (info.unavailable) slot.unavailable = info.unavailable;
			if (info.options) slot.options = info.options;
			left += width;
			return slot;
		});
		if (w.band.fixedPx !== undefined) minHeightPx = 0;
		const resolved: ResolvedBand = {
			bandId: w.band.id,
			zone: w.band.zone,
			role: w.band.role,
			topPx: cursor,
			heightPx: w.heightPx,
			readOnlyPx: w.readOnlyPx,
			grown: w.grown,
			minHeightPx,
			tooSmall: w.heightPx < minHeightPx,
			slots,
		};
		cursor += w.heightPx;
		return resolved;
	});
	return {
		spans: zones,
		canvasWidthPx: options.canvasWidthPx ?? 1080,
		canvasHeightPx,
		dockTopPx,
		bands: expand(
			bands,
			zones,
			options.expandedWidgetIds,
			options.isApp ?? (() => false),
		),
	};
}

/**
 * Expand (design 4.2): an expanded widget's band absorbs the bands above and below it that hold
 * no app widget, so it spans free space without covering another person's widget, the status
 * strip or the dock.
 * Anything above the band's own zone is read-only; the frame keeps its controls at the bottom.
 */
function expand(
	bands: ResolvedBand[],
	zones: ZoneSpans,
	expanded: ReadonlySet<string> | undefined,
	isApp: (widgetId: string) => boolean,
): ResolvedBand[] {
	if (!expanded || expanded.size === 0) return bands;
	const out = [...bands];
	// Another person's widget and the status strip never give way.
	const stops = (b: ResolvedBand) =>
		b.role === "status" ||
		b.slots.some((s) => s.widgetId !== null && isApp(s.widgetId));
	for (let i = 0; i < out.length; i++) {
		const band = out[i]!;
		const slot = band.slots.find(
			(s) => s.widgetId !== null && expanded.has(s.widgetId),
		);
		if (!slot || band.expanded) continue;
		let start = i;
		let end = i;
		while (start > 0 && !stops(out[start - 1]!) && !out[start - 1]!.expanded)
			start--;
		while (
			end < out.length - 1 &&
			!stops(out[end + 1]!) &&
			!out[end + 1]!.expanded
		)
			end++;
		const others = band.slots.filter((s) => s !== slot);
		const alone = others.every(
			(s) => s.widgetId === null || !isApp(s.widgetId),
		);
		const topPx = out[start]!.topPx;
		const last = out[end]!;
		const merged: ResolvedBand = {
			...band,
			topPx,
			heightPx: last.topPx + last.heightPx - topPx,
			readOnlyPx: Math.max(0, zones[band.zone].topPx - topPx),
			grown: true,
			expanded: true,
			slots: alone ? [{ ...slot, left: 0, width: 1 }] : band.slots,
		};
		out.splice(start, end - start + 1, merged);
		i = start;
	}
	return out;
}

/** Index of the last visible band in a zone above the given zone index, or -1. */
function lastIndexBefore(visible: Working[], zoneIndex: number): number {
	for (let i = visible.length - 1; i >= 0; i--) {
		if (ZONES.indexOf(visible[i]!.band.zone) < zoneIndex) return i;
	}
	return -1;
}
