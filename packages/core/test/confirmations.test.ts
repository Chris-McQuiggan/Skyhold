import { afterEach, describe, expect, it, vi } from "vitest";
import { makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

function coreWithProtected() {
	const core = makeCore();
	const ran = vi.fn();
	core.commands.register<{ door: string }, string>({
		commandId: "test.unlock",
		exposure: ["ui", "mqtt"],
		args: { type: "object", properties: { door: { type: "string" } } },
		requiresLocalConfirmation: (args) => args.door !== "shed",
		handler: (args) => {
			ran(args);
			return "unlocked";
		},
	});
	return { core, ran };
}

describe("local confirmation", () => {
	it("keeps a protected MQTT request pending until approved on the device", async () => {
		const { core, ran } = coreWithProtected();
		const result = await core.invoke("test.unlock", { door: "front" }, mqtt);
		expect(result.status).toBe("pending");
		expect(ran).not.toHaveBeenCalled();
		const requestId = (result as { requestId: string }).requestId;
		expect(core.state.get("notifications.confirmations")).toMatchObject([
			{ requestId, commandId: "test.unlock", source: "mqtt:test-client" },
		]);

		const outcome = core.confirmations.outcome(requestId)!;
		const approved = await core.invoke(
			"confirmation.approve",
			{ requestId },
			ui,
		);
		expect(approved).toEqual({
			status: "ok",
			value: { status: "ok", value: "unlocked" },
		});
		expect(await outcome).toEqual({ status: "ok", value: "unlocked" });
		expect(ran).toHaveBeenCalledOnce();
		expect(core.state.get("notifications.confirmations")).toEqual([]);
	});

	it("does not ask when the policy says the arguments are safe, or for the UI", async () => {
		const { core, ran } = coreWithProtected();
		expect(
			(await core.invoke("test.unlock", { door: "shed" }, mqtt)).status,
		).toBe("ok");
		expect(
			(await core.invoke("test.unlock", { door: "front" }, ui)).status,
		).toBe("ok");
		expect(ran).toHaveBeenCalledTimes(2);
	});

	it("never lets the requesting channel approve", async () => {
		const { core } = coreWithProtected();
		const pending = (await core.invoke(
			"test.unlock",
			{ door: "front" },
			mqtt,
		)) as { requestId: string };
		const attempt = await core.invoke(
			"confirmation.approve",
			{ requestId: pending.requestId },
			mqtt,
		);
		expect(attempt).toMatchObject({
			status: "rejected",
			reason: "not-exposed",
		});
	});

	it("rejection and expiry never run the command", async () => {
		const { core, ran } = coreWithProtected();
		const a = (await core.invoke("test.unlock", { door: "front" }, mqtt)) as {
			requestId: string;
		};
		const b = (await core.invoke("test.unlock", { door: "back" }, mqtt)) as {
			requestId: string;
		};
		const aOutcome = core.confirmations.outcome(a.requestId)!;
		const bOutcome = core.confirmations.outcome(b.requestId)!;
		await core.invoke("confirmation.reject", { requestId: a.requestId }, ui);
		expect(await aOutcome).toMatchObject({ reason: "rejected" });
		vi.advanceTimersByTime(120_001);
		expect(await bOutcome).toMatchObject({ reason: "expired" });
		expect(ran).not.toHaveBeenCalled();
	});

	it("coalesces repeats and bounds the queue per source", async () => {
		const { core } = coreWithProtected();
		const first = await core.invoke("test.unlock", { door: "front" }, mqtt);
		const repeat = await core.invoke("test.unlock", { door: "front" }, mqtt);
		expect(repeat).toEqual(first);
		await core.invoke("test.unlock", { door: "back" }, mqtt);
		await core.invoke("test.unlock", { door: "side" }, mqtt);
		expect(
			await core.invoke("test.unlock", { door: "garage" }, mqtt),
		).toMatchObject({ reason: "rate-limited" });
		expect(
			(
				await core.invoke(
					"test.unlock",
					{ door: "garage" },
					{ channel: "mqtt", source: "mqtt:other" },
				)
			).status,
		).toBe("pending");
	});
});
