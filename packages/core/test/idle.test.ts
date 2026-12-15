import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_IDLE_POLICY, displayTimings } from "../src/services/idle";
import { makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

/** "app" while any app is open over the ambient layout. */
const template = (core: ReturnType<typeof makeCore>) =>
	core.widgets.isAmbient() ? "ambient" : "app";
const idle = (core: ReturnType<typeof makeCore>) =>
	core.state.get("presence.idle");
const openRecipe = async (core: ReturnType<typeof makeCore>) =>
	(
		(await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "adult" } },
			ui,
		)) as { value: { widgetId: string } }
	).value.widgetId;

describe("return to the ambient view (design 4.7)", () => {
	it("returns after 2 minutes without touch, then Resume restores the layout and widget", async () => {
		const core = makeCore();
		const id = await openRecipe(core);
		await core.invoke(
			"widget.snapshot",
			{ widgetId: id, snapshot: { step: 3 } },
			ui,
		);
		await vi.advanceTimersByTimeAsync(110_000);
		expect(template(core)).toBe("app");
		await vi.advanceTimersByTimeAsync(15_000);
		expect(template(core)).toBe("ambient");
		expect(core.state.get("layout.resume")).toMatchObject({
			templateId: "ambient",
		});

		await core.invoke("layout.resume", {}, ui);
		expect(template(core)).toBe("app");
		expect(core.widgets.instance(id)).toMatchObject({
			status: "open",
			snapshot: { step: 3 },
			resumed: true,
		});
		expect(core.state.get("layout.resume")).toBeNull();
	});

	it("touch postpones the return", async () => {
		const core = makeCore();
		await openRecipe(core);
		await vi.advanceTimersByTimeAsync(100_000);
		await core.invoke("presence.activity", {}, ui);
		await vi.advanceTimersByTimeAsync(100_000);
		expect(template(core)).toBe("app");
	});

	it("an app opened over MQTT long after the last touch stays for the full period", async () => {
		const core = makeCore();
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		await core.invoke(
			"widget.open",
			{ type: "lists", target: { zone: "shared" } },
			mqtt,
		);
		await vi.advanceTimersByTimeAsync(110_000);
		expect(template(core)).toBe("app");
		await vi.advanceTimersByTimeAsync(15_000);
		expect(template(core)).toBe("ambient");
	});

	it("a layout applied over MQTT long after the last touch stays for the full period", async () => {
		const core = makeCore();
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		await core.invoke("layout.apply", { layoutId: "working" }, mqtt);
		await vi.advanceTimersByTimeAsync(110_000);
		expect(template(core)).toBe("app");
		await vi.advanceTimersByTimeAsync(15_000);
		expect(template(core)).toBe("ambient");
	});

	it("without a presence provider, a hold keeps the view for at most 30 minutes", async () => {
		const core = makeCore();
		const id = await openRecipe(core);
		await core.invoke("widget.hold", { widgetId: id, holds: true }, ui);
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		expect(template(core)).toBe("app");
		expect(idle(core).holding).toEqual({ widgetId: id, reason: "time-limit" });
		await vi.advanceTimersByTimeAsync(21 * 60_000);
		expect(template(core)).toBe("ambient");
	});

	it("with a presence provider, a hold lasts while presence continues", async () => {
		const core = makeCore();
		core.state.set("plugins.providers", { presence: ["ha-1"] });
		const id = await openRecipe(core);
		await core.invoke("widget.hold", { widgetId: id, holds: true }, ui);
		for (let i = 0; i < 12; i++) {
			core.state.set("presence.occupied", true);
			await vi.advanceTimersByTimeAsync(5 * 60_000);
		}
		expect(template(core)).toBe("app");
		expect(idle(core).holding).toMatchObject({ reason: "presence" });
		core.state.set("presence.occupied", false);
		await vi.advanceTimersByTimeAsync(5 * 60_000 + 5_000);
		expect(template(core)).toBe("ambient");
	});

	it("does nothing in the ambient view, and the Resume chip expires", async () => {
		const core = makeCore();
		const applied = vi.fn();
		core.events.on("layout.returned", applied);
		await vi.advanceTimersByTimeAsync(5 * 60_000);
		expect(applied).not.toHaveBeenCalled();
		await openRecipe(core);
		await vi.advanceTimersByTimeAsync(2 * 60_000 + 5_000);
		expect(core.state.get("layout.resume")).not.toBeNull();
		await vi.advanceTimersByTimeAsync(31 * 60_000);
		expect(core.state.get("layout.resume")).toBeNull();
		expect(await core.invoke("layout.resume", {}, ui)).toMatchObject({
			code: "nothing-to-resume",
		});
	});
});

