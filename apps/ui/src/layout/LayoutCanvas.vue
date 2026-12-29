<script setup lang="ts">
/**
 * Renders the resolved band layout (ADR-015). Geometry comes from the core
 * (`layout.resolved`); this component positions bands and slots on the logical canvas.
 *
 * In edit mode widgets show as placeholders (their icon and name; the widgets stay mounted
 * underneath), with the editing controls (design 4.2), all visible:
 * - the reach zones, as a strip down the start of each (ZoneRails.vue);
 * - a grip on every boundary between two bands, and between two slots of a band (ResizeHandle.vue).
 *   Dragging it resizes, with a live preview, and stops at each band's and element's minimum
 *   size. A boundary between bands of two zones moves where this layout's bands of those zones
 *   meet (`layout.split`); the reach zones and other layouts are unchanged (ADR-024);
 * - an element is dragged from the dock's picker, or from where it is, to a place between others
 *   or between rows, which opens a gap for it (insertion.ts); or it is tapped, and then one of
 *   the places marked. The element tapped shows its own controls: Settings and Remove. Dropping
 *   an element on the dock removes it too;
 * - an element outside its recommended zones, or too big for its band, carries a warning sign,
 *   and says why when tapped.
 *
 * A widget someone opened (in a working layout) is only moved to another place, swapping the two.
 *
 * What a voice assistant heard and says lies over a band for as long as it lasts (useAssistant.ts).
 *
 * Edit mode is used up close, so it stays usable in small cells: the height grips sit in a gutter
 * at the end of the bands, clear of the elements, and a placeholder lays itself out by its own
 * size (SlotPlaceholder.vue).
 */
import {
	slotMinHeight,
	type CommandResult,
	type CurrentLayout,
	type ResolvedBand,
	type ResolvedLayout,
	type ResolvedSlot,
	type WidgetInstance,
	type WidgetType,
	type Zone,
} from "@skyhold/core";
import { SkyIcon } from "@skyhold/ui-kit";
import {
	computed,
	inject,
	nextTick,
	onBeforeUnmount,
	ref,
	shallowRef,
	watch,
	type Ref,
} from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../bridge/useCore";
import {
	clampBandDrag,
	pairLimits,
	pairWeights,
	zoneDragHeights,
	type DragBand,
} from "./bandDrag";
import { capturePointer } from "./pointer";
import { suits, useEditLayout, type Held } from "./editLayout";
import {
	dropAt,
	isNoop,
	previewNewRow,
	previewRow,
	tapPlaces,
	zoneAreas,
	type Rows,
} from "./insertion";
import DropGap from "./DropGap.vue";
import ResizeHandle from "./ResizeHandle.vue";
import SlotPlaceholder from "./SlotPlaceholder.vue";
import WidgetFrame from "./WidgetFrame.vue";
import ZoneRails from "./ZoneRails.vue";
import ElementSettings, {
	type ElementSettingsTarget,
} from "./ElementSettings.vue";
import PhotoElementSettings from "./PhotoElementSettings.vue";
import { useToast } from "../toast";
import AssistantCard from "../widgets/assistant/AssistantCard.vue";
import { useAssistantCard } from "../widgets/assistant/useAssistant";

/** Floors below any element minimum, so a handle never collapses a band or slot entirely. */
const MIN_BAND_PX = 120;
const MIN_SLOT_FRACTION = 0.15;
const MOVE_THRESHOLD_PX = 12;

const { t } = useI18n();
const invoke = useInvoke();
const scale = inject<Ref<number>>("canvas-scale", ref(1));
const published = useCoreState<ResolvedLayout>("layout.resolved", {
	spans: {
		stretch: { topPx: 0, bottomPx: 480 },
		adult: { topPx: 480, bottomPx: 1350 },
		shared: { topPx: 1350, bottomPx: 1920 },
	},
	canvasWidthPx: 1080,
	canvasHeightPx: 1920,
	dockTopPx: 1736,
	bands: [],
});
/** The canvas's width in CSS px: its short edge in portrait, its long edge in landscape. */
const canvasWidth = computed(() => published.value.canvasWidthPx ?? 1080);
/** Apps open over the layout being edited: kept mounted, but no part of what is edited. */
const resolved = computed<ResolvedLayout>(() => ({
	...published.value,
	bands: published.value.bands.filter((b) => !b.suspended),
}));
const current = useCoreState<CurrentLayout | null>("layout.current", null);
const instances = useCoreState<Record<string, WidgetInstance>>(
	"widgets.instances",
	{},
);
const types = useCoreState<Record<string, WidgetType>>("widgets.types", {});
const editing = useCoreState<{ startedAt: number } | null>(
	"layout.editing",
	null,
);
/** Laid over part of a band while someone talks with the voice assistant. */
const { inLayout: assistant } = useAssistantCard();
/** A refusal from a resize or zone change, as a toast. */
const toast = useToast();
const showError = (message: string) => toast(message, "layout.edit");

