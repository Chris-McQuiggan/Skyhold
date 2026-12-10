/**
 * Development aid (?debug=1): logs the pointer, mouse and touch events the page receives, as
 * console warnings the shell writes to its log, to diagnose input that behaves differently on a
 * machine (for example a mouse under WSLg). Moves are logged at most every 250 ms per type.
 * Logs event kinds and targets only, never content.
 */
const TYPES = [
	"pointerdown",
	"pointermove",
	"pointerup",
	"pointercancel",
	"gotpointercapture",
	"lostpointercapture",
	"mousedown",
	"mousemove",
	"mouseup",
	"touchstart",
	"touchmove",
	"touchend",
	"touchcancel",
	"dragstart",
	"click",
] as const;

export function installPointerLog(): void {
	const last = new Map<string, number>();
	for (const type of TYPES)
		window.addEventListener(
			type,
			(e) => {
				if (type.endsWith("move")) {
					const now = performance.now();
					if (now - (last.get(type) ?? 0) < 250) return;
					last.set(type, now);
				}
				const t = e.target as Element | null;
				const p = e as PointerEvent;
				console.warn(
					`[pointer] ${type}` +
						(p.pointerType !== undefined
							? ` type=${p.pointerType} id=${p.pointerId}`
							: "") +
						(p.buttons !== undefined ? ` buttons=${p.buttons}` : "") +
						(p.clientX !== undefined
							? ` at=${Math.round(p.clientX)},${Math.round(p.clientY)}`
							: "") +
						` target=${t?.tagName ?? "?"}.${typeof t?.className === "string" ? t.className.split(" ")[0] : ""}` +
						(e.defaultPrevented ? " prevented" : ""),
				);
			},
			{ capture: true, passive: true },
		);
}
