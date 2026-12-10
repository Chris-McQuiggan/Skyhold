/**
 * Palm rejection helper (design 7.3): outside wipe mode, ignore contacts larger than a
 * configurable size. Depends on the panel reporting contact size (spike S6); a panel that
 * reports 0 or 1 for width and height is never treated as a palm.
 */
export interface PalmRejection {
	enabled: boolean;
	/** Contacts wider or taller than this (CSS px) are ignored. */
	maxContactPx: number;
}

export function isPalmContact(
	event: Pick<PointerEvent, "width" | "height" | "pointerType">,
	policy: PalmRejection,
): boolean {
	if (!policy.enabled || event.pointerType !== "touch") return false;
	return Math.max(event.width, event.height) > policy.maxContactPx;
}
