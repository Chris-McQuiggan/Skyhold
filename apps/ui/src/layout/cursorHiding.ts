/**
 * Hides the pointer while the pen or touch is in use. On the
 * panel under sway, touch shows no pointer, but the pen does, because Chromium sets a cursor for
 * the tablet tool. After pen or touch input the whole page gets `cursor: none`. As soon as a mouse
 * moves, the normal cursors come back, so a maintenance mouse still works.
 *
 * Web widget views install the same behaviour in each view, because a page's CSS only
 * reaches its own document.
 */

const STYLE_ID = "sky-cursor-hiding";
const CSS =
	':root[data-last-input="pen"], :root[data-last-input="pen"] *, ' +
	':root[data-last-input="touch"], :root[data-last-input="touch"] * ' +
	"{ cursor: none !important; }";

export function installCursorHiding(target: Window = window): () => void {
	const doc = target.document;
	if (!doc.getElementById(STYLE_ID)) {
		const style = doc.createElement("style");
		style.id = STYLE_ID;
		style.textContent = CSS;
		doc.head.append(style);
	}
	const root = doc.documentElement;
	const seen = (e: PointerEvent) => {
		const kind = e.pointerType || "mouse";
		// A pen counts only when it touches down. Under WSLg a plain mouse hover arrives as a
		// phantom pen that never touches down, and must not hide the cursor. A real pen hides it
		// from its first contact until a mouse moves.
		if (kind === "pen" && e.type !== "pointerdown") return;
		if (root.dataset.lastInput !== kind) root.dataset.lastInput = kind;
	};
	const opts = { capture: true, passive: true } as const;
	// Install after installPointerQuirks, which re-sends WSLg's phantom pen moves of a held mouse
	// as mouse moves.
	const types = ["pointerdown", "pointermove"] as const;
	for (const type of types) target.addEventListener(type, seen, opts);
	return () => {
		for (const type of types) target.removeEventListener(type, seen, opts);
		doc.getElementById(STYLE_ID)?.remove();
		delete root.dataset.lastInput;
	};
}