type Drag =
	| {
			kind: "band";
			a: string;
			b: string;
			start: number;
			delta: number;
			/** Set when the boundary is where this layout's bands of `zone` end. */
			zone?: Zone;
	  }
	| {
			kind: "slot";
			bandId: string;
			a: string;
			b: string;
			start: number;
			delta: number;
			widthPx: number;
			/** Layout px per px of the slots as shown, which are narrower in edit mode. */
			ratio: number;
	  }
	| {
			kind: "move";
			widgetId: string;
			/** The slot it is dragged from, so hit-testing looks past the lifted element. */
			from: string;
			start: { x: number; y: number };
			/** How far the lifted element has followed the pointer, in canvas px. */
			offset: { x: number; y: number };
			moving: boolean;
			over: string | null;
	  };
const drag = ref<Drag | null>(null);
/**
 * The bands as shown when a resize was released, kept until the core has applied it. Dropping
 * the preview at once would show the old geometry, then each step of the change, as a flash.
 */
const settling = shallowRef<ResolvedBand[] | null>(null);
const selected = ref<string | null>(null);
/** The Photos element whose settings are open, in edit mode. */
const photoSettings = ref<string | null>(null);
/** The glance element (calendar, commute) whose settings are open, in edit mode (ADR-025). */
const elementSettingsAt = ref<{ bandId: string; slotId: string } | null>(null);
const elementSettings = computed<ElementSettingsTarget | null>(() => {
	const at = elementSettingsAt.value;
	// Closes when edit mode ends: the settings change only while editing.
	if (!at || !editing.value) return null;
	const slot = resolved.value.bands
		.find((b) => b.bandId === at.bandId)
		?.slots.find((s) => s.slotId === at.slotId);
	const type = slot ? slotType(slot) : undefined;
	return slot && type && hasSettings(slot)
		? {
				...at,
				type,
				options: slot.options ?? {},
				scroll: canScroll(slot) ? slot.scroll : null,
			}
		: null;
});

const currentBand = (id: string) =>
	current.value?.bands.find((b) => b.id === id);

/** An opened app rather than a glance element: a special theme's scenery goes behind it. */
const isApp = (slot: { widgetId?: string | null }) =>
	!!slot.widgetId && instances.value[slot.widgetId]?.element === false;
/** The element type shown in a slot, including one whose type is unknown. */
const slotType = (slot: ResolvedSlot) =>
	slot.unavailable ??
	(slot.widgetId ? instances.value[slot.widgetId]?.type : undefined);
const isElement = (slot: ResolvedSlot) =>
	!!slot.unavailable ||
	(!!slot.widgetId && instances.value[slot.widgetId]?.element === true);
const canScroll = (slot: ResolvedSlot) => {
	const decl = types.value[slotType(slot) ?? ""]?.element;
	return !!decl && decl.scroll !== "unsupported";
};
/** The element has a settings dialog: its own settings (ADR-025), or scrolling to choose. */
const hasSettings = (slot: ResolvedSlot) => !!slot.options || canScroll(slot);
/** Which settings an element opens: the Photos element's own, the settings dialog, or none. */
const settingsOf = (slot: ResolvedSlot) =>
	slotType(slot) === "photos" && slot.widgetId
		? "photos"
		: hasSettings(slot)
			? "element"
			: null;
function openSettings(band: ResolvedBand, slot: ResolvedSlot) {
	if (settingsOf(slot) === "photos") photoSettings.value = slot.widgetId;
	else elementSettingsAt.value = { bandId: band.bandId, slotId: slot.slotId };
}
/**
 * Why this zone is not recommended for the element; null when it is.
 */
const zoneNote = (band: ResolvedBand, slot: ResolvedSlot) => {
	const decl = types.value[slotType(slot) ?? ""]?.element;
	if (!decl || decl.recommendedZones.includes(band.zone)) return null;
	return t(decl.zoneNoteKey ?? "layout.edit.notes.zone");
};
/**
 * The element does not fit its band. When the band is too small but no single element accounts
 * for it, every element in the band is labelled.
 */
const tooSmall = (band: ResolvedBand, slot: ResolvedSlot) => {
	if (!band.tooSmall) return false;
	const over = (s: ResolvedSlot) => slotMinHeight(s) > band.heightPx;
	return over(slot) || !band.slots.some(over);
};
/** A band that goes with its last element: not one where widgets open, nor the status strip. */
const removableBand = (band: ResolvedBand) =>
	band.role !== "widget" &&
	band.role !== "status" &&
	!band.slots.some(
		(s) => s.widgetId && instances.value[s.widgetId]?.element === false,
	);
const bandMin = (band: ResolvedBand) => Math.max(MIN_BAND_PX, band.minHeightPx);
const slotMin = (slot: ResolvedSlot, widthPx: number) =>
	Math.max(MIN_SLOT_FRACTION * widthPx, slot.minWidthPx);

