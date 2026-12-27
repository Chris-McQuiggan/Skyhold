import { afterEach, describe, expect, it, vi } from "vitest";
import { ringPhase } from "../src/services/alarm-ringer";
import { nullPlatform } from "../src/platform";
import { makeCore, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

type TestCore = ReturnType<typeof makeCore>;
const ringing = (core: TestCore) =>
	core.state.get("notifications.ringing")?.category ?? null;
const power = (core: TestCore) => core.state.get("display").power;
const minutes = (n: number) => vi.advanceTimersByTimeAsync(n * 60_000);
async function finishTimer(core: TestCore): Promise<string> {
	const r = await core.invoke<{ timerId: string }>(
		"timer.start",
		{ durationMs: 1000 },
		ui,
	);
	await vi.advanceTimersByTimeAsync(1000);
	return (r as { value: { timerId: string } }).value.timerId;
}

describe("when alarms ring (ADR-044)", () => {
	it("works out whether an alarm rings from when it started", () => {
		const policy = { ringForMs: 60_000, ringAgainAfterMs: 300_000 };
		const at = (ms: number) => ringPhase(ms, policy);
		expect(at(0)).toEqual({ ringing: true, changesInMs: 60_000 });
		expect(at(60_000)).toEqual({ ringing: false, changesInMs: 300_000 });
		expect(at(360_000)).toEqual({ ringing: true, changesInMs: 60_000 });
		expect(ringPhase(60_000, { ...policy, ringAgainAfterMs: null })).toEqual({
			ringing: false,
			changesInMs: null,
		});
	});

	it("rings a finished timer until dismissed by default, and keeps the display on for it", async () => {
		const core = makeCore();
		const timerId = await finishTimer(core);
		// Nobody in the room, long past the display-off time and the notification's own timeout.
		await minutes(90);
		expect(ringing(core)).toBe("alarms");
		expect(power(core)).toBe("on");
		await core.invoke("timer.dismiss", { timerId }, ui);
		expect(ringing(core)).toBeNull();
		await minutes(25);
		expect(power(core)).toBe("off");
		core.stop();
	});

	it("goes quiet, then wakes the display to ring again", async () => {
		const core = makeCore({
			alarmRingPolicy: { ringForMs: 60_000, ringAgainAfterMs: 30 * 60_000 },
		});
		await finishTimer(core);
		await minutes(1);
		expect(ringing(core)).toBeNull();
		await minutes(29);
		expect(power(core)).toBe("off");
		await minutes(1);
		expect(ringing(core)).toBe("alarms");
		expect(power(core)).toBe("on");
		core.stop();
	});

	it("turns the display back on when a command turns it off while an alarm rings", async () => {
		const core = makeCore();
		await finishTimer(core);
		await core.invoke("display.sleep", {}, ui);
		await vi.advanceTimersByTimeAsync(10);
		expect(power(core)).toBe("on");
		core.stop();
	});

	it("rings a new alarm at once while an older one is quiet, and a timer at the Alarms volume", async () => {
		const core = makeCore({
			alarmRingPolicy: { ringForMs: 60_000, ringAgainAfterMs: null },
		});
		await finishTimer(core);
		await minutes(2);
		expect(ringing(core)).toBeNull();
		await core.invoke(
			"notify.raise",
			{ urgency: "alarm", title: "Freezer open" },
			ui,
		);
		expect(ringing(core)).toBe("notifications");
		await finishTimer(core);
		expect(ringing(core)).toBe("alarms");
		core.stop();
	});

	it("applies a new policy to an alarm already ringing", async () => {
		const core = makeCore();
		await finishTimer(core);
		await minutes(2);
		core.alarmRinger.setPolicy({ ringForMs: 60_000, ringAgainAfterMs: null });
		expect(ringing(core)).toBeNull();
		core.stop();
	});

	it("keeps trying for a display whose sound is slow to come back", async () => {
		const world = { ids: ["hdmi", "usb"], current: "hdmi" };
		const core = makeCore({
			platform: {
				...nullPlatform,
				audio: {
					...nullPlatform.audio,
					listSinks: async () =>
						world.ids.map((id) => ({
							id,
							name: id,
							isDefault: id === world.current,
						})),
					setDefault: async (id) => {
						world.current = id;
					},
				},
			},
		});
		await vi.advanceTimersByTimeAsync(20);
		await core.audioOutput.select("hdmi");
		await core.invoke("display.sleep", {}, ui);
		Object.assign(world, { ids: ["usb"], current: "usb" });
		await finishTimer(core);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(world.current).toBe("usb");
		world.ids = ["hdmi", "usb"];
		await vi.advanceTimersByTimeAsync(3_000);
		expect(world.current).toBe("hdmi");
		core.stop();
	});
});
