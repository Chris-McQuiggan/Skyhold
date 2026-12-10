/**
 * Tap-to-target and drag placement (design 4.2 Placement).
 *
 * Tapping an app icon shows every place it can open into as a large labelled target, with a
 * prompt, a 10 second countdown and Cancel in the dock. Choosing a target invokes `widget.open`
 * with that target. Dragging an icon onto a target is a shortcut for the same thing.
 */
import { computed, inject, reactive, type InjectionKey } from "vue";
import { capturePointer } from "./pointer";

export const PLACEMENT_TIMEOUT_MS = 10_000;
const DRAG_THRESHOLD_PX = 12;

export interface PlacementState {
	/** The configured widget being placed (ADR-029). */
	app: string | null;
	startedAt: number;
	now: number;
	dragging: boolean;
	hoverTargetId: string | null;
	/** Viewport position of the finger while dragging, for the drag indicator. */
	pointer: { x: number; y: number } | null;
}

export type OpenFn = (app: string, targetId: string) => Promise<unknown>;

export function createPlacement(open: OpenFn) {
	const state = reactive<PlacementState>({
		app: null,
		startedAt: 0,
		now: 0,
		dragging: false,
		hoverTargetId: null,
		pointer: null,
	});
	let timer: ReturnType<typeof setInterval> | null = null;

	function start(app: string, dragging = false) {
		stop();
		state.app = app;
		state.startedAt = state.now = Date.now();
		state.dragging = dragging;
		timer = setInterval(() => {
			state.now = Date.now();
			if (state.now - state.startedAt >= PLACEMENT_TIMEOUT_MS) cancel();
		}, 250);
	}

	function stop() {
		if (timer) clearInterval(timer);
		timer = null;
	}

	function cancel() {
		stop();
		state.app = null;
		state.dragging = false;
		state.hoverTargetId = null;
		state.pointer = null;
	}

	async function choose(targetId: string) {
		const app = state.app;
		cancel();
		if (app) await open(app, targetId);
	}

	const secondsLeft = computed(() =>
		state.app
			? Math.max(
					0,
					Math.ceil(
						(PLACEMENT_TIMEOUT_MS - (state.now - state.startedAt)) / 1000,
					),
				)
			: 0,
	);
	const fractionLeft = computed(() =>
		state.app
			? Math.max(0, 1 - (state.now - state.startedAt) / PLACEMENT_TIMEOUT_MS)
			: 0,
	);

	/** Pointer handlers for a dock icon: a tap starts targeting, a drag drops onto a target. */
	function iconPointerDown(app: string, event: PointerEvent) {
		const el = event.currentTarget as HTMLElement;
		const startX = event.clientX;
		const startY = event.clientY;
		let dragging = false;
		capturePointer(el, event.pointerId);
		const move = (e: PointerEvent) => {
			if (e.pointerId !== event.pointerId) return;
			if (
				!dragging &&
				Math.hypot(e.clientX - startX, e.clientY - startY) > DRAG_THRESHOLD_PX
			) {
				dragging = true;
				start(app, true);
			}
			if (dragging) {
				state.hoverTargetId = targetAt(e.clientX, e.clientY);
				state.pointer = { x: e.clientX, y: e.clientY };
				state.startedAt = state.now = Date.now();
			}
		};
		const end = (e: PointerEvent) => {
			if (e.pointerId !== event.pointerId) return;
			el.removeEventListener("pointermove", move);
			el.removeEventListener("pointerup", end);
			el.removeEventListener("pointercancel", end);
			if (e.type === "pointercancel") {
				if (dragging) cancel();
				return;
			}
			if (!dragging) {
				if (state.app === app) cancel();
				else start(app);
				return;
			}
			const targetId = targetAt(e.clientX, e.clientY);
			if (targetId) void choose(targetId);
			else cancel();
		};
		el.addEventListener("pointermove", move);
		el.addEventListener("pointerup", end);
		el.addEventListener("pointercancel", end);
	}

	return {
		state,
		start,
		cancel,
		choose,
		secondsLeft,
		fractionLeft,
		iconPointerDown,
	};
}

function targetAt(x: number, y: number): string | null {
	for (const el of document.elementsFromPoint?.(x, y) ?? []) {
		const id = (el as HTMLElement).dataset?.targetId;
		if (id) return id;
	}
	return null;
}

export type Placement = ReturnType<typeof createPlacement>;
export const PLACEMENT: InjectionKey<Placement> = Symbol("placement");

export function usePlacement(): Placement {
	const p = inject(PLACEMENT);
	if (!p) throw new Error("No placement provided");
	return p;
}
