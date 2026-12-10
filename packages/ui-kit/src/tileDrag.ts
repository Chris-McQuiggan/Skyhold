/**
 * Dragging a tile to a new place in a grid. The dragged tile's own cell is the placeholder: it
 * moves from slot to slot as the others slide out of its way, while a copy (the ghost) follows
 * the pointer. Tiles keep their place in the DOM during the drag and move with CSS `order`, so
 * the pointer stays captured. The slots are measured once, at the start, so a tile sliding past
 * the pointer never changes which slot is meant.
 *
 * The ghost's position is written straight to its element: a pointer move renders nothing
 * unless the slot changes.
 */
import { computed, nextTick, ref, watch, type Ref } from "vue";

const THRESHOLD_PX = 8;

export interface Slot {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** The slot nearest a point: its row first, then the nearest in that row. */
export function slotAt(slots: readonly Slot[], x: number, y: number): number {
	const dy = (s: Slot) => Math.abs(s.y + s.height / 2 - y);
	const dx = (s: Slot) => Math.abs(s.x + s.width / 2 - x);
	let best = 0;
	slots.forEach((s, i) => {
		const b = slots[best]!;
		const sameRow = Math.abs(s.y - b.y) < b.height / 2;
		if (sameRow ? dx(s) < dx(b) : dy(s) < dy(b)) best = i;
	});
	return best;
}

/** `ids` with `id` inserted at `index`, the rest closing up around it. */
export function inserted(
	ids: readonly string[],
	id: string,
	index: number,
): string[] {
	const next = ids.filter((i) => i !== id);
	next.splice(index, 0, id);
	return next;
}

/** A motion token in milliseconds; 0 with reduced motion. */
function motionMs(el: Element, token: string): number {
	const value = getComputedStyle(el).getPropertyValue(token).trim();
	const n = parseFloat(value) || 0;
	return value.endsWith("ms") ? n : n * 1000;
}

const clamp = (v: number, max: number) =>
	Math.min(Math.max(v, 0), Math.max(0, max));

export function useTileDrag(options: {
	grid: Ref<HTMLElement | null>;
	ghost: Ref<HTMLElement | null>;
	/** Tile ids in their saved order. */
	ids: () => string[];
	enabled: () => boolean;
	onStart: () => void;
	onDrop: (id: string, index: number) => void;
}) {
	const { grid, ghost } = options;
	/** The tile being dragged, or settling into its slot: its cell is the placeholder. */
	const held = ref<string | null>(null);
	const size = ref({ width: 0, height: 0 });
	/** Where the held tile would go; null when not dragging. */
	const slot = ref<number | null>(null);
	let drag: {
		id: string;
		pointerId: number;
		tile: HTMLElement;
		startX: number;
		startY: number;
		from: number;
		slots: Slot[];
		moving: boolean;
		x: number;
		y: number;
	} | null = null;
	let settleTimer: ReturnType<typeof setTimeout> | undefined;
	let justDragged = false;

	/** The order shown: the saved one, with the held tile in its slot. */
	const shown = computed(() => {
		const ids = options.ids();
		return held.value !== null && slot.value !== null
			? inserted(ids, held.value, slot.value)
			: ids;
	});
	const orderOf = (id: string) =>
		slot.value === null ? undefined : { order: shown.value.indexOf(id) };

	const tiles = () =>
		[...(grid.value?.children ?? [])].filter(
			(el): el is HTMLElement =>
				el instanceof HTMLElement && el.dataset.appsTile !== undefined,
		);
	/** Canvas px to window px: the canvas may be scaled to fit the window. */
	const ratio = () =>
		grid.value
			? grid.value.getBoundingClientRect().width / grid.value.offsetWidth || 1
			: 1;

	// However the order changes (drag, tap, default order), tiles slide to their new places,
	// starting from where they are if they are still sliding.
	watch(
		() => shown.value.join("\n"),
		async () => {
			const el = grid.value;
			if (!el || typeof el.animate !== "function") return;
			const before = new Map(
				tiles().map((t) => [t, t.getBoundingClientRect()]),
			);
			await nextTick();
			const duration = motionMs(el, "--sky-motion-medium");
			const easing =
				getComputedStyle(el).getPropertyValue("--sky-ease").trim() ||
				"ease-out";
			const scale = ratio();
			const all = tiles();
			for (const t of all) for (const a of t.getAnimations()) a.cancel();
			if (!duration) return;
			const moves = all.map((t) => {
				const from = before.get(t);
				const to = t.getBoundingClientRect();
				// The placeholder jumps to its slot: it says where the tile goes now.
				if (!from || t.dataset.app === held.value) return null;
				return {
					t,
					x: (from.left - to.left) / scale,
					y: (from.top - to.top) / scale,
				};
			});
			for (const m of moves)
				if (m && (m.x || m.y))
					m.t.animate(
						[
							{ transform: `translate(${m.x}px, ${m.y}px)` },
							{ transform: "none" },
						],
						{ duration, easing },
					);
		},
	);

	function place(x: number, y: number) {
		if (ghost.value) ghost.value.style.transform = `translate(${x}px, ${y}px)`;
	}
	function finish() {
		clearTimeout(settleTimer);
		settleTimer = undefined;
		held.value = null;
	}
	function cancel() {
		drag = null;
		slot.value = null;
		finish();
	}

	function down(id: string, e: PointerEvent) {
		if (!options.enabled() || drag || e.button !== 0) return;
		if (settleTimer !== undefined) finish();
		drag = {
			id,
			pointerId: e.pointerId,
			tile: e.currentTarget as HTMLElement,
			startX: e.clientX,
			startY: e.clientY,
			from: options.ids().indexOf(id),
			slots: [],
			moving: false,
			x: 0,
			y: 0,
		};
	}

	function move(e: PointerEvent) {
		const d = drag;
		if (!d || e.pointerId !== d.pointerId) return;
		const dx = e.clientX - d.startX;
		const dy = e.clientY - d.startY;
		const g = grid.value;
		if (!g) return;
		const starting = !d.moving;
		if (starting) {
			if (Math.hypot(dx, dy) < THRESHOLD_PX) return;
			d.moving = true;
			d.slots = tiles().map((t) => ({
				x: t.offsetLeft,
				y: t.offsetTop,
				width: t.offsetWidth,
				height: t.offsetHeight,
			}));
			const own = d.slots[d.from];
			if (!own) return cancel();
			try {
				d.tile.setPointerCapture(e.pointerId);
			} catch {
				// The pointer is no longer active: events still arrive through bubbling.
			}
			options.onStart();
			size.value = { width: own.width, height: own.height };
			held.value = d.id;
		}
		const own = d.slots[d.from]!;
		const scale = ratio();
		// Kept within the grid, where the ghost is never cut off by the scrolling box.
		d.x = clamp(own.x + dx / scale, g.offsetWidth - own.width);
		d.y = clamp(own.y + dy / scale, g.offsetHeight - own.height);
		slot.value = slotAt(d.slots, d.x + own.width / 2, d.y + own.height / 2);
		if (starting) void nextTick(() => drag === d && place(d.x, d.y));
		else place(d.x, d.y);
	}

	function up(e: PointerEvent) {
		const d = drag;
		if (!d || e.pointerId !== d.pointerId) return;
		drag = null;
		if (!d.moving) return;
		// The click that ends a drag is not a tap on the tile.
		justDragged = true;
		setTimeout(() => (justDragged = false), 0);
		const to = e.type === "pointerup" ? (slot.value ?? d.from) : d.from;
		slot.value = null;
		if (to !== d.from) options.onDrop(d.id, to);
		// The ghost glides into its slot, then the tile itself takes over.
		const el = ghost.value;
		const target = d.slots[to];
		const ms = el ? motionMs(el, "--sky-motion-fast") : 0;
		if (!el || !target || !ms) return finish();
		el.style.transition = `transform ${ms}ms var(--sky-ease)`;
		place(target.x, target.y);
		settleTimer = setTimeout(finish, ms);
	}

	return {
		held,
		size,
		orderOf,
		down,
		move,
		up,
		cancel,
		wasDragged: () => justDragged,
	};
}
