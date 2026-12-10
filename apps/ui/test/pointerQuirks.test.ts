import { afterEach, describe, expect, it } from "vitest";
import { installPointerQuirks } from "../src/layout/pointerQuirks";

let remove: (() => void) | undefined;
afterEach(() => {
	remove?.();
	document.body.innerHTML = "";
});

const fire = (
	el: Element,
	type: string,
	init: { pointerId: number; pointerType: string; buttons: number },
) =>
	el.dispatchEvent(
		new PointerEvent(type, {
			bubbles: true,
			cancelable: true,
			clientX: 10,
			clientY: 20,
			...init,
		}),
	);

function setup() {
	remove = installPointerQuirks();
	const el = document.createElement("canvas");
	document.body.appendChild(el);
	const seen: string[] = [];
	el.addEventListener("pointermove", (e) =>
		seen.push(`${e.pointerType}:${e.pointerId}:${e.buttons}`),
	);
	return { el, seen };
}

describe("pointer quirks (WSLg mouse moves as a pen)", () => {
	it("re-sends a held mouse's pen moves as moves of the mouse pointer", () => {
		const { el, seen } = setup();
		// The sequence from a WSLg log: press as mouse 1, moves as pen 2, release as mouse 1.
		fire(el, "pointerdown", { pointerId: 1, pointerType: "mouse", buttons: 1 });
		fire(el, "pointermove", { pointerId: 2, pointerType: "pen", buttons: 1 });
		fire(el, "pointerup", { pointerId: 1, pointerType: "mouse", buttons: 0 });
		// Hovering afterwards is left alone.
		fire(el, "pointermove", { pointerId: 2, pointerType: "pen", buttons: 0 });
		expect(seen).toEqual(["mouse:1:1", "pen:2:0"]);
	});

	it("leaves a real stylus stroke alone, even while a mouse is held", () => {
		const { el, seen } = setup();
		fire(el, "pointerdown", { pointerId: 1, pointerType: "mouse", buttons: 1 });
		fire(el, "pointerdown", { pointerId: 5, pointerType: "pen", buttons: 1 });
		fire(el, "pointermove", { pointerId: 5, pointerType: "pen", buttons: 1 });
		expect(seen).toEqual(["pen:5:1"]);
	});
});
