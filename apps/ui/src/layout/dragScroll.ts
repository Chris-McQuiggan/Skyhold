/**
 * Swipe (drag) to scroll a horizontal strip with finger, pen or mouse. A drag that moves more
 * than a few pixels does not count as a tap on what is under it. Also reports whether there
 * is more content to either side, so the strip can show it.
 */
import { ref, watch, type Ref } from "vue";

const THRESHOLD_PX = 8;

export function useDragScroll(el: Ref<HTMLElement | null>) {
	const moreBefore = ref(false);
	const moreAfter = ref(false);
	let start: { x: number; scroll: number; id: number } | null = null;
	let dragged = false;

	const update = () => {
		const e = el.value;
		if (!e) return;
		moreBefore.value = e.scrollLeft > 1;
		moreAfter.value = e.scrollLeft + e.clientWidth < e.scrollWidth - 1;
	};
	const down = (ev: PointerEvent) => {
		start = {
			x: ev.clientX,
			scroll: el.value?.scrollLeft ?? 0,
			id: ev.pointerId,
		};
		dragged = false;
	};
	const move = (ev: PointerEvent) => {
		if (!start || ev.pointerId !== start.id || !el.value) return;
		const dx = ev.clientX - start.x;
		if (!dragged && Math.abs(dx) > THRESHOLD_PX) {
			dragged = true;
			try {
				el.value.setPointerCapture(ev.pointerId);
			} catch {
				// pointer already gone
			}
		}
		if (dragged) {
			// clientX is in viewport px; the canvas may be scaled, so convert with the ratio of
			// rendered to layout width.
			const ratio =
				el.value.getBoundingClientRect().width / el.value.offsetWidth || 1;
			el.value.scrollLeft = start.scroll - dx / ratio;
			update();
		}
	};
	const up = () => {
		start = null;
	};
	// A drag is not a tap on the chip under the finger.
	const click = (ev: MouseEvent) => {
		if (dragged) {
			ev.stopPropagation();
			ev.preventDefault();
			dragged = false;
		}
	};

	// The strip may come and go while its component stays, so follow the element.
	watch(
		el,
		(e, _old, onCleanup) => {
			moreBefore.value = false;
			moreAfter.value = false;
			start = null;
			dragged = false;
			if (!e) return;
			// It scrolls itself, so the canvas-wide mouse drag (mouseScroll.ts) leaves it alone.
			e.dataset.dragScroll = "";
			e.addEventListener("pointerdown", down);
			e.addEventListener("pointermove", move);
			e.addEventListener("pointerup", up);
			e.addEventListener("pointercancel", up);
			e.addEventListener("click", click, true);
			e.addEventListener("scroll", update, { passive: true });
			const observer = new ResizeObserver(update);
			observer.observe(e);
			update();
			onCleanup(() => {
				observer.disconnect();
				e.removeEventListener("pointerdown", down);
				e.removeEventListener("pointermove", move);
				e.removeEventListener("pointerup", up);
				e.removeEventListener("pointercancel", up);
				e.removeEventListener("click", click, true);
				e.removeEventListener("scroll", update);
			});
		},
		{ immediate: true, flush: "post" },
	);
	return { moreBefore, moreAfter, update };
}