/** The zone below `zone` (a boundary handle between zones never sits on the last one). */
const nextZone = (zone: Zone): Zone =>
	zone === "stretch" ? "adult" : "shared";
const slotWeight = (bandId: string, slotId: string) =>
	currentBand(bandId)?.slots.find((s) => s.id === slotId)?.weight ?? 1;
/** The bands as the drag limits see them. */
const dragBands = (): DragBand[] =>
	resolved.value.bands.map((band) => {
		const own = currentBand(band.bandId);
		return {
			id: band.bandId,
			zone: band.zone,
			heightPx: band.heightPx,
			minPx: bandMin(band),
			weight: own?.weight ?? 1,
			fixed: own?.fixedPx !== undefined,
		};
	});

// ---- Placing elements ---------------------------------------------------------------------

const edit = useEditLayout();
const held = computed(() => (editing.value ? edit.state.held : null));
/** An element is under the finger, or has just been dropped and the layout is about to change. */
const carried = computed(() =>
	held.value && (edit.state.dragging || edit.state.drop) ? held.value : null,
);
const drop = computed(() => (carried.value ? edit.state.drop : null));
watch(editing, (now) => {
	if (!now) edit.cancel();
});
const rows = computed<Rows>(() => ({
	bands: resolved.value.bands,
	spans: resolved.value.spans,
	dockTopPx: resolved.value.dockTopPx,
	from: held.value?.from ?? null,
	closed: (band) =>
		band.role === "status" ||
		band.slots.some(
			(s) => s.widgetId && instances.value[s.widgetId]?.element === false,
		),
}));
/** Only what `layout.insert` moves; anything else in the layout swaps places. */
const insertable = (slot: ResolvedSlot) =>
	!!slot.unavailable || !!types.value[slotType(slot) ?? ""]?.element;
const heldOf = (band: ResolvedBand, slot: ResolvedSlot): Held | null =>
	isElement(slot) && insertable(slot)
		? {
				type: slotType(slot)!,
				from: { bandId: band.bandId, slotId: slot.slotId },
				widgetId: slot.widgetId,
			}
		: null;
const isHeld = (band: ResolvedBand, slot: ResolvedSlot) =>
	held.value?.from?.bandId === band.bandId &&
	held.value.from.slotId === slot.slotId;
const heldSuits = computed(() => {
	const h = held.value;
	return h ? (zone: Zone) => suits(types.value[h.type], zone) : null;
});

const newRowPreview = computed(() => {
	const d = drop.value;
	return d?.kind === "new" && !isNoop(d, rows.value)
		? previewNewRow(resolved.value.bands, d, resolved.value.dockTopPx)
		: null;
});
/** Rows whose elements make way: the one dropped into, and the one the element comes from. */
const rowPreviews = computed(() => {
	const out = new Map<string, ReturnType<typeof previewRow>>();
	const h = carried.value;
	if (!h) return out;
	const d = drop.value;
	for (const band of resolved.value.bands) {
		const into = d?.kind === "row" && d.bandId === band.bandId;
		if (into) out.set(band.bandId, previewRow(band, h.from, d.index));
		else if (h.from?.bandId === band.bandId) {
			// Staying put: its own place is the gap.
			const index = band.slots.findIndex((s) => s.slotId === h.from!.slotId);
			const stays = !edit.state.overDock && (!d || isNoop(d, rows.value));
			out.set(band.bandId, previewRow(band, h.from, stays ? index : null));
		}
	}
	return out;
});
const cell = (band: ResolvedBand, slot: ResolvedSlot) =>
	rowPreviews.value.get(band.bandId)?.slots.get(slot.slotId) ?? slot;
const areas = computed(() =>
	zoneAreas(bands.value, resolved.value.spans, resolved.value.dockTopPx),
);

/** The zone rail at the start of the rows and the grip gutter at the end, in canvas px (--rail). */
const RAIL_PX = 80;
/** The places marked for a tap, where an element is held without being dragged. */
const places = computed(() => {
	const h = held.value;
	if (!h || carried.value) return [];
	const note = t(
		types.value[h.type]?.element?.zoneNoteKey ?? "layout.edit.notes.zone",
	);
	return tapPlaces(rows.value, canvasWidth.value, RAIL_PX).map(
		({ drop, x, y }) => {
			const good = heldSuits.value!(drop.zone);
			const place = t(
				drop.kind === "row" ? "layout.edit.inRow" : "layout.edit.newRow",
				{ zone: t(`layout.zone.${drop.zone}`) },
			);
			return {
				drop,
				x,
				y,
				good,
				label: good ? place : t("layout.edit.placeNote", { place, note }),
				key:
					drop.kind === "row"
						? `${drop.bandId}/${drop.index}`
						: `new-${drop.zone}-${drop.at}`,
			};
		},
	);
});

