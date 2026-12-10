/** Capture a pointer if the browser still knows it (it may already be released). */
export function capturePointer(el: Element | null, pointerId: number): void {
	try {
		el?.setPointerCapture(pointerId);
	} catch {
		// The pointer is no longer active: events still arrive through bubbling.
	}
}
