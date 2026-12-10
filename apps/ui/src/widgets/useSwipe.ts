/**
 * Sideways swiping between an element's pages, with finger, pen or mouse. The drag follows the
 * pointer (`dragPx`); letting go past a fifth of the width turns the page. A swipe is only a
 * shortcut, so the element also shows a control that does the same (design 8).
 */
import { ref, type Ref } from "vue";

const DRAG_PX = 8;
/** How far a swipe goes to turn the page, as a part of the width. */
const TURN = 0.2;

export function useSwipe(
	viewport: Ref<HTMLElement | null>,
	options: {
		/** Whether there is another page to turn to. */
		enabled: () => boolean;
		turn: (by: 1 | -1) => void;
		/** Any touch on the pages, whether or not it becomes a swipe. */
		touched: () => void;
	},
) {
	const dragPx = ref(0);
	const dragging = ref(false);
	let start: { x: number; y: number; id: number } | null = null;
	let swallowClick = false;

	const rtl = () =>
		!!viewport.value && getComputedStyle(viewport.value).direction === "rtl";
	/** The canvas may be scaled, so window px are converted with rendered over layout width. */
	const ratio = () => {
		const el = viewport.value;
		return (el && el.getBoundingClientRect().width / el.offsetWidth) || 1;
	};

	function down(e: PointerEvent) {
		swallowClick = false;
		options.touched();
		if (!e.isPrimary || e.button !== 0) return;
		start = { x: e.clientX, y: e.clientY, id: e.pointerId };
	}
	function move(e: PointerEvent) {
		if (!start || e.pointerId !== start.id) return;
		const dx = e.clientX - start.x;
		if (!dragging.value) {
			const dy = e.clientY - start.y;
			// More down than across: the content scrolls instead.
			if (Math.abs(dy) > DRAG_PX && Math.abs(dy) >= Math.abs(dx)) {
				start = null;
				swallowClick = true;
			}
			if (!start || Math.abs(dx) <= DRAG_PX) return;
			dragging.value = true;
			swallowClick = true;
			try {
				viewport.value?.setPointerCapture(e.pointerId);
			} catch {
				// pointer already gone
			}
		}
		// A sideways drag does not also scroll the content (mouseScroll.ts).
		e.stopPropagation();
		if (options.enabled()) dragPx.value = dx / ratio();
	}
	function end(e: PointerEvent, cancelled = false) {
		if (!start || e.pointerId !== start.id) return;
		start = null;
		if (!dragging.value) return;
		dragging.value = false;
		const width = viewport.value?.offsetWidth || 1;
		const moved = (rtl() ? -1 : 1) * dragPx.value;
		dragPx.value = 0;
		if (!cancelled && Math.abs(moved) > Math.max(DRAG_PX, width * TURN))
			options.turn(moved < 0 ? 1 : -1);
	}
	/** A drag either way is not a tap on what was under it. */
	function click(e: MouseEvent) {
		if (!swallowClick) return;
		swallowClick = false;
		e.stopPropagation();
		e.preventDefault();
	}

	return { dragPx, dragging, down, move, end, click };
}
