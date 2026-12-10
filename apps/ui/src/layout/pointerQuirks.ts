/**
 * Mends one known input quirk before anything else sees it: under WSLg the mouse's button
 * presses arrive as a `mouse` pointer, but its movements arrive as a separate `pen` pointer
 * with another id. Every drag that follows its pointer by id (drawing, drag to scroll, moving
 * an app icon) then sees a press that never moves.
 *
 * While a mouse button is held, a `pen` move from a pen that has not touched down itself is
 * re-sent as a move of the held mouse pointer, to the element that has captured it if any, and
 * the original is stopped. A real stylus always touches down first (`pointerdown` with
 * `pointerType: "pen"`), so its own strokes are never changed.
 */

export function installPointerQuirks(target: Window = window): () => void {
	let mouse: { id: number; capture: Element | null } | null = null;
	const pensDown = new Set<number>();

	const down = (e: PointerEvent) => {
		if (e.pointerType === "mouse") mouse = { id: e.pointerId, capture: null };
		else if (e.pointerType === "pen") pensDown.add(e.pointerId);
	};
	const up = (e: PointerEvent) => {
		if (e.pointerType === "pen") pensDown.delete(e.pointerId);
		else if (mouse && e.pointerId === mouse.id) mouse = null;
	};
	const got = (e: PointerEvent) => {
		if (mouse && e.pointerId === mouse.id) mouse.capture = e.target as Element;
	};
	const lost = (e: PointerEvent) => {
		if (mouse && e.pointerId === mouse.id) mouse.capture = null;
	};
	const move = (e: PointerEvent) => {
		if (
			!mouse ||
			e.pointerType !== "pen" ||
			pensDown.has(e.pointerId) ||
			e.buttons === 0
		)
			return;
		e.stopImmediatePropagation();
		const to =
			mouse.capture?.isConnected === true
				? mouse.capture
				: (e.target as Element | null);
		to?.dispatchEvent(
			new PointerEvent("pointermove", {
				bubbles: true,
				cancelable: true,
				composed: true,
				pointerId: mouse.id,
				pointerType: "mouse",
				isPrimary: true,
				clientX: e.clientX,
				clientY: e.clientY,
				screenX: e.screenX,
				screenY: e.screenY,
				buttons: e.buttons,
				button: -1,
				pressure: 0.5,
				width: 1,
				height: 1,
				ctrlKey: e.ctrlKey,
				shiftKey: e.shiftKey,
				altKey: e.altKey,
				metaKey: e.metaKey,
			}),
		);
	};

	const opts = { capture: true } as const;
	target.addEventListener("pointerdown", down, opts);
	target.addEventListener("pointerup", up, opts);
	target.addEventListener("pointercancel", up, opts);
	target.addEventListener("gotpointercapture", got, opts);
	target.addEventListener("lostpointercapture", lost, opts);
	target.addEventListener("pointermove", move, opts);
	return () => {
		target.removeEventListener("pointerdown", down, opts);
		target.removeEventListener("pointerup", up, opts);
		target.removeEventListener("pointercancel", up, opts);
		target.removeEventListener("gotpointercapture", got, opts);
		target.removeEventListener("lostpointercapture", lost, opts);
		target.removeEventListener("pointermove", move, opts);
	};
}