const rootEl = ref<HTMLElement | null>(null);
edit.setCanvas({
	at(clientX, clientY) {
		const box = rootEl.value?.getBoundingClientRect();
		if (!box) return null;
		const px = (clientX - box.left) / scale.value;
		const rtl = document.documentElement.dir === "rtl";
		const across = (px - RAIL_PX) / (canvasWidth.value - 2 * RAIL_PX);
		return dropAt(
			rtl ? 1 - across : across,
			(clientY - box.top) / scale.value,
			rows.value,
		);
	},
	async commit(h, d, ghost) {
		if (isNoop(d, { ...rows.value, from: h.from })) return;
		await animated(
			() =>
				invoke<{ widgetId: string | null }>("layout.insert", {
					// Plain copies: what is held is reactive, which the bridge cannot send.
					...(h.from ? { from: { ...h.from } } : { type: h.type }),
					...(d.kind === "row"
						? { into: { bandId: d.bandId, index: d.index } }
						: {
								newBand: {
									zone: d.zone,
									...(d.beforeBandId ? { beforeBandId: d.beforeBandId } : {}),
								},
							}),
				}),
			ghost,
		);
	},
	remove: (h) => {
		if (h.from) void remove(h.from.bandId, h.from.slotId);
	},
});
onBeforeUnmount(() => edit.setCanvas(null));

/** Remove an element, and its band when nothing else is in it. */
async function remove(bandId: string, slotId: string) {
	edit.cancel();
	const band = resolved.value.bands.find((b) => b.bandId === bandId);
	const result =
		band && band.slots.length === 1 && removableBand(band)
			? await invoke("layout.remove-band", { bandId })
			: await invoke("layout.remove", { bandId, slotId });
	if (result.status === "failed" || result.status === "rejected")
		showError(result.message);
}

/** Bands as displayed: the core's geometry plus the preview of a resize in progress. */
const bands = computed<ResolvedBand[]>(() => {
	if (settling.value) return settling.value;
	const d = drag.value;
	if (newRowPreview.value) return newRowPreview.value.bands;
	if (!d || d.kind === "move") return resolved.value.bands;
	if (d.kind === "band") {
		const change = d.zone
			? zoneDragHeights(dragBands(), d.zone, nextZone(d.zone), d.delta)
			: new Map([
					[d.a, d.delta],
					[d.b, -d.delta],
				]);
		// Each band moves down by the growth of the bands above it.
		let shift = 0;
		return resolved.value.bands.map((band) => {
			const grow = change.get(band.bandId) ?? 0;
			const shown =
				grow || shift
					? {
							...band,
							topPx: band.topPx + shift,
							heightPx: band.heightPx + grow,
						}
					: band;
			shift += grow;
			return shown;
		});
	}
	return resolved.value.bands.map((band) => {
		if (band.bandId !== d.bandId) return band;
		const frac = d.delta / d.widthPx;
		return {
			...band,
			slots: band.slots.map((s) => {
				if (s.slotId === d.a) return { ...s, width: s.width + frac };
				if (s.slotId === d.b)
					return { ...s, left: s.left + frac, width: s.width - frac };
				return s;
			}),
		};
	});
});

/** What is mounted: the bands shown, and suspended apps in their place in the document. */
const mounted = computed<ResolvedBand[]>(() => {
	const own = published.value.bands;
	const apps = (zone: "adult" | "shared") =>
		own.filter((b) => b.suspended && b.zone === zone);
	const isStretch = (b: ResolvedBand) => b.zone === "stretch";
	return [
		...bands.value.filter(isStretch),
		...apps("adult"),
		...bands.value.filter((b) => !isStretch(b)),
		...apps("shared"),
	];
});

/**
 * Every boundary between two flexible bands can move. Within a zone it shares the zone between
 * the two bands; between zones it moves where this layout's bands of the two zones meet.
 */
const bandHandles = computed(() => {
	const out: Array<{ a: string; b: string; y: number; zone?: Zone }> = [];
	const list = resolved.value.bands;
	for (let i = 0; i + 1 < list.length; i++) {
		const a = list[i]!;
		const b = list[i + 1]!;
		if (
			currentBand(a.bandId)?.fixedPx !== undefined ||
			currentBand(b.bandId)?.fixedPx !== undefined
		)
			continue;
		let zone: Zone | undefined;
		if (a.zone !== b.zone) {
			const boundary = resolved.value.spans?.[a.zone].bottomPx;
			// A band that has grown into the zone above does not sit on the zone boundary.
			if (b.grown || boundary === undefined || Math.abs(b.topPx - boundary) > 2)
				continue;
			zone = a.zone;
		}
		const shown = bands.value.find((x) => x.bandId === b.bandId);
		out.push({ a: a.bandId, b: b.bandId, y: shown?.topPx ?? b.topPx, zone });
	}
	return out;
});

function startResize(event: PointerEvent, next: Drag) {
	if (settling.value) return;
	const handle = event.currentTarget as Element;
	if (next.kind === "slot") {
		const shown = handle.closest(".band__slots")?.clientWidth;
		if (shown) next.ratio = next.widthPx / shown;
	}
	capturePointer(handle, event.pointerId);
	drag.value = next;
}

