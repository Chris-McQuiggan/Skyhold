import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nullPlatform, type PlatformAdapter } from "../src/platform";
import { makeCore, ui } from "./helpers";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

type TestCore = ReturnType<typeof makeCore>;
const chime = (core: TestCore) =>
	core.state.get("notifications.chime")?.seq ?? null;
const seconds = (n: number) => vi.advanceTimersByTimeAsync(n * 1000);
async function ring(core: TestCore, more: object = {}): Promise<string> {
	const r = await core.invoke<{ id: string }>(
		"notify.raise",
		{ key: "doorbell", urgency: "interrupt", title: "Front door", ...more },
		ui,
	);
	return (r as { value: { id: string } }).value.id;
}

/** A platform that can turn the display off, whose sound is an output of its own. */
function display(world: { sound: boolean }): PlatformAdapter {
	return {
		...nullPlatform,
		display: { ...nullPlatform.display, setPower: async () => {} },
		audio: {
			...nullPlatform.audio,
			listSinks: async () =>
				world.sound ? [{ id: "hdmi", name: "Display", isDefault: true }] : [],
		},
	};
}

describe("the chime of an interrupt (design 4.4)", () => {
	it("sounds once as the interrupt is raised, and not for other notifications", async () => {
		const core = makeCore();
		for (const urgency of ["info", "notice", "alarm"])
			await ring(core, { key: urgency, urgency });
		expect(chime(core)).toBeNull();
		await ring(core);
		expect(chime(core)).toBe(1);
		await seconds(5);
		expect(chime(core)).toBeNull();
		core.stop();
	});

	it("does not sound again for the same ring by a second route, but does for a new one", async () => {
		const core = makeCore();
		await ring(core);
		await seconds(5);
		await ring(core, { body: "By the other route" });
		expect(chime(core)).toBeNull();
		await ring(core, { key: "back-door" });
		expect(chime(core)).toBe(2);
		core.stop();
	});

	it("sounds for a ring after the first went unanswered", async () => {
		const core = makeCore();
		const interruptPolicy = {
			pauseMedia: true,
			resumeOnDismiss: true,
			downgradeAfterMs: 120_000,
		};
		await ring(core, { interruptPolicy });
		await seconds(121);
		expect(chime(core)).toBeNull();
		await ring(core, { interruptPolicy });
		expect(chime(core)).toBe(2);
		core.stop();
	});

	it("goes quiet at once when the interrupt is dismissed", async () => {
		const core = makeCore();
		const id = await ring(core);
		await core.invoke("notify.dismiss", { id }, ui);
		expect(chime(core)).toBeNull();
		core.stop();
	});

	it("sounds again when the sound of a display that was off is back", async () => {
		const world = { sound: true };
		const core = makeCore({ platform: display(world) });
		await core.invoke("display.sleep", {}, ui);
		world.sound = false;
		await ring(core);
		expect(chime(core)).toBe(1);
		await seconds(3.5);
		expect(core.state.get("display").power).toBe("on");
		expect(chime(core)).toBe(1);
		world.sound = true;
		await seconds(4);
		expect(chime(core)).toBe(2);
		await seconds(60);
		expect(chime(core)).toBeNull();
		core.stop();
	});

	it("sounds again for a ring just after the display came on", async () => {
		const core = makeCore({ platform: display({ sound: true }) });
		await core.invoke("display.sleep", {}, ui);
		await core.invoke("display.wake", {}, ui);
		await ring(core);
		await seconds(3);
		expect(chime(core)).toBe(2);
		await seconds(5);
		await ring(core, { key: "back-door" });
		await seconds(3);
		expect(chime(core)).toBe(3);
		core.stop();
	});

	it("does not sound again once dismissed, or where only the picture was dimmed", async () => {
		const core = makeCore({ platform: display({ sound: true }) });
		await core.invoke("display.sleep", {}, ui);
		const id = await ring(core);
		await core.invoke("notify.dismiss", { id }, ui);
		await seconds(10);
		expect(chime(core)).toBeNull();
		core.stop();

		const dimmed = makeCore();
		await dimmed.invoke("display.sleep", {}, ui);
		await ring(dimmed);
		await seconds(3);
		expect(chime(dimmed)).toBe(1);
		dimmed.stop();
	});
});
