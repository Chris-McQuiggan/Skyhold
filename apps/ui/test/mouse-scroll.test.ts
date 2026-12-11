import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installMouseDragScroll } from "../src/layout/mouseScroll";

let root: HTMLElement;
let scroller: HTMLElement;
let item: HTMLElement;
let remove: () => void;

/** A scrollable box: happy-dom has no layout, so its sizes are given. */
function scrollable(el: HTMLElement) {
	el.style.overflowY = "auto";
	el.style.overflowX = "auto";
	Object.defineProperties(el, {
		scrollHeight: { value: 1000, configurable: true },
		clientHeight: { value: 100, configurable: true },
		scrollWidth: { value: 1000, configurable: true },
		clientWidth: { value: 100, configurable: true },
		offsetHeight: { value: 100, configurable: true },
	});
	el.getBoundingClientRect = () => ({ height: 100 }) as DOMRect;
}

const pointer = (
	type: string,
	x: number,
	y: number,
	o: { pointerType?: string; button?: number } = {},
) =>
	new PointerEvent(type, {
		bubbles: true,
		cancelable: true,
		clientX: x,
		clientY: y,
		pointerType: o.pointerType ?? "mouse",
		button: o.button ?? 0,
	});

beforeEach(() => {
	root = document.createElement("div");
	scroller = document.createElement("div");
	item = document.createElement("button");
	scroller.append(item);
	root.append(scroller);
	document.body.append(root);
	scrollable(scroller);
	scroller.scrollTop = 200;
	scroller.scrollLeft = 50;
	remove = installMouseDragScroll(root);
});
afterEach(() => {
	remove();
	root.remove();
});

describe("mouse drag scrolling", () => {
	it("scrolls the nearest scrollable box by a drag, and swallows the click that ends it", () => {
		item.dispatchEvent(pointer("pointerdown", 100, 100));
		window.dispatchEvent(pointer("pointermove", 100, 96));
		expect(scroller.scrollTop).toBe(200);
		const move = pointer("pointermove", 90, 60);
		window.dispatchEvent(move);
		expect(scroller.scrollTop).toBe(240);
		expect(scroller.scrollLeft).toBe(60);
		expect(move.defaultPrevented).toBe(true);
		window.dispatchEvent(pointer("pointerup", 90, 60));
		let clicked = false;
		item.addEventListener("click", () => (clicked = true));
		item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		expect(clicked).toBe(false);
	});

	it("leaves a press without a drag as a click", () => {
		item.dispatchEvent(pointer("pointerdown", 100, 100));
		window.dispatchEvent(pointer("pointerup", 101, 101));
		let clicked = false;
		item.addEventListener("click", () => (clicked = true));
		item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		expect(clicked).toBe(true);
	});

	it("leaves touch, pen and other buttons to the browser", () => {
		item.dispatchEvent(
			pointer("pointerdown", 100, 100, { pointerType: "touch" }),
		);
		window.dispatchEvent(pointer("pointermove", 100, 0));
		item.dispatchEvent(pointer("pointerdown", 100, 100, { button: 2 }));
		window.dispatchEvent(pointer("pointermove", 100, 0));
		expect(scroller.scrollTop).toBe(200);
	});

	it("does not start on controls that drag themselves", () => {
		const input = document.createElement("input");
		const handle = document.createElement("span");
		handle.style.touchAction = "none";
		scroller.append(input, handle);
		for (const el of [input, handle]) {
			el.dispatchEvent(pointer("pointerdown", 100, 100));
			window.dispatchEvent(pointer("pointermove", 100, 0));
			window.dispatchEvent(pointer("pointerup", 100, 0));
		}
		expect(scroller.scrollTop).toBe(200);
	});

	it("does nothing where nothing scrolls", () => {
		const plain = document.createElement("p");
		root.append(plain);
		Object.defineProperty(scroller, "scrollHeight", { value: 100 });
		plain.dispatchEvent(pointer("pointerdown", 100, 100));
		window.dispatchEvent(pointer("pointermove", 100, 0));
		expect(scroller.scrollTop).toBe(200);
	});

	it("stops native picture drags, and stops once removed", () => {
		const drag = new Event("dragstart", { cancelable: true, bubbles: true });
		item.dispatchEvent(drag);
		expect(drag.defaultPrevented).toBe(true);
		remove();
		item.dispatchEvent(pointer("pointerdown", 100, 100));
		window.dispatchEvent(pointer("pointermove", 100, 0));
		expect(scroller.scrollTop).toBe(200);
	});
});
