import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_NOTIFICATION_POLICY } from "../src/services/notifications";
import { makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const presented = (core: ReturnType<typeof makeCore>) =>
	core.state.get("notifications.presented");
const history = (core: ReturnType<typeof makeCore>) =>
	core.state.get("notifications.history");
const raise = (
	core: ReturnType<typeof makeCore>,
	args: object,
	ctx: object = ui,
) =>
	core.invoke<{ id: string; updated: boolean }>(
		"notify.raise",
		args,
		ctx as typeof ui,
	);

describe("notifications", () => {
	it("self-dismisses info toasts into the history, unseen until the center opens", async () => {
		const core = makeCore();
		await raise(core, { urgency: "info", title: "Washing done" }, mqtt);
		expect(presented(core).toasts).toHaveLength(1);
		vi.advanceTimersByTime(5_000);
		expect(presented(core).toasts).toHaveLength(0);
		expect(history(core)).toMatchObject({
			items: [
				{
					title: "Washing done",
					ended: "expired",
					unattended: true,
					seen: false,
				},
			],
			unseen: 1,
		});
		await core.invoke("notify.seen", {}, ui);
		expect(history(core)).toMatchObject({
			items: [{ title: "Washing done", seen: true }],
			unseen: 0,
		});
	});

	it("never keeps an info toast raised from the screen: it confirms what someone did", async () => {
		const core = makeCore();
		await raise(core, { urgency: "info", title: "Added to the queue" });
		expect(presented(core).toasts[0]).toMatchObject({ channel: "ui" });
		vi.advanceTimersByTime(5_000);
		expect(presented(core).toasts).toHaveLength(0);
		expect(history(core).items).toHaveLength(0);
	});

	it("times notices out after 5 minutes into the history", async () => {
		const core = makeCore();
		await raise(core, { urgency: "notice", title: "Bins tonight" }, mqtt);
		vi.advanceTimersByTime(5 * 60_000 - 1);
		expect(presented(core).notices).toHaveLength(1);
		vi.advanceTimersByTime(1);
		expect(presented(core).notices).toHaveLength(0);
		expect(history(core)).toMatchObject({
			items: [{ title: "Bins tonight", urgency: "notice", ended: "expired" }],
			unseen: 1,
		});
	});

	it("keeps a dismissed notice in the history, without counting it toward the badge", async () => {
		const core = makeCore();
		const r = await raise(core, { urgency: "notice", title: "Bins tonight" });
		await core.invoke(
			"notify.dismiss",
			{ id: (r as { value: { id: string } }).value.id },
			mqtt,
		);
		expect(presented(core).notices).toHaveLength(0);
		expect(history(core)).toMatchObject({
			items: [{ title: "Bins tonight", ended: "dismissed", unattended: false }],
			unseen: 0,
		});
	});

	it("uses the sender's own timeout over the default", async () => {
		const core = makeCore();
		await raise(core, { urgency: "notice", title: "Soon", timeoutMs: 2_000 });
		vi.advanceTimersByTime(2_000);
		expect(presented(core).notices).toHaveLength(0);
	});

	it("applies the administrator's timeouts to notifications raised after the change", async () => {
		const core = makeCore();
		await raise(core, { urgency: "notice", title: "Before" });
		core.notifications.setPolicy({
			defaultTimeoutMs: {
				info: 5_000,
				notice: 60_000,
				alarm: 120_000,
				interrupt: 120_000,
			},
		});
		await raise(core, { urgency: "notice", title: "After" });
		vi.advanceTimersByTime(60_000);
		expect(presented(core).notices.map((n) => n.title)).toEqual(["Before"]);
	});

	it("never times out an urgency the administrator set to null, unless the sender gives a timeout", async () => {
		const core = makeCore();
		core.notifications.setPolicy({
			defaultTimeoutMs: {
				info: 5_000,
				notice: null,
				alarm: 600_000,
				interrupt: null,
			},
		});
		await raise(core, { urgency: "notice", title: "Stays" });
		await raise(core, {
			urgency: "notice",
			title: "Goes",
			timeoutMs: 60_000,
		});
		await raise(core, {
			urgency: "interrupt",
			title: "Doorbell",
			interruptPolicy: {
				pauseMedia: true,
				resumeOnDismiss: true,
				downgradeAfterMs: 120_000,
			},
		});
		vi.advanceTimersByTime(24 * 60 * 60_000);
		expect(presented(core).interrupt).toBeNull();
		expect(
			presented(core)
				.notices.map((n) => n.title)
				.sort(),
		).toEqual(["Doorbell", "Stays"]);
		expect(presented(core).notices.every((n) => n.expiresAt === null)).toBe(
			true,
		);
	});

	it("archives one entry or all of them", async () => {
		const core = makeCore();
		for (const title of ["One", "Two", "Three"])
			await raise(core, { urgency: "info", title }, mqtt);
		vi.advanceTimersByTime(5_000);
		const [first] = history(core).items;
		await core.invoke("notify.archive", { id: first!.id }, ui);
		expect(history(core).items).toHaveLength(2);
		expect(history(core).unseen).toBe(2);
		expect(
			await core.invoke("notify.archive", { id: first!.id }, ui),
		).toMatchObject({ code: "not-found" });
		expect((await core.invoke("notify.archive", {}, mqtt)).status).not.toBe(
			"ok",
		);
		await core.invoke("notify.archive", {}, ui);
		expect(history(core)).toEqual({ items: [], unseen: 0 });
	});

	it("keeps at most the policy's limit, and archives entries past the maximum age", async () => {
		expect(DEFAULT_NOTIFICATION_POLICY).toMatchObject({
			historyLimit: 100,
			historyMaxAgeMs: 7 * 24 * 60 * 60_000,
		});
		const core = makeCore();
		core.notifications.setPolicy({ historyLimit: 2, historyMaxAgeMs: 60_000 });
		for (const title of ["One", "Two", "Three"])
			await raise(core, { urgency: "info", title }, mqtt);
		vi.advanceTimersByTime(5_000);
		expect(history(core).items.map((r) => r.title)).toEqual(["Three", "Two"]);
		vi.advanceTimersByTime(60_000);
		expect(history(core).items).toHaveLength(2);
		vi.advanceTimersByTime(1);
		expect(history(core).items).toHaveLength(0);
	});

	it("restores the saved history and saves each change", async () => {
		const saved = vi.fn();
		const core = makeCore();
		core.notifications.setPersistence(saved);
		core.notifications.restore({
			items: [
				{
					id: "n-old",
					urgency: "notice",
					title: "Parcel",
					source: "mqtt",
					raisedAt: Date.now() - 60_000,
					endedAt: Date.now() - 1_000,
					ended: "expired",
					unattended: true,
					seen: false,
				},
				{ id: "broken" } as never,
			],
		});
		expect(history(core)).toMatchObject({
			items: [{ id: "n-old" }],
			unseen: 1,
		});
		await core.invoke("notify.seen", {}, ui);
		expect(saved).toHaveBeenLastCalledWith({
			items: [expect.objectContaining({ id: "n-old", seen: true })],
		});
	});

	it("updates in place for a repeated key, without a second alert", async () => {
		const core = makeCore();
		const raised = vi.fn();
		core.events.on("notification.raised", raised);
		const allowed = { channel: "mqtt", source: "mqtt:ha" } as const;
		core.notifications.setPolicy({ mqttAlarmAllowlist: ["mqtt:ha"] });
		const doorbell = {
			key: "doorbell",
			urgency: "interrupt",
			title: "Doorbell",
		};
		const first = await raise(core, doorbell, allowed);
		const second = await raise(
			core,
			{ ...doorbell, body: "Front door" },
			allowed,
		);
		expect(second).toMatchObject({ status: "ok", value: { updated: true } });
		expect((first as { value: { id: string } }).value.id).toBe(
			(second as { value: { id: string } }).value.id,
		);
		expect(raised).toHaveBeenCalledOnce();
		expect(presented(core).interrupt).toMatchObject({
			title: "Doorbell",
			body: "Front door",
		});
	});

	it("lets only allowlisted MQTT clients raise alarms and interrupts", async () => {
		const core = makeCore();
		expect(
			await raise(core, { urgency: "alarm", title: "x" }, mqtt),
		).toMatchObject({ code: "not-allowlisted" });
		expect(
			(await raise(core, { urgency: "notice", title: "x" }, mqtt)).status,
		).toBe("ok");
		expect(
			await raise(
				core,
				{ urgency: "notice", title: "x" },
				{ channel: "plugin", source: "plugin:ha", pluginInstanceId: "ha" },
			),
		).toMatchObject({
			reason: "not-granted",
		});
	});

	it("queues interrupts behind the active one and downgrades an unanswered one", async () => {
		const core = makeCore();
		const policy = {
			pauseMedia: true,
			resumeOnDismiss: true,
			downgradeAfterMs: 120_000,
		};
		await raise(core, {
			urgency: "interrupt",
			title: "Doorbell",
			interruptPolicy: policy,
		});
		vi.advanceTimersByTime(1000);
		await raise(core, { urgency: "interrupt", title: "Side gate" });
		expect(presented(core)).toMatchObject({
			interrupt: { title: "Doorbell" },
			interruptsWaiting: 1,
		});
		vi.advanceTimersByTime(119_000);
		expect(presented(core)).toMatchObject({
			interrupt: { title: "Side gate" },
			notices: [{ title: "Doorbell" }],
		});
		expect(presented(core).notices[0]!.downgradedAt).toBeDefined();
	});

	it("ends a downgraded interrupt 10 minutes after the ring, kept as an interrupt", async () => {
		const core = makeCore();
		await raise(core, {
			urgency: "interrupt",
			title: "Doorbell",
			interruptPolicy: {
				pauseMedia: true,
				resumeOnDismiss: true,
				downgradeAfterMs: 120_000,
			},
		});
		vi.advanceTimersByTime(120_000);
		expect(presented(core).notices).toHaveLength(1);
		vi.advanceTimersByTime(8 * 60_000 - 1);
		expect(presented(core).notices).toHaveLength(1);
		vi.advanceTimersByTime(1);
		expect(presented(core).notices).toHaveLength(0);
		expect(history(core)).toMatchObject({
			items: [
				{
					title: "Doorbell",
					urgency: "interrupt",
					ended: "expired",
					downgradedAt: expect.any(Number),
				},
			],
			unseen: 1,
		});
	});

	it("times out an interrupt without a downgrade", async () => {
		const core = makeCore();
		await raise(core, { urgency: "interrupt", title: "Side gate" });
		vi.advanceTimersByTime(10 * 60_000);
		expect(presented(core).interrupt).toBeNull();
		expect(history(core).items[0]).toMatchObject({ ended: "expired" });
	});

	it("runs an action through the registry, then ends the notification", async () => {
		const core = makeCore();
		const t = (await core.invoke("timer.start", { durationMs: 1000 }, ui)) as {
			value: { timerId: string };
		};
		vi.advanceTimersByTime(1000);
		const alarm = presented(core).alarm!;
		expect(alarm).toMatchObject({
			key: `timer:${t.value.timerId}`,
			urgency: "alarm",
		});
		await core.invoke("notify.act", { id: alarm.id, actionId: "stop" }, ui);
		expect(presented(core).alarm).toBeNull();
		expect(core.state.get("timers.items")).toEqual({});
	});

	it("ends a timer's alarm when the timer is dismissed or cancelled elsewhere", async () => {
		const core = makeCore();
		const t = (await core.invoke("timer.start", { durationMs: 1000 }, ui)) as {
			value: { timerId: string };
		};
		vi.advanceTimersByTime(1000);
		expect(presented(core).alarm).not.toBeNull();
		await core.invoke("timer.dismiss", { timerId: t.value.timerId }, mqtt);
		expect(presented(core).alarm).toBeNull();
		// It showed until someone stopped it, so the center has nothing to add.
		expect(history(core)).toEqual({ items: [], unseen: 0 });
	});

	it("never keeps a finished timer in the history, even when its alarm times out", async () => {
		const core = makeCore();
		await core.invoke("timer.start", { durationMs: 1000 }, ui);
		await raise(core, { urgency: "alarm", title: "Freezer open" });
		vi.advanceTimersByTime(11 * 60_000);
		expect(presented(core).alarm).toBeNull();
		expect(history(core).items.map((r) => r.title)).toEqual(["Freezer open"]);
	});

	it("keeps one entry when the bell comes again just after it was dismissed, and separate visits apart", async () => {
		const core = makeCore();
		const bell = { key: "door", urgency: "interrupt", title: "Doorbell" };
		for (const wait of [2_000, 61_000, 0]) {
			await raise(core, bell);
			await core.invoke("notify.dismiss", { key: "door" }, ui);
			vi.advanceTimersByTime(wait);
		}
		expect(history(core).items).toHaveLength(2);
	});

	it("leaves interrupts out of the history when the administrator says so", async () => {
		const core = makeCore({ notificationPolicy: { keepInterrupts: false } });
		await raise(core, {
			key: "door",
			urgency: "interrupt",
			title: "Doorbell",
			interruptPolicy: {
				pauseMedia: true,
				resumeOnDismiss: true,
				downgradeAfterMs: 120_000,
			},
		});
		await raise(core, { urgency: "notice", title: "Bins tonight" });
		vi.advanceTimersByTime(11 * 60_000);
		expect(presented(core).notices).toEqual([]);
		expect(history(core)).toMatchObject({
			items: [{ title: "Bins tonight" }],
			unseen: 1,
		});
	});
});