describe("dim and sleep", () => {
	it("without presence, dims a minute before turning off at 20 minutes, and touch wakes it", async () => {
		const core = makeCore();
		await core.invoke("display.brightness", { pct: 80 }, ui);
		await vi.advanceTimersByTimeAsync(18 * 60_000);
		expect(core.state.get("display")).toMatchObject({ brightness: 80 });
		await vi.advanceTimersByTimeAsync(60_000 + 5_000);
		expect(core.state.get("display")).toMatchObject({
			brightness: 30,
			power: "on",
		});
		await vi.advanceTimersByTimeAsync(60_000);
		expect(core.state.get("display")).toMatchObject({ power: "off" });
		await core.invoke("presence.activity", {}, ui);
		expect(core.state.get("display")).toMatchObject({
			power: "on",
			brightness: 80,
		});
	});
});

const withPresence = (core: ReturnType<typeof makeCore>, occupied = true) => {
	core.state.set("plugins.providers", { presence: ["ha-1"] });
	core.state.set("presence.occupied", occupied);
};
const power = (core: ReturnType<typeof makeCore>) =>
	core.state.get("display").power;

describe("display power with presence", () => {
	it("turns off 5 minutes after presence ends, and presence turns it back on", async () => {
		const core = makeCore();
		withPresence(core);
		await vi.advanceTimersByTimeAsync(30 * 60_000);
		expect(power(core)).toBe("on");
		core.state.set("presence.occupied", false);
		await vi.advanceTimersByTimeAsync(4 * 60_000 + 5_000);
		expect(core.state.get("display")).toMatchObject({
			power: "on",
			brightness: 30,
		});
		await vi.advanceTimersByTimeAsync(60_000);
		expect(power(core)).toBe("off");
		expect(idle(core).offAfterMs).toBe(5 * 60_000);
		core.state.set("presence.occupied", true);
		await vi.advanceTimersByTimeAsync(0);
		expect(core.state.get("display")).toMatchObject({
			power: "on",
			brightness: 100,
		});
	});

	it("presence only: touch does not keep it on, but a touch wakes it", async () => {
		const core = makeCore({ idlePolicy: { activity: ["presence"] } });
		withPresence(core, false);
		// Touches before the display dims do not count.
		for (let i = 0; i < 3; i++) {
			await vi.advanceTimersByTimeAsync(60_000);
			await core.invoke("presence.activity", {}, ui);
		}
		await vi.advanceTimersByTimeAsync(2 * 60_000 + 5_000);
		expect(power(core)).toBe("off");
		await core.invoke("presence.activity", {}, ui);
		expect(power(core)).toBe("on");
		await vi.advanceTimersByTimeAsync(4 * 60_000);
		expect(power(core)).toBe("on");
		await vi.advanceTimersByTimeAsync(65_000);
		expect(power(core)).toBe("off");
	});

	it("presence only: never turns off without presence information, and wakes when it is lost", async () => {
		const core = makeCore({ idlePolicy: { activity: ["presence"] } });
		await vi.advanceTimersByTimeAsync(60 * 60_000);
		expect(core.state.get("display")).toMatchObject({
			power: "on",
			brightness: 100,
		});
		withPresence(core, false);
		await vi.advanceTimersByTimeAsync(5 * 60_000 + 5_000);
		expect(power(core)).toBe("off");
		// The provider goes stale: nothing could wake the display any more.
		core.state.set("presence.occupied", undefined);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(power(core)).toBe("on");
	});

	it("touch only: presence neither keeps it on nor wakes it", async () => {
		const core = makeCore({ idlePolicy: { activity: ["touch"] } });
		withPresence(core);
		await vi.advanceTimersByTimeAsync(20 * 60_000 + 5_000);
		expect(power(core)).toBe("off");
		core.state.set("presence.occupied", false);
		core.state.set("presence.occupied", true);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(power(core)).toBe("off");
	});

	it("never turns off when display-off is disabled, but still dims", async () => {
		const core = makeCore({
			idlePolicy: { sleepAfterMs: null, presenceSleepAfterMs: null },
		});
		withPresence(core, false);
		await vi.advanceTimersByTimeAsync(10 * 60_000 + 5_000);
		expect(core.state.get("display")).toMatchObject({
			power: "on",
			brightness: 30,
		});
		await vi.advanceTimersByTimeAsync(60 * 60_000);
		expect(power(core)).toBe("on");
	});

	it("a new policy applies at once and wakes a sleeping display", async () => {
		const core = makeCore();
		withPresence(core, false);
		await vi.advanceTimersByTimeAsync(5 * 60_000 + 5_000);
		expect(power(core)).toBe("off");
		expect(idle(core).wakeGuardMs).toBe(DEFAULT_IDLE_POLICY.wakeGuardMs);
		await core.idle.setPolicy({
			...DEFAULT_IDLE_POLICY,
			presenceSleepAfterMs: 15 * 60_000,
			dimAfterMs: null,
			wakeGuardMs: 4_000,
		});
		expect(power(core)).toBe("on");
		// The renderer applies the wake guard: it reads the period from the idle state.
		expect(idle(core).wakeGuardMs).toBe(4_000);
		await vi.advanceTimersByTimeAsync(14 * 60_000);
		expect(core.state.get("display")).toMatchObject({
			power: "on",
			brightness: 100,
		});
		await vi.advanceTimersByTimeAsync(60_000 + 5_000);
		expect(power(core)).toBe("off");
	});
});

