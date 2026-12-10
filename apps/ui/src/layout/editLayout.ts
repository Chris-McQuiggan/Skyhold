/**
 * What is being placed in edit mode, shared by the dock (the picker, and where an element is
 * dropped to remove it), the canvas (the places) and the ghost under the finger. An element is
 * held by dragging it, or by tapping it and then one of the places shown.
 *
 * Events are followed on the window: the element that was pressed may be hidden or moved by the
 * preview while the drag goes on.
 */
import type { WidgetType } from "@skyhold/core";
import { inject, reactive, type InjectionKey } from "vue";
import type { Drop, From } from "./insertion";

const THRESHOLD_PX = 10;

export interface Held {
	/** The element type; unknown to this hub when what provided it is gone. */
	type: string;
	/** Where it is now; null for a new one from the picker. */
	from: From | null;
	widgetId: string | null;
}

/** What the canvas does for a drag: what a point means, and putting the element there. */
export interface EditCanvas {
	at(x: number, y: number): Drop | null;
	commit(held: Held, drop: Drop, ghost: DOMRect | null): Promise<void>;
	remove(held: Held): void;
}

export function createEditLayout() {
	const state = reactive<{
		held: Held | null;
		dragging: boolean;
		/** Viewport position of the finger while dragging. */
		pointer: { x: number; y: number } | null;
		drop: Drop | null;
		/** Over the dock, where dropping an element of the layout removes it. */
		overDock: boolean;
	}>({
		held: null,
		dragging: false,
		pointer: null,
		drop: null,
		overDock: false,
	});
	let canvas: EditCanvas | null = null;
	let stopFollowing: (() => void) | null = null;

	function cancel() {
		stopFollowing?.();
		stopFollowing = null;
		Object.assign(state, {
			held: null,
			dragging: false,
			pointer: null,
			drop: null,
			overDock: false,
		});
	}
	const same = (a: Held | null, b: Held) =>
		!!a &&
		a.type === b.type &&
		a.from?.bandId === b.from?.bandId &&
		a.from?.slotId === b.from?.slotId;
	/** A tap: hold it, or let go of it. */
	function tap(held: Held) {
		const again = !state.dragging && same(state.held, held);
		cancel();
		if (!again) state.held = held;
	}
	async function choose(drop: Drop) {
		const held = state.held;
		cancel();
		if (held) await canvas?.commit(held, drop, null);
	}

	/**
	 * A press on an element or a picker chip: a tap holds it, a drag carries it. `scroll` is the
	 * strip it is in: a sideways drag there scrolls it instead.
	 */
	function press(held: Held, event: PointerEvent, scroll?: HTMLElement | null) {
		if (event.button !== 0 || stopFollowing) return;
		const { pointerId, clientX: x0, clientY: y0 } = event;
		const scrollFrom = scroll?.scrollLeft ?? 0;
		let mode: "press" | "drag" | "scroll" = "press";
		const track = (e: PointerEvent) => {
			const under = document.elementsFromPoint?.(e.clientX, e.clientY) ?? [];
			state.pointer = { x: e.clientX, y: e.clientY };
			state.overDock = under.some((el) => el.closest("nav.dock"));
			state.drop = state.overDock
				? null
				: (canvas?.at(e.clientX, e.clientY) ?? null);
		};
		const move = (e: PointerEvent) => {
			if (e.pointerId !== pointerId) return;
			const dx = e.clientX - x0;
			const dy = e.clientY - y0;
			if (mode === "press" && Math.hypot(dx, dy) > THRESHOLD_PX) {
				mode = scroll && Math.abs(dx) > Math.abs(dy) ? "scroll" : "drag";
				if (mode === "drag") {
					state.held = held;
					state.dragging = true;
				}
			}
			if (mode === "scroll" && scroll) scroll.scrollLeft = scrollFrom - dx;
			if (mode === "drag") track(e);
		};
		const end = async (e: PointerEvent) => {
			if (e.pointerId !== pointerId) return;
			stopFollowing?.();
			stopFollowing = null;
			if (e.type === "pointercancel") {
				if (mode === "drag") cancel();
				return;
			}
			if (mode === "press") return tap(held);
			if (mode === "scroll") return;
			track(e);
			const { drop, overDock } = state;
			const ghost =
				document.querySelector("[data-edit-ghost]")?.getBoundingClientRect() ??
				null;
			if (drop && canvas) {
				// The preview stays until the layout itself has changed.
				state.dragging = false;
				state.pointer = null;
				const dropped = state.held;
				await canvas.commit(held, drop, ghost);
				if (state.held !== dropped) return;
			} else if (overDock && held.from) canvas?.remove(held);
			cancel();
		};
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", end);
		window.addEventListener("pointercancel", end);
		stopFollowing = () => {
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", end);
			window.removeEventListener("pointercancel", end);
		};
	}

	return {
		state,
		press,
		tap,
		choose,
		cancel,
		setCanvas: (c: EditCanvas | null) => (canvas = c),
	};
}

/** Whether a type suits a zone; a type this hub does not know suits every one. */
export const suits = (type: WidgetType | undefined, zone: string) =>
	!type?.element ||
	(type.element.recommendedZones as readonly string[]).includes(zone);

export type EditLayout = ReturnType<typeof createEditLayout>;
export const EDIT_LAYOUT: InjectionKey<EditLayout> = Symbol("edit-layout");

export function useEditLayout(): EditLayout {
	const e = inject(EDIT_LAYOUT);
	if (!e) throw new Error("No layout editing provided");
	return e;
}
