import { nullPlatform, type CoreOptions } from "@skyhold/core";
import { afterEach, describe, expect, it } from "vitest";
import { mountApp, settle } from "./helpers";

afterEach(() => {
	document.body.innerHTML = "";
});

const ui = { channel: "ui", source: "ui" } as const;
// The kiosk turns the output off itself, so no software overlay darkens the screen.
const platform = {
	...nullPlatform,
	display: { ...nullPlatform.display, setPower: () => Promise.resolve() },
};
const touch = (el: Element, type: string) => {
	const e = new PointerEvent(type, {
		bubbles: true,
		cancelable: true,
		pointerId: 1,
	});
	el.dispatchEvent(e);
	return e;
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function asleep(options: CoreOptions) {
	const app = await mountApp({ platform, ...options });
	await app.core.invoke("display.sleep", {}, ui);
	await settle();
	return app;
}

describe("wake shield", () => {
	it("takes touches while the display is off, wakes it, and still takes them while the panel lights", async () => {
		const { wrapper, core } = await asleep({
			idlePolicy: { wakeGuardMs: 600 },
		});
		expect(core.state.get("display")).toMatchObject({
			power: "off",
			softwareDim: 0,
		});
		const shield = wrapper.get("[data-wake-shield]").element;
		// The waking touch presses nothing under it.
		expect(touch(shield, "pointerdown").defaultPrevented).toBe(true);
		await settle();
		expect(core.state.get("display")).toMatchObject({ power: "on" });

		// The panel may still be dark: touches go on landing on the shield for the guard period.
		expect(wrapper.find("[data-wake-shield]").exists()).toBe(true);
		expect(touch(shield, "pointerup").defaultPrevented).toBe(true);

		await wait(700);
		await settle();
		expect(wrapper.find("[data-wake-shield]").exists()).toBe(false);
		core.stop();
	});

	it("goes as soon as the display is on when the administrator sets no guard", async () => {
		const { wrapper, core } = await asleep({ idlePolicy: { wakeGuardMs: 0 } });
		expect(wrapper.find("[data-wake-shield]").exists()).toBe(true);
		await core.invoke("display.wake", {}, ui);
		await settle();
		expect(wrapper.find("[data-wake-shield]").exists()).toBe(false);
		core.stop();
	});
});