describe("displayTimings", () => {
	it("dims a minute before off, at the earliest half way, and at 10 minutes when it never turns off", () => {
		const t = (policy: Partial<typeof DEFAULT_IDLE_POLICY>, presence = true) =>
			displayTimings({ ...DEFAULT_IDLE_POLICY, ...policy }, presence);
		expect(t({})).toEqual({ dimAfterMs: 4 * 60_000, offAfterMs: 5 * 60_000 });
		expect(t({}, false)).toEqual({
			dimAfterMs: 19 * 60_000,
			offAfterMs: 20 * 60_000,
		});
		expect(t({ presenceSleepAfterMs: 60_000 })).toEqual({
			dimAfterMs: 30_000,
			offAfterMs: 60_000,
		});
		expect(t({ presenceSleepAfterMs: null })).toEqual({
			dimAfterMs: 10 * 60_000,
			offAfterMs: null,
		});
		expect(t({ activity: ["presence"] }, false)).toEqual({
			dimAfterMs: null,
			offAfterMs: null,
		});
		expect(t({ dimAfterMs: null })).toEqual({
			dimAfterMs: null,
			offAfterMs: 5 * 60_000,
		});
	});
});

describe("display woken by a command", () => {
	it("can sleep again after being woken over MQTT", async () => {
		const core = makeCore();
		await vi.advanceTimersByTimeAsync(20 * 60_000 + 5_000);
		expect(core.state.get("display")).toMatchObject({ power: "off" });
		await core.invoke("display.wake", {}, { channel: "mqtt", source: "mqtt" });
		await vi.advanceTimersByTimeAsync(5_000);
		expect(core.state.get("display")).toMatchObject({ power: "on" });
		await core.invoke("presence.activity", {}, ui);
		await vi.advanceTimersByTimeAsync(20 * 60_000 + 5_000);
		expect(core.state.get("display")).toMatchObject({ power: "off" });
	});
});

describe("a playing video (design 4.7)", () => {
	/** A recipe widget standing in for the widget that plays the video. */
	async function watching() {
		const core = makeCore();
		core.state.set("plugins.providers", { presence: ["ha-1"] });
		// The sensor works and sees nobody, as when people watch from beyond its reach.
		core.state.set("presence.occupied", false);
		const id = await openRecipe(core);
		let playing = true;
		core.idle.watching = () => (playing ? id : null);
		return { core, id, stop: () => (playing = false) };
	}

	it("never goes away, and nothing dims or turns off while it plays", async () => {
		const { core, id, stop } = await watching();
		await core.invoke("display.brightness", { pct: 80 }, ui);
		// Two hours with neither touch nor presence.
		await vi.advanceTimersByTimeAsync(2 * 3_600_000);
		expect(template(core)).toBe("app");
		expect(core.state.get("display")).toMatchObject({
			power: "on",
			brightness: 80,
		});
		expect(idle(core).holding).toEqual({ widgetId: id, reason: "playing" });
		// Once it stops, the periods count from then: no return or dimming at once.
		stop();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(template(core)).toBe("app");
		expect(power(core)).toBe("on");
		// The view returns, and the display turns off 5 minutes after (presence counts).
		await vi.advanceTimersByTimeAsync(4 * 60_000 + 10_000);
		expect(template(core)).toBe("ambient");
		expect(power(core)).toBe("off");
	});

	it("wakes a display these rules dimmed or turned off, but not one turned off by a command", async () => {
		const core = makeCore();
		const id = await openRecipe(core);
		let playing = false;
		core.idle.watching = () => (playing ? id : null);
		await vi.advanceTimersByTimeAsync(20 * 60_000 + 5_000);
		expect(power(core)).toBe("off");
		// For example a video started over MQTT, or the doorbell ended and a video resumed.
		playing = true;
		await vi.advanceTimersByTimeAsync(5_000);
		expect(power(core)).toBe("on");
		await core.invoke("display.sleep", {}, ui);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(power(core)).toBe("off");
	});
});

