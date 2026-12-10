import { vi } from "vitest";
import { createCore, type Core, type CoreOptions } from "../src/core";
import type { Clock } from "../src/clock";

export const fakeClock = (): Clock => ({
	now: () => Date.now(),
	setTimeout: (fn, ms) => setTimeout(fn, ms),
	clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
});

export function makeCore(options: CoreOptions = {}) {
	if (!vi.isFakeTimers())
		vi.useFakeTimers({ now: new Date("2026-11-21T07:42:00Z") });
	const core = createCore({
		clock: fakeClock(),
		logSink: () => {},
		persistDelayMs: 10,
		...options,
	});
	core.start();
	return core;
}

/** Publish a stand-in for another service's state: a test fills in only what it reads. */
export function fakeState(core: Core, path: string, value: unknown): void {
	core.state.set(path, value);
}

export const ui = { channel: "ui", source: "ui" } as const;
export const mqtt = { channel: "mqtt", source: "mqtt:test-client" } as const;
