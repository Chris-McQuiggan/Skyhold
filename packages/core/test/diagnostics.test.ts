import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LogBuffer } from "../src/log";
import { BusyTracker, busy } from "../src/services/busy";
import { Watchdog, type LagWindow } from "../src/services/watchdog";
import { fakeClock, makeCore, mqtt, ui } from "./helpers";

describe("the log level the admin remote chooses (design 9)", () => {
	it("keeps only entries at the chosen level or above", () => {
		const printed: string[] = [];
		const logs = new LogBuffer(
			10,
			() => 0,
			(e) => printed.push(e.level),
		);
		const log = logs.logger("t");
		logs.setMinLevel("warn");
		log.debug("d");
		log.info("i");
		log.warn("w");
		log.error("e");
		expect(logs.list().map((e) => e.level)).toEqual(["warn", "error"]);
		expect(printed).toEqual(["warn", "error"]);
		logs.setMinLevel("debug");
		log.debug("d");
		expect(logs.list().at(-1)?.level).toBe("debug");
		// Anything else is not a level, and changes nothing.
		logs.setMinLevel("loud" as never);
		expect(logs.minLevel()).toBe("debug");
	});

	it("records warnings and above by default, and only the admin remote changes it", async () => {
		vi.useFakeTimers();
		const core = makeCore();
		await vi.advanceTimersByTimeAsync(10);
		expect(core.settings.get().logLevel).toBe("warn");
		expect(core.logs.minLevel()).toBe("warn");
		for (const via of [ui, mqtt])
			expect(
				(await core.invoke("settings.update", { logLevel: "debug" }, via))
					.status,
			).not.toBe("ok");
		core.settings.update({ logLevel: "debug" });
		expect(core.logs.minLevel()).toBe("debug");
		// A saved level that is not one falls back to the default.
		core.settings.restore({ logLevel: "loud" } as never);
		expect(core.settings.get().logLevel).toBe("warn");
		core.stop();
		vi.useRealTimers();
	});
});

describe("what held the core up (design 9)", () => {
	let mono = 0;
	beforeEach(() => {
		mono = 0;
		vi.useFakeTimers();
	});
	afterEach(() => vi.useRealTimers());

	it("keeps slow synchronous work, and lists what ran in a window, longest first", () => {
		const t = new BusyTracker(() => mono, 20);
		const work = (ms: number) => () => {
			mono += ms;
		};
		t.time("quick", work(5));
		t.time("slow", work(300));
		t.time(() => "slower", work(900));
		mono += 5_000;
		t.time("later", work(50));
		expect(t.during(0, 1_300)).toEqual([
			{ at: 305, ms: 900, what: "slower" },
			{ at: 5, ms: 300, what: "slow" },
		]);
		// Work that throws is still timed, and still throws.
		expect(() =>
			t.time("broken", () => {
				mono += 40;
				throw new Error("no");
			}),
		).toThrow("no");
		expect(t.during(mono - 39, mono)[0]?.what).toBe("broken");
	});

	it("counts arrivals in a window, however quick, most first", () => {
		const t = new BusyTracker(() => mono, 20);
		t.note("plugin ha");
		mono = 10;
		t.note("plugin music");
		t.note("plugin ha");
		mono = 2_000;
		t.note("plugin ha");
		expect(t.counted(0, 1_000)).toEqual({ "plugin ha": 2, "plugin music": 1 });
		expect(Object.keys(t.counted(0, 1_000))[0]).toBe("plugin ha");
	});

	it("gives the stall's window and the CPU and GC time used in it", async () => {
		let cpu = 0;
		let gc = 0;
		const windows: LagWindow[] = [];
		const dog = new Watchdog({
			clock: fakeClock(),
			monotonic: () => mono,
			cpuMs: () => cpu,
			gcMs: () => gc,
			onLag: (_ms, w) => windows.push(w),
			onChange: () => {},
		});
		dog.start();
		// Busy for 3 s: about as much CPU time as the stall.
		mono += 4_000;
		cpu += 3_900;
		gc += 2_500;
		await vi.advanceTimersByTimeAsync(1_000);
		// Waiting for 3 s: hardly any.
		mono += 4_000;
		cpu += 40;
		await vi.advanceTimersByTimeAsync(1_000);
		expect(windows).toEqual([
			{ from: 0, to: 4_000, cpuMs: 3_900, gcMs: 2_500 },
			{ from: 4_000, to: 8_000, cpuMs: 40, gcMs: 0 },
		]);
		dog.stop();
	});

	it("logs, at Debug, the events and commands that ran while it was held up", async () => {
		const core = makeCore({ cpuMs: () => 0 });
		core.settings.update({ logLevel: "debug" });
		await vi.advanceTimersByTimeAsync(10);
		// A listener that blocks the event loop.
		// A listener that blocks the event loop for 60 ms (fake time moves performance.now).
		core.events.on("test.slow", () => {
			vi.advanceTimersByTime(60);
		});
		core.events.emit("test.slow", {});
		const recent = busy.during(performance.now() - 1_000, performance.now());
		expect(recent.map((e) => e.what)).toContain("event test.slow");
		core.stop();
	});
});
