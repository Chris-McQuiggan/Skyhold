/**
 * Mouse drag scrolls, as a finger does (design 7: the panel is touch-first, and a development
 * window or a panel with a mouse must behave the same). A finger or pen already scrolls natively;
 * this adds it for the mouse.
 *
 * A primary-button drag of more than a few pixels scrolls the nearest scrollable ancestor, and
 * the click that ends it is swallowed so the drag does not also press what is under it. It does
 * not start on controls that use dragging themselves: form fields, the drawing canvas, anything
 * with `touch-action: none` (drag handles, dock icons, sliders), or a strip that scrolls itself
 * (`data-drag-scroll`).
 */

const THRESHOLD_PX = 8;

const OWN_DRAG = "input, textarea, select, canvas, [data-drag-scroll]";

function ownsDrag(target: Element, stop: Element): boolean {
	if (target.closest(OWN_DRAG)) return true;
	for (
		let el: Element | null = target;
		el && el !== stop;
		el = el.parentElement
	)
		if (getComputedStyle(el).touchAction === "none") return true;
	return false;
}

function scrollerFor(target: Element, root: Element): HTMLElement | null {
	for (
		let el: Element | null = target;
		el && el !== root.parentElement;
		el = el.parentElement
	) {
		if (!(el instanceof HTMLElement)) continue;
		const style = getComputedStyle(el);
		const y =
			/(auto|scroll)/.test(style.overflowY) &&
			el.scrollHeight > el.clientHeight;
		const x =
			/(auto|scroll)/.test(style.overflowX) && el.scrollWidth > el.clientWidth;
		if (x || y) return el;
	}
	return null;
}

/** Install on the canvas root; returns a function that removes it. */
export function installMouseDragScroll(root: HTMLElement): () => void {
	let drag: {
		el: HTMLElement;
		x: number;
		y: number;
		left: number;
		top: number;
		moved: boolean;
	} | null = null;

	const move = (e: PointerEvent) => {
		if (!drag || e.pointerType !== "mouse") return;
		const dx = e.clientX - drag.x;
		const dy = e.clientY - drag.y;
		if (!drag.moved && Math.hypot(dx, dy) < THRESHOLD_PX) return;
		drag.moved = true;
		// Pointer coordinates are in window px; the canvas may be zoomed to fit the window.
		const ratio =
			drag.el.getBoundingClientRect().height / drag.el.offsetHeight || 1;
		drag.el.scrollLeft = drag.left - dx / ratio;
		drag.el.scrollTop = drag.top - dy / ratio;
		e.preventDefault();
	};
	const up = () => {
		window.removeEventListener("pointermove", move);
		window.removeEventListener("pointerup", up);
		window.removeEventListener("pointercancel", up);
		if (drag?.moved) {
			// The click that ends a drag is not a tap on what is under the pointer.
			const swallow = (c: MouseEvent) => {
				c.stopPropagation();
				c.preventDefault();
			};
			window.addEventListener("click", swallow, { capture: true, once: true });
			setTimeout(
				() => window.removeEventListener("click", swallow, { capture: true }),
				0,
			);
		}
		drag = null;
	};
	const down = (e: PointerEvent) => {
		if (e.pointerType !== "mouse" || e.button !== 0) return;
		const target = e.target as Element | null;
		if (!target || ownsDrag(target, root)) return;
		const el = scrollerFor(target, root);
		if (!el) return;
		drag = {
			el,
			x: e.clientX,
			y: e.clientY,
			left: el.scrollLeft,
			top: el.scrollTop,
			moved: false,
		};
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", up);
		window.addEventListener("pointercancel", up);
	};
	// Pictures are not dragged out of the hub; a native image drag would cancel the gesture.
	const noNativeDrag = (e: DragEvent) => e.preventDefault();

	root.addEventListener("pointerdown", down);
	root.addEventListener("dragstart", noNativeDrag);
	return () => {
		up();
		root.removeEventListener("pointerdown", down);
		root.removeEventListener("dragstart", noNativeDrag);
	};
}
