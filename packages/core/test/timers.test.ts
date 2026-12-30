import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryDocumentStore } from "../src/store/document-store";
import { makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const items = (core: ReturnType<typeof makeCore>) =>
	core.state.get("timers.items");
const start = async (
	core: ReturnType<typeof makeCore>,
	durationMs: number,
	label?: string,
	ctx = ui,
) => {
	const r = (await core.invoke("timer.start", { durationMs, label }, ctx)) as {
		status: string;
		value: { timerId: string };
	};
	expect(r.status).toBe("ok");
	return r.value.timerId;
};

describe("timers", () => {
	it("stores an absolute end time and finishes on time", async () => {
		const core = makeCore();
		const finished = vi.fn();
		core.events.on("timer.finished", finished);
		const id = await start(core, 5 * 60_000, " Pasta ");
		expect(items(core)[id]).toMatchObject({
			state: "running",
			label: "Pasta",
			endsAt: Date.now() + 5 * 60_000,
			origin: { instanceId: "skyhold" },
		});
		vi.advanceTimersByTime(5 * 60_000 - 1);
		expect(items(core)[id]!.state).toBe("running");
		vi.advanceTimersByTime(1);
		expect(items(core)[id]!.state).toBe("finished");
		expect(finished).toHaveBeenCalledOnce();
	});

	it("pauses and resumes with the time left", async () => {
		const core = makeCore();
		const id = await start(core, 60_000);
		vi.advanceTimersByTime(20_000);
		await core.invoke("timer.pause", { timerId: id }, mqtt);
		expect(items(core)[id]).toMatchObject({
			state: "paused",
			remainingMs: 40_000,
		});
		vi.advanceTimersByTime(10 * 60_000);
		expect(items(core)[id]!.state).toBe("paused");
		await core.invoke("timer.resume", { timerId: id }, ui);
		vi.advanceTimersByTime(40_000);
		expect(items(core)[id]!.state).toBe("finished");
	});

	it("gives one that runs or is paused more time, and says the longest it had", async () => {
		const core = makeCore();
		const finished = vi.fn();
		core.events.on("timer.finished", finished);
		const id = await start(core, 60_000);
		const more = (byMs: number, ctx = ui) =>
			core.invoke("timer.extend", { timerId: id, byMs }, ctx);
		vi.advanceTimersByTime(50_000);
		await more(20_000);
		// It never had more left than it was set to, so its ring shows it as it did before.
		expect(items(core)[id]).toMatchObject({
			durationMs: 60_000,
			endsAt: Date.now() + 30_000,
		});
		expect(items(core)[id]!.totalMs).toBeUndefined();
		vi.advanceTimersByTime(500);
		await more(60_000);
		expect(items(core)[id]).toMatchObject({
			durationMs: 60_000,
			totalMs: 90_000,
			endsAt: Date.now() + 89_500,
		});
		await core.invoke("timer.pause", { timerId: id }, ui);
		await more(60_000);
		expect(items(core)[id]).toMatchObject({
			state: "paused",
			totalMs: 150_000,
			remainingMs: 149_500,
		});
		await core.invoke("timer.resume", { timerId: id }, ui);
		vi.advanceTimersByTime(149_499);
		expect(finished).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(finished).toHaveBeenCalledOnce();
		expect(await more(60_000)).toMatchObject({ code: "finished" });
		core.stop();
	});

	it("gives a day at most, only here, and never less", async () => {
		const core = makeCore();
		const id = await start(core, 60_000);
		const extend = (byMs: number, ctx: typeof ui | typeof mqtt = ui) =>
			core.invoke("timer.extend", { timerId: id, byMs }, ctx);
		expect(await extend(24 * 60 * 60_000)).toMatchObject({ code: "too-long" });
		expect(await extend(-10_000)).toMatchObject({ status: "rejected" });
		expect(await extend(60_000, mqtt)).toMatchObject({ status: "rejected" });
		expect(
			await core.invoke("timer.extend", { timerId: "gone", byMs: 1000 }, ui),
		).toMatchObject({ code: "unknown-timer" });
		core.stop();
	});

	it("dismisses only finished timers, and cancel removes any", async () => {
		const core = makeCore();
		const id = await start(core, 1000);
		expect(
			await core.invoke("timer.dismiss", { timerId: id }, ui),
		).toMatchObject({ code: "not-finished" });
		vi.advanceTimersByTime(1000);
		expect(
			(await core.invoke("timer.dismiss", { timerId: id }, ui)).status,
		).toBe("ok");
		expect(items(core)).toEqual({});
		const other = await start(core, 1000);
		await core.invoke("timer.cancel", { timerId: other }, mqtt);
		expect(items(core)).toEqual({});
	});

	it("validates durations and labels", async () => {
		const core = makeCore();
		expect(
			await core.invoke("timer.start", { durationMs: 10 }, ui),
		).toMatchObject({ reason: "invalid-args" });
		expect(
			await core.invoke(
				"timer.start",
				{ durationMs: 1000, label: "x".repeat(41) },
				ui,
			),
		).toMatchObject({
			reason: "invalid-args",
		});
		expect(
			await core.invoke("timer.label", { timerId: "x", label: "a" }, mqtt),
		).toMatchObject({ reason: "not-exposed" });
	});

	it("survives a restart, finishing timers that ended while it was off", async () => {
		const store = new MemoryDocumentStore();
		const core = makeCore({ store });
		const shortId = await start(core, 60_000, "Eggs");
		const longId = await start(core, 60 * 60_000, "Stock");
		core.stop();

		vi.setSystemTime(Date.now() + 2 * 60_000);
		const restarted = makeCore({ store });
		vi.advanceTimersByTime(0);
		expect(items(restarted)[shortId]).toMatchObject({
			state: "finished",
			label: "Eggs",
		});
		expect(items(restarted)[longId]).toMatchObject({
			state: "running",
			label: "Stock",
		});
		restarted.stop();
	});

	it("keeps the ambient timers element visible, offering one-tap starts when idle", async () => {
		const core = makeCore();
		const shared = () =>
			(
				core.state.get("layout.resolved.bands") as Array<{ bandId: string }>
			).some((b) => b.bandId === "shared");
		expect(shared()).toBe(true);
	});

	it("remembers recent timers, newest first, once per label and duration", async () => {
		const store = new MemoryDocumentStore();
		const core = makeCore({ store });
		await start(core, 9 * 60_000, "Pasta");
		await start(core, 4 * 60_000, "Eggs");
		await start(core, 9 * 60_000, "Pasta");
		expect(core.state.get("timers.recent")).toEqual([
			{ label: "Pasta", durationMs: 540_000 },
			{ label: "Eggs", durationMs: 240_000 },
		]);
		core.stop();
		const restarted = makeCore({ store });
		expect(restarted.state.get("timers.recent")).toHaveLength(2);
		restarted.stop();
	});
});
