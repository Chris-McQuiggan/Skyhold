import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepAlive } from "../src/keepalive";

describe("noticing a server that stopped answering", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it("pings while connected, and calls a connection dead when a ping goes unanswered", async () => {
		let connected = true;
		let answer = true;
		const pings: number[] = [];
		const dead = vi.fn();
		const stop = keepAlive({
			connected: () => connected,
			ping: () => {
				pings.push(Date.now());
				return answer ? Promise.resolve() : new Promise(() => {});
			},
			onDead: dead,
		});
		await vi.advanceTimersByTimeAsync(30_000);
		expect(pings).toHaveLength(1);
		// Refusing is an answer too.
		await vi.advanceTimersByTimeAsync(60_000);
		expect(dead).not.toHaveBeenCalled();
		// Quiet: dead 10 s after the ping, and no second ping piles up meanwhile.
		answer = false;
		await vi.advanceTimersByTimeAsync(30_000);
		expect(dead).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(dead).toHaveBeenCalledTimes(1);
		// While reconnecting it does not ping.
		connected = false;
		const before = pings.length;
		await vi.advanceTimersByTimeAsync(120_000);
		expect(pings).toHaveLength(before);
		stop();
	});
});
