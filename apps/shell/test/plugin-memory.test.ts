import { logText } from "@skyhold/core";
import { describe, expect, it } from "vitest";
import { configProblems } from "../src/config";
import {
	limitsFor,
	memoryLimits,
	MemoryWatch,
	type MemoryLimits,
} from "../src/plugin-memory";

describe("memory limits (ADR-035)", () => {
	it("takes the manifest's figures, else a share of the limit", () => {
		expect(memoryLimits({ limitMb: 1000, warnMb: 600 }, undefined)).toEqual({
			limitMb: 1000,
			warnMb: 600,
		});
		expect(memoryLimits({ limitMb: 1000 }, undefined)).toEqual({
			limitMb: 1000,
			warnMb: 800,
		});
		expect(memoryLimits({ limitMb: 1000 }, undefined, 50)).toEqual({
			limitMb: 1000,
			warnMb: 500,
		});
		expect(memoryLimits(undefined, undefined)).toBeNull();
	});

	it("lets the administrator override either figure", () => {
		expect(
			memoryLimits({ limitMb: 1000, warnMb: 600 }, { limitMb: 2000 }),
		).toEqual({ limitMb: 2000, warnMb: 600 });
		expect(memoryLimits({ limitMb: 1000 }, { warnMb: 300 })).toEqual({
			limitMb: 1000,
			warnMb: 300,
		});
		// A warning at or above a lowered limit falls back to the share.
		expect(
			memoryLimits({ limitMb: 1000, warnMb: 600 }, { limitMb: 500 }),
		).toEqual({ limitMb: 500, warnMb: 400 });
		expect(memoryLimits(undefined, { limitMb: 256 })).toEqual({
			limitMb: 256,
			warnMb: 205,
		});
	});

	it("finds an instance's limits from config.jsonc and its plugin's manifest", () => {
		const manifests = {
			mealie: {
				ok: true as const,
				version: "1.0.0",
				manifest: {
					apiVersion: { major: 1, minor: 0 },
					memory: { limitMb: 512 },
				},
			},
		};
		const config = {
			pluginMemoryWarnPercent: 90,
			plugins: [
				{ instanceId: "a", plugin: "mealie" },
				{ instanceId: "b", plugin: "mealie", memory: { limitMb: 1024 } },
			],
		};
		expect(limitsFor(config, manifests, "a")).toEqual({
			limitMb: 512,
			warnMb: 461,
		});
		expect(limitsFor(config, manifests, "b")).toEqual({
			limitMb: 1024,
			warnMb: 922,
		});
		expect(limitsFor(config, manifests, "gone")).toBeNull();
	});
});

describe("memory watch", () => {
	function watch(limits: MemoryLimits | null = { warnMb: 400, limitMb: 500 }) {
		let samples: Array<{ instanceId: string; mb: number }> = [];
		let now = 0;
		const events: string[] = [];
		const logs: Array<{ message: string; data: unknown }> = [];
		const w = new MemoryWatch({
			sample: () => samples,
			limits: () => limits,
			warn: (id, m) =>
				events.push(m ? `warn:${id}:${logText([m])}` : `clear:${id}`),
			restart: (id, reason) =>
				events.push(`restart:${id}:${logText([reason])}`),
			log: (_level, message, data) => logs.push({ message, data }),
			now: () => now,
		});
		const at = (mb: number, id = "p") => {
			samples = [{ instanceId: id, mb }];
			w.tick();
		};
		return {
			at,
			events,
			logs,
			gone: () => {
				samples = [];
				w.tick();
			},
			later: (ms: number) => (now += ms),
		};
	}

	it("warns above the warning, once in the log, and clears below 90% of it", () => {
		const w = watch();
		w.at(300);
		w.at(420.4);
		w.at(410);
		w.at(370);
		w.at(350);
		expect(w.events).toEqual([
			"warn:p:Uses 420 MB of memory; it is restarted above 500 MB",
			"warn:p:Uses 410 MB of memory; it is restarted above 500 MB",
			"clear:p",
		]);
		expect(
			w.logs.filter(
				(l) => l.message === "Plugin instance uses a lot of memory",
			),
		).toHaveLength(1);
	});

	it("restarts after two samples above the limit, not after one spike", () => {
		const w = watch();
		w.at(520);
		w.at(450);
		w.at(510);
		expect(w.events.filter((e) => e.startsWith("restart"))).toEqual([]);
		w.at(530);
		expect(w.events.filter((e) => e.startsWith("restart"))).toEqual([
			"restart:p:Used 530 MB of memory, over its 500 MB limit",
		]);
	});

	it("clears a stopped instance's warning, and supervises none without limits", () => {
		const w = watch();
		w.at(450);
		w.gone();
		expect(w.events.at(-1)).toBe("clear:p");
		const none = watch(null);
		none.at(10_000);
		none.at(10_000);
		expect(none.events).toEqual([]);
	});

	it("logs each instance's peak every hour, for setting limits", () => {
		const w = watch(null);
		w.at(120.2, "a");
		w.at(180, "a");
		w.later(60 * 60_000);
		w.at(150, "a");
		expect(w.logs).toEqual([
			{
				message: "Plugin memory peaks this hour (MB)",
				data: { peaks: { a: 180 } },
			},
		]);
	});
});

describe("memory in config.jsonc", () => {
	it("accepts an instance's override and the hub's warning share, and refuses nonsense", () => {
		const plugins = (memory: unknown) => [
			{ instanceId: "a", plugin: "mealie", memory },
		];
		expect(
			configProblems({
				pluginMemoryWarnPercent: 70,
				plugins: plugins({ limitMb: 1024, warnMb: 700 }),
			}),
		).toEqual([]);
		expect(configProblems({ pluginMemoryWarnPercent: 0 })).not.toEqual([]);
		expect(configProblems({ plugins: plugins({ limitMb: 8 }) })).not.toEqual(
			[],
		);
		expect(configProblems({ plugins: plugins({ limit: 512 }) })).not.toEqual(
			[],
		);
	});
});