function onResizeMove(event: PointerEvent) {
	const d = drag.value;
	if (!d || d.kind === "move") return;
	if (d.kind === "band") {
		const raw = (event.clientY - d.start) / scale.value;
		d.delta = clampBandDrag(
			dragBands(),
			d.a,
			d.b,
			raw,
			d.zone && { above: d.zone, below: nextZone(d.zone) },
		);
	} else {
		const band = resolved.value.bands.find((b) => b.bandId === d.bandId)!;
		const a = band.slots.find((s) => s.slotId === d.a)!;
		const b = band.slots.find((s) => s.slotId === d.b)!;
		const raw = ((event.clientX - d.start) / scale.value) * d.ratio;
		const { lo, hi } = pairLimits(
			{
				sizePx: a.width * d.widthPx,
				minPx: slotMin(a, d.widthPx),
				weight: slotWeight(d.bandId, d.a),
			},
			{
				sizePx: b.width * d.widthPx,
				minPx: slotMin(b, d.widthPx),
				weight: slotWeight(d.bandId, d.b),
			},
		);
		d.delta = Math.max(Math.min(0, lo), Math.min(Math.max(0, hi), raw));
	}
}

async function endResize() {
	const d = drag.value;
	if (!d || d.kind === "move" || Math.abs(d.delta) < 2) {
		drag.value = null;
		return;
	}
	// The core publishes its new layout before each command's result, so once every command
	// has answered, the core's geometry already matches (or, if refused, the old one stands).
	settling.value = bands.value;
	drag.value = null;
	try {
		await commitResize(d);
	} finally {
		settling.value = null;
	}
}

async function commitResize(d: Exclude<Drag, { kind: "move" }>) {
	if (d.kind === "band" && d.zone) {
		await moveZoneBoundary(d.zone, d.delta);
		return;
	}
	let calls: Array<{ slotId?: string; id: string; weight: number }>;
	if (d.kind === "band") {
		const [ra, rb] = [d.a, d.b].map((id) =>
			resolved.value.bands.find((b) => b.bandId === id)!,
		);
		calls = pairWeights(
			{ id: d.a, sizePx: ra!.heightPx, weight: currentBand(d.a)?.weight ?? 1 },
			{ id: d.b, sizePx: rb!.heightPx, weight: currentBand(d.b)?.weight ?? 1 },
			d.delta,
		);
	} else {
		const band = resolved.value.bands.find((b) => b.bandId === d.bandId)!;
		const [sa, sb] = [d.a, d.b].map((id) =>
			band.slots.find((s) => s.slotId === id)!,
		);
		calls = pairWeights(
			{
				id: d.a,
				sizePx: sa!.width * d.widthPx,
				weight: slotWeight(d.bandId, d.a),
			},
			{
				id: d.b,
				sizePx: sb!.width * d.widthPx,
				weight: slotWeight(d.bandId, d.b),
			},
			d.delta,
		).map((c) => ({ ...c, slotId: c.id }));
	}
	for (const call of calls) {
		const result = await invoke("widget.resize", {
			bandId: d.kind === "band" ? call.id : d.bandId,
			...(call.slotId ? { slotId: call.slotId } : {}),
			weight: call.weight,
		});
		if (result.status === "failed" || result.status === "rejected") {
			showError(result.message);
			return;
		}
	}
}

/** Move where this layout's bands of `zone` end by `delta` canvas px (this layout only). */
async function moveZoneBoundary(zone: Zone, delta: number) {
	const spans = resolved.value.spans;
	if (!spans || zone === "shared") return;
	const result = await invoke("layout.split", {
		zone,
		bottomPx: Math.round(spans[zone].bottomPx + delta),
	});
	if (result.status === "failed" || result.status === "rejected")
		showError(result.message);
}

function slotAt(
	x: number,
	y: number,
	skip?: string,
): { bandId: string; slotId: string } | null {
	for (const el of document.elementsFromPoint?.(x, y) ?? []) {
		const slot = (el as HTMLElement).closest?.(
			"[data-slot-id]",
		) as HTMLElement | null;
		const band = slot?.closest("[data-band-id]") as HTMLElement | null;
		if (!slot || !band) continue;
		const at = { bandId: band.dataset.bandId!, slotId: slot.dataset.slotId! };
		if (`${at.bandId}/${at.slotId}` !== skip) return at;
	}
	return null;
}

function startMove(
	event: PointerEvent,
	widgetId: string | null,
	from: string,
	element: Held | null,
) {
	if (element) {
		selected.value = null;
		edit.press(element, event);
		return;
	}
	if (held.value) edit.cancel();
	if (!widgetId) return;
	capturePointer(event.currentTarget as Element, event.pointerId);
	drag.value = {
		kind: "move",
		widgetId,
		from,
		start: { x: event.clientX, y: event.clientY },
		offset: { x: 0, y: 0 },
		moving: false,
		over: null,
	};
}

