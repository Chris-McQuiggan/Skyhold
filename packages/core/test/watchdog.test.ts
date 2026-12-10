import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLEAR_MS, Watchdog } from "../src/services/watchdog";
import { fakeClock } from "./helpers";

describe("event-loop watchdog (design 9)", () => {
	let mono = 0;
	const tick = async (lag = 0) => {
		mono += 1_000 + lag;
		await vi.advanceTimersByTimeAsync(1_000);
	};
	beforeEach(() => {
		mono = 0;
		vi.useFakeTimers();
	});
	afterEach(() => vi.useRealTimers());

	it("reports repeated lag once, and that it is over after a quiet while", async () => {
		const lags: number[] = [];
		const changes: boolean[] = [];
		const dog = new Watchdog({
			clock: fakeClock(),
			monotonic: () => mono,
			onLag: (ms) => lags.push(ms),
			onChange: (slow) => changes.push(slow),
		});
		dog.start();
		await tick();
		await tick(900);
		expect(lags).toEqual([]);
		await tick(1_500);
		await tick(2_000);
		expect(changes).toEqual([]);
		await tick(3_000);
		await tick(3_000);
		expect(lags).toEqual([1_500, 2_000, 3_000, 3_000]);
		expect(changes).toEqual([true]);
		for (let i = 0; i < CLEAR_MS / 1_000 - 1; i++) await tick();
		expect(changes).toEqual([true]);
		await tick();
		expect(changes).toEqual([true, false]);
		dog.stop();
		await tick(5_000);
		expect(lags).toHaveLength(4);
	});

	it("does not add up lag spread over a long time", async () => {
		const changes: boolean[] = [];
		const dog = new Watchdog({
			clock: fakeClock(),
			monotonic: () => mono,
			onLag: () => {},
			onChange: (slow) => changes.push(slow),
		});
		dog.start();
		for (let i = 0; i < 5; i++) {
			await tick(1_500);
			mono += 0;
			for (let j = 0; j < 40; j++) await tick();
		}
		expect(changes).toEqual([]);
		dog.stop();
	});
});