describe("playing media keeps the display on (design 4.7)", () => {
	it("wakes the display as media starts, even after a command, and keeps it on, dimmed, while it plays", async () => {
		const core = makeCore();
		let playing = false;
		core.idle.playing = () => playing;
		await core.invoke("display.sleep", {}, ui);
		await vi.advanceTimersByTimeAsync(10);
		expect(power(core)).toBe("off");
		// For example a book started from Home Assistant while the panel slept.
		playing = true;
		await vi.advanceTimersByTimeAsync(5_000);
		expect(power(core)).toBe("on");
		// Two hours without touch: dimmed, never off, and the view is not held.
		await vi.advanceTimersByTimeAsync(2 * 3_600_000);
		expect(power(core)).toBe("on");
		expect(core.state.get("display")!.brightness).toBe(
			DEFAULT_IDLE_POLICY.dimBrightnessPct,
		);
		expect(idle(core).holding).toBeNull();
		// Once it stops, the off period counts from then.
		playing = false;
		await vi.advanceTimersByTimeAsync(19 * 60_000);
		expect(power(core)).toBe("on");
		await vi.advanceTimersByTimeAsync(2 * 60_000);
		expect(power(core)).toBe("off");
	});

	it("obeys a command to turn the display off while media plays", async () => {
		const core = makeCore();
		core.idle.playing = () => true;
		await vi.advanceTimersByTimeAsync(5_000);
		await core.invoke("display.sleep", {}, ui);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(power(core)).toBe("off");
	});

	it("counts the hub player, a cast, a web app and native video, not the Photos slideshow", async () => {
		const core = makeCore();
		expect(core.idle.playing()).toBe(false);
		await core.invoke("photos.next", {}, ui).catch(() => undefined);
		expect(core.idle.playing()).toBe(false);
		const spies = [
			vi.spyOn(core.hubPlayer, "playing"),
			vi.spyOn(core.cast, "playing"),
			vi.spyOn(core.web, "engagedNow"),
			vi.spyOn(core.video, "playing"),
		];
		for (const spy of spies) {
			spy.mockReturnValue(true);
			expect(core.idle.playing()).toBe(true);
			spy.mockReturnValue(false);
		}
	});
});

describe("an alert turns the display on (design 4.4, check 8.10)", () => {
	it("wakes for a doorbell, a ring again of one showing, and an alarm, but not a notice", async () => {
		vi.useFakeTimers();
		const core = makeCore();
		await core.invoke("display.sleep", {}, ui);
		await vi.advanceTimersByTimeAsync(10);
		expect(power(core)).toBe("off");
		await core.invoke("notify.raise", { urgency: "notice", title: "Post" }, ui);
		await vi.advanceTimersByTimeAsync(10);
		expect(power(core)).toBe("off");
		const bell = {
			urgency: "interrupt",
			title: "Someone at the door",
			key: "doorbell",
		};
		await core.invoke("notify.raise", bell, ui);
		await vi.advanceTimersByTimeAsync(10);
		expect(power(core)).toBe("on");
		// Turned off while the ring still shows, then rung again: the same alert, updated.
		await core.invoke("display.sleep", {}, ui);
		await vi.advanceTimersByTimeAsync(10);
		expect(power(core)).toBe("off");
		expect(await core.invoke("notify.raise", bell, ui)).toMatchObject({
			status: "ok",
			value: { updated: true },
		});
		await vi.advanceTimersByTimeAsync(10);
		expect(power(core)).toBe("on");
		await core.invoke("display.sleep", {}, ui);
		await core.invoke(
			"notify.raise",
			{ urgency: "alarm", title: "Timer done" },
			ui,
		);
		await vi.advanceTimersByTimeAsync(10);
		expect(power(core)).toBe("on");
		core.stop();
	});
});