/** Where each placeholder is on screen, by widget id, to animate a move from (FLIP). */
function placeholderRects(): Map<string, DOMRect> {
	const rects = new Map<string, DOMRect>();
	for (const el of document.querySelectorAll<HTMLElement>("[data-ph-widget]"))
		rects.set(el.dataset.phWidget!, el.getBoundingClientRect());
	return rects;
}

/**
 * Change the layout, then let each placeholder that changed place glide from where it was (the
 * dropped one from under the finger) to where it now is. Skipped with reduced motion.
 */
async function animated<R extends { widgetId: string | null } | unknown>(
	change: () => Promise<CommandResult<R>>,
	ghost: DOMRect | null = null,
) {
	const before = placeholderRects();
	const result = await change();
	// What was held is in its place now, so the preview goes with the same update.
	edit.cancel();
	if (result.status !== "ok") {
		if (result.status === "failed" || result.status === "rejected")
			showError(result.message);
		return;
	}
	const placed = (result.value as { widgetId?: string | null } | undefined)
		?.widgetId;
	if (placed && ghost) before.set(placed, ghost);
	await nextTick();
	if (document.documentElement.dataset.motion === "reduced") return;
	for (const el of document.querySelectorAll<HTMLElement>("[data-ph-widget]")) {
		const was = before.get(el.dataset.phWidget!);
		if (!was || typeof el.animate !== "function") continue;
		const now = el.getBoundingClientRect();
		const dx = (was.left - now.left) / scale.value;
		const dy = (was.top - now.top) / scale.value;
		// From its old place and size to its new ones, anchored at the top-left corner.
		const sx = now.width > 0 ? was.width / now.width : 1;
		const sy = now.height > 0 ? was.height / now.height : 1;
		if (
			Math.abs(dx) < 1 &&
			Math.abs(dy) < 1 &&
			Math.abs(sx - 1) < 0.01 &&
			Math.abs(sy - 1) < 0.01
		)
			continue;
		el.animate(
			[
				{
					transformOrigin: "0 0",
					transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`,
				},
				{ transformOrigin: "0 0", transform: "none" },
			],
			{ duration: 240, easing: "cubic-bezier(0.2, 0, 0, 1)" },
		);
	}
}
const moveAnimated = (widgetId: string, bandId: string, slotId: string) =>
	animated(() => invoke("widget.move", { widgetId, bandId, slotId }));

function onMove(event: PointerEvent) {
	const d = drag.value;
	if (!d || d.kind !== "move") return;
	if (
		!d.moving &&
		Math.hypot(event.clientX - d.start.x, event.clientY - d.start.y) >
			MOVE_THRESHOLD_PX
	)
		d.moving = true;
	if (d.moving) {
		d.offset = {
			x: (event.clientX - d.start.x) / scale.value,
			y: (event.clientY - d.start.y) / scale.value,
		};
		const at = slotAt(event.clientX, event.clientY, d.from);
		d.over = at ? `${at.bandId}/${at.slotId}` : null;
	}
}

async function endMove(
	event: PointerEvent,
	bandId: string,
	slotId: string,
	widgetId: string | null,
) {
	const d = drag.value;
	// An element's own press ends in editLayout.ts.
	if (d?.kind !== "move" && !selected.value) return;
	drag.value = null;
	if (d?.kind === "move" && d.moving) {
		const at = slotAt(event.clientX, event.clientY, d.from);
		if (at && !(at.bandId === bandId && at.slotId === slotId))
			await moveAnimated(d.widgetId, at.bandId, at.slotId);
		return;
	}
	// A tap: select a widget, then tap where it should go.
	if (selected.value && selected.value !== widgetId) {
		const widget = selected.value;
		selected.value = null;
		await moveAnimated(widget, bandId, slotId);
	} else {
		selected.value = widgetId && selected.value !== widgetId ? widgetId : null;
	}
}

const notes = (band: ResolvedBand, slot: ResolvedSlot) => {
	const out: Array<{ kind: "too-small" | "zone"; text: string }> = [];
	if (tooSmall(band, slot))
		out.push({ kind: "too-small", text: t("layout.edit.tooSmall") });
	const zone = zoneNote(band, slot);
	if (zone) out.push({ kind: "zone", text: zone });
	return out;
};

const bandWidthPx = computed(() => canvasWidth.value - 2 * 16);
const dragged = (widgetId: string | null) =>
	drag.value?.kind === "move" &&
	drag.value.moving &&
	drag.value.widgetId === widgetId;
</script>

<template>
	<div
		ref="rootEl"
		class="bands"
		:class="{ 'bands--editing': editing, 'bands--carrying': carried }"
	>
		<section
			v-for="band in mounted"
			v-show="!band.suspended"
			:key="band.bandId"
			class="band"
			:class="[
				`band--${band.zone}`,
				`band--${band.role ?? 'widget'}`,
				{ 'band--grown': band.grown, 'band--small': editing && band.tooSmall },
			]"
			:data-band-id="band.bandId"
			:data-zone="band.zone"
			:style="{
				insetBlockStart: `${band.topPx}px`,
				blockSize: `${band.heightPx}px`,
			}"
		>
			<div class="band__slots">
				<DropGap
					v-if="rowPreviews.get(band.bandId)?.gap"
					kind="row"
					:poor="!!heldSuits && !heldSuits(band.zone)"
					:style="{
						insetInlineStart: `${rowPreviews.get(band.bandId)!.gap!.left * 100}%`,
						inlineSize: `${rowPreviews.get(band.bandId)!.gap!.width * 100}%`,
					}"
				/>
				<div
					v-for="(slot, index) in band.slots"
					:key="slot.slotId"
					class="slot"
					:class="{
						'slot--selected':
							editing &&
							((selected && selected === slot.widgetId) || isHeld(band, slot)),
						'slot--carried': carried && isHeld(band, slot),
						'slot--over':
							drag?.kind === 'move' &&
							drag.over === `${band.bandId}/${slot.slotId}`,
						'slot--dragged': dragged(slot.widgetId),
						'slot--app': isApp(slot),
					}"
					:data-slot-id="slot.slotId"
					:style="{
						insetInlineStart: `${cell(band, slot).left * 100}%`,
						inlineSize: `${cell(band, slot).width * 100}%`,
						transform:
							dragged(slot.widgetId) && drag?.kind === 'move'
								? `translate(${drag.offset.x}px, ${drag.offset.y}px) scale(1.03)`
								: undefined,
					}"
				>
					<!-- Hidden, not unmounted, in edit mode, so widgets keep their state. -->
					<WidgetFrame
						v-if="slot.widgetId && instances[slot.widgetId]"
						v-show="!editing"
						:key="slot.widgetId"
						:instance="instances[slot.widgetId]!"
						:type="types[instances[slot.widgetId]!.type]"
						:band="band"
						:slot-geometry="slot"
						:editing="!!editing"
					/>
					<SlotPlaceholder
						v-if="editing && slotType(slot)"
						:type="slotType(slot)!"
						:icon="types[slotType(slot)!]?.icon ?? 'square'"
						:unavailable="!!slot.unavailable"
						:slot-id="slot.slotId"
						:widget-id="slot.widgetId"
						:notes="notes(band, slot)"
						:held="isHeld(band, slot)"
						:tools="isElement(slot) && isHeld(band, slot) && !carried"
						:settings="settingsOf(slot)"
						@settings="openSettings(band, slot)"
						@remove="remove(band.bandId, slot.slotId)"
					/>
					<div
						v-if="editing"
						class="slot__edit"
						role="button"
						tabindex="0"
						@keydown.enter="heldOf(band, slot) && edit.tap(heldOf(band, slot)!)"
						:aria-label="
							selected && selected !== slot.widgetId
								? t('layout.edit.moveHere')
								: t('layout.edit.select')
						"
						@pointerdown="
							startMove(
								$event,
								slot.widgetId,
								`${band.bandId}/${slot.slotId}`,
								heldOf(band, slot),
							)
						"
						@pointermove="onMove"
						@pointerup="
							endMove($event, band.bandId, slot.slotId, slot.widgetId)
						"
						@pointercancel="drag = null"
					/>
					<ResizeHandle
						v-if="editing && !held && index < band.slots.length - 1"
						resizes="width"
						@start="
							startResize($event, {
								kind: 'slot',
								bandId: band.bandId,
								a: slot.slotId,
								b: band.slots[index + 1]!.slotId,
								start: $event.clientX,
								delta: 0,
								widthPx: bandWidthPx,
								ratio: 1,
							})
						"
						@move="onResizeMove"
						@end="endResize"
						@cancel="drag = null"
					/>
				</div>
				<Transition name="said">
					<div
						v-if="assistant?.place.bandId === band.bandId"
						class="slot slot--said"
						:style="{
							insetInlineStart: `${assistant.place.left * 100}%`,
							inlineSize: `${assistant.place.width * 100}%`,
						}"
					>
						<AssistantCard :view="assistant.view" />
					</div>
				</Transition>
			</div>
		</section>
		<template v-if="editing">
			<ZoneRails :areas="areas" :suits="heldSuits" :over="drop?.zone ?? null" />
			<DropGap
				v-if="newRowPreview"
				kind="new"
				:poor="!!heldSuits && !heldSuits(drop!.zone)"
				:style="{
					insetBlockStart: `${newRowPreview.gap.topPx}px`,
					blockSize: `${newRowPreview.gap.heightPx}px`,
				}"
			/>
			<button
				v-for="p in places"
				:key="p.key"
				type="button"
				class="place"
				:class="[`place--${p.drop.zone}`, { 'place--poor': !p.good }]"
				:style="{ insetInlineStart: `${p.x}px`, insetBlockStart: `${p.y}px` }"
				:aria-label="p.label"
				:data-place="p.key"
				@click="edit.choose(p.drop)"
			>
				<SkyIcon name="plus" :size="32" />
			</button>
		</template>
		<template v-if="editing && !held">
			<ResizeHandle
				v-for="h in bandHandles"
				:key="`${h.a}/${h.b}`"
				resizes="height"
				:style="{ insetBlockStart: `${h.y}px` }"
				:data-handle="`${h.a}/${h.b}`"
				@start="
					startResize($event, {
						kind: 'band',
						a: h.a,
						b: h.b,
						start: $event.clientY,
						delta: 0,
						zone: h.zone,
					})
				"
				@move="onResizeMove"
				@end="endResize"
				@cancel="drag = null"
			/>
		</template>
		<ElementSettings
			:target="elementSettings"
			@close="elementSettingsAt = null"
		/>
		<PhotoElementSettings
			:element="photoSettings"
			@close="photoSettings = null"
		/>
	</div>
</template>

<style scoped>
.bands {
	position: absolute;
	inset: 0;
	/* Edit mode: the zone rail at the start and the gutter for height grips at the end. */
	--rail: calc(var(--sky-hit-min) + var(--sky-space-2));
}
.band {
	position: absolute;
	inset-inline: 0;
	box-sizing: border-box;
	transition:
		inset-block-start var(--sky-motion-medium) var(--sky-ease),
		block-size var(--sky-motion-medium) var(--sky-ease);
}
.bands--editing .band {
	transition: none;
}
.band__slots {
	position: absolute;
	inset-block: var(--sky-space-1);
	inset-inline: var(--sky-space-2);
}
.bands--editing .band__slots {
	inset-inline: var(--rail);
}
.slot {
	position: absolute;
	inset-block: 0;
	box-sizing: border-box;
	padding-inline: var(--sky-space-1);
}
/* Making way for what is carried. */
.bands--carrying .band {
	transition:
		inset-block-start var(--sky-motion-fast) var(--sky-ease),
		block-size var(--sky-motion-fast) var(--sky-ease);
}
.bands--carrying .slot {
	transition:
		inset-inline-start var(--sky-motion-fast) var(--sky-ease),
		inline-size var(--sky-motion-fast) var(--sky-ease);
}
/*
 * Opened apps are over a special theme's scenery (ThemeDecor, z-index 1), which may lie faintly over
 * glance elements only. The selected (4) and dragged (10) slots stay higher.
 */
.slot--app {
	z-index: 2;
}
/* Over the elements that it covers, and a special theme's scenery. A tall band is not filled. */
.slot--said {
	z-index: 2;
	display: grid;
	align-items: center;
	grid-template-rows: minmax(0, 480px);
	align-content: center;
}
.said-enter-active,
.said-leave-active {
	transition: opacity var(--sky-motion-medium) var(--sky-ease);
}
.said-enter-from,
.said-leave-to {
	opacity: 0;
}
/* Under the finger now. Hidden rather than removed, so its widget stays mounted. */
.slot--carried {
	visibility: hidden;
}
/* A place to tap. */
.place {
	position: absolute;
	z-index: 8;
	display: grid;
	place-items: center;
	inline-size: var(--sky-hit-min);
	block-size: var(--sky-hit-min);
	padding: 0;
	translate: -50% -50%;
	border: 3px solid var(--sky-bg);
	border-radius: 50%;
	background: var(--sky-accent);
	color: var(--sky-accent-text);
	cursor: pointer;
	touch-action: manipulation;
}
:dir(rtl) > .place {
	translate: 50% -50%;
}
.place--shared {
	background: var(--sky-shared);
	color: var(--sky-shared-text);
}
.place--stretch {
	background: var(--sky-text-muted);
	color: var(--sky-bg);
}
.place--poor {
	border: 3px dashed var(--sky-text-muted);
	background: var(--sky-surface-muted);
	color: var(--sky-text-muted);
}
.place:focus-visible,
.slot__edit:focus-visible {
	outline: 4px solid var(--sky-focus);
	outline-offset: 2px;
}
.band--small {
	outline: 4px solid var(--sky-warning-text);
	outline-offset: -4px;
}
.slot__edit {
	position: absolute;
	inset: 0;
	z-index: 4;
	cursor: grab;
	touch-action: none;
}
.slot--selected,
.slot--over {
	outline: 4px solid var(--sky-accent) !important;
	outline-offset: -4px;
	border-radius: var(--sky-radius-l);
}
/* Above the zones' dimming: it is what is being looked at. */
.slot--selected {
	z-index: 4;
}
/* Lifted: follows the finger above everything else, and lets hit-testing see the slot below. */
.slot--dragged {
	z-index: 10;
	opacity: 0.92;
	filter: drop-shadow(0 12px 24px rgb(0 0 0 / 0.45));
	cursor: grabbing;
}
</style>
