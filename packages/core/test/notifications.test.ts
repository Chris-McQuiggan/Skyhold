import { afterEach, describe, expect, it, vi } from "vitest";
import { makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const presented = (core: ReturnType<typeof makeCore>) =>
	core.state.get("notifications.presented");
const missed = (core: ReturnType<typeof makeCore>) =>
	core.state.get("notifications.missed");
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
	it("self-dismisses info toasts into the missed list", async () => {
		const core = makeCore();
		await raise(core, { urgency: "info", title: "Washing done" }, mqtt);
		expect(presented(core).toasts).toHaveLength(1);
		vi.advanceTimersByTime(5_000);
		expect(presented(core).toasts).toHaveLength(0);
		expect(missed(core)).toMatchObject({
			items: [{ title: "Washing done" }],
			unseen: 1,
		});
		await core.invoke("notify.seen", {}, ui);
		expect(missed(core).unseen).toBe(0);
	});

	it("never misses an info toast raised from the screen: it confirms what someone did", async () => {
		const core = makeCore();
		await raise(core, { urgency: "info", title: "Added to the queue" });
		expect(presented(core).toasts[0]).toMatchObject({ channel: "ui" });
		vi.advanceTimersByTime(5_000);
		expect(presented(core).toasts).toHaveLength(0);
		expect(missed(core).items).toHaveLength(0);
	});

	it("keeps notices until dismissed, and a dismissed notice is not missed", async () => {
		const core = makeCore();
		const r = await raise(core, { urgency: "notice", title: "Bins tonight" });
		vi.advanceTimersByTime(60 * 60_000);
		expect(presented(core).notices).toHaveLength(1);
		await core.invoke(
			"notify.dismiss",
			{ id: (r as { value: { id: string } }).value.id },
			mqtt,
		);
		expect(presented(core).notices).toHaveLength(0);
		expect(missed(core).items).toHaveLength(0);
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
		expect(missed(core).items).toHaveLength(0);
	});
});
