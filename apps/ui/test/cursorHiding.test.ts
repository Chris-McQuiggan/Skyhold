import { afterEach, describe, expect, it } from "vitest";
import { installCursorHiding } from "../src/layout/cursorHiding";
import { installPointerQuirks } from "../src/layout/pointerQuirks";

const removers: Array<() => void> = [];
afterEach(() => {
	while (removers.length) removers.pop()!();
	document.body.innerHTML = "";
});

const fire = (
	type: string,
	init: { pointerId: number; pointerType: string; buttons?: number },
) =>
	document.body.dispatchEvent(
		new PointerEvent(type, {
			bubbles: true,
			cancelable: true,
			clientX: 10,
			clientY: 20,
			buttons: 0,
			...init,
		}),
	);
const last = () => document.documentElement.dataset.lastInput;

describe("cursor hiding (pen and touch hide the pointer, a mouse brings it back)", () => {
	it("hides the cursor after pen or touch and shows it for a mouse", () => {
		removers.push(installCursorHiding());
		const style = document.getElementById("sky-cursor-hiding");
		expect(style?.textContent).toContain("cursor: none !important");
		fire("pointerdown", { pointerId: 1, pointerType: "pen", buttons: 1 });
		expect(last()).toBe("pen");
		fire("pointermove", { pointerId: 2, pointerType: "mouse" });
		expect(last()).toBe("mouse");
		fire("pointerdown", { pointerId: 3, pointerType: "touch", buttons: 1 });
		expect(last()).toBe("touch");
	});

	it("ignores a pen that hovers without touching (WSLg's mouse hover)", () => {
		removers.push(installCursorHiding());
		fire("pointermove", { pointerId: 9, pointerType: "mouse" });
		fire("pointermove", { pointerId: 2, pointerType: "pen" });
		expect(last()).toBe("mouse");
	});

	it("does not hide the cursor for WSLg's phantom pen moves of a held mouse", () => {
		removers.push(installPointerQuirks());
		removers.push(installCursorHiding());
		fire("pointerdown", { pointerId: 1, pointerType: "mouse", buttons: 1 });
		fire("pointermove", { pointerId: 2, pointerType: "pen", buttons: 1 });
		expect(last()).toBe("mouse");
	});

	it("removes its style and state when uninstalled", () => {
		const remove = installCursorHiding();
		fire("pointerdown", { pointerId: 1, pointerType: "pen", buttons: 1 });
		remove();
		expect(document.getElementById("sky-cursor-hiding")).toBeNull();
		expect(last()).toBeUndefined();
	});
});
