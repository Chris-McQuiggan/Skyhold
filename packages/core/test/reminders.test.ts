import {
	PluginError,
	type ComingReminder,
	type DueReminder,
	type PluginContext,
	type PluginDefinition,
	type RemindersState,
} from "@skyhold/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCore, type CoreOptions } from "../src/core";
import { nullPlatform } from "../src/platform";
import { inProcessLauncher } from "../src/plugins/in-process";
import { MemoryDocumentStore } from "../src/store/document-store";
import { addPlugin, makeCore, ui } from "./helpers";

const NOW = "2027-01-08T18:00:00Z";
beforeEach(() => vi.useFakeTimers({ now: new Date(NOW) }));
afterEach(() => vi.useRealTimers());

const minutes = (n: number) => vi.advanceTimersByTimeAsync(n * 60_000);
const settle = () => vi.advanceTimersByTimeAsync(0);

/** Something that keeps reminders, and says of them what a test says. */
function keeper() {
	let ctx: PluginContext | undefined;
	let said: RemindersState | null = null;
	const asked: unknown[] = [];
	const it = {
		asked,
		/** Why it cannot do what it is asked for. */
		problem: null as string | null,
		plugin: (): PluginDefinition => {
			const take = (commandId: string) => (args: unknown) => {
				asked.push([commandId, args]);
				if (it.problem) throw new PluginError(it.problem, "No");
			};
			return {
				pluginId: "keeper",
				version: "1",
				provides: ["reminders"],
				commands: Object.fromEntries(
					["add", "change", "cancel", "done", "again"].map((name) => [
						`reminders.${name}`,
						take(`reminders.${name}`),
					]),
				),
				start(c) {
					ctx = c;
					if (said) c.publish("reminders", said);
				},
			};
		},
		async says(more: Partial<RemindersState>) {
			said = {
				version: 1,
				changeable: true,
				timeZone: "Europe/London",
				due: [],
				answered: [],
				coming: [],
				rooms: [
					{ id: "kitchen", name: "Kitchen", alarms: true, here: true },
					{ id: "hall", name: "Hall" },
				],
				people: ["Sam"],
				updatedAt: new Date().toISOString(),
				...more,
			};
			ctx!.publish("reminders", said);
			await settle();
		},
		async hasNothing() {
			said = null;
			ctx!.publish("reminders", null);
			await settle();
		},
		health: (status: "ok" | "degraded") => ctx!.health(status),
	};
	return it;
}

const cat: DueReminder = {
	id: "cat",
	text: "Feed the cat",
	at: NOW,
	person: "Sam",
};
const alarm: ComingReminder = {
	id: "wake",
	kind: "alarm",
	at: "2027-01-08T18:01:00Z",
	rooms: ["kitchen"],
};

async function hub(options: CoreOptions = {}) {
	const kept = keeper();
	const core = makeCore({
		pluginLauncher: inProcessLauncher({ keeper: kept.plugin }),
		...options,
	});
	addPlugin(core, "keeper");
	await settle();
	const notices = () => core.state.get("notifications.presented").notices;
	return {
		core,
		kept,
		notices,
		history: () => core.state.get("notifications.history"),
		chime: () => core.state.get("notifications.chime"),
		ask: (command: string, args: object) =>
			core.invoke(`reminders.${command}`, args, ui),
	};
}

describe("a reminder that is due (design 4.4)", () => {
	it("is a notice once, with its time, whom it is for and a chime", async () => {
		const { core, kept, notices, chime } = await hub();
		await kept.says({ due: [cat] });
		expect(notices()).toHaveLength(1);
		expect(notices()[0]).toMatchObject({
			title: "Feed the cat",
			source: "core:reminders",
			reminder: { at: Date.parse(NOW), person: "Sam" },
		});
		expect(notices()[0]!.actions!.map(({ id }) => id)).toEqual([
			"done",
			"again",
		]);
		expect(chime()).toEqual({ seq: 1 });
		await vi.advanceTimersByTimeAsync(5_000);
		await kept.says({ due: [cat], people: [] });
		expect(notices()).toHaveLength(1);
		expect(chime()).toBeNull();
		core.stop();
	});

	it("turns the display on, except in a quiet time or when it was missed", async () => {
		const power: boolean[] = [];
		const { core, kept, chime } = await hub({
			platform: {
				...nullPlatform,
				display: {
					...nullPlatform.display,
					setPower: async (on: boolean) => void power.push(on),
				},
			},
		});
		const off = async () => {
			await core.invoke("display.sleep", {}, ui);
			await settle();
		};
		await off();
		expect(core.state.get("display").power).toBe("off");
		await kept.says({ due: [{ ...cat, quiet: true }] });
		await kept.says({ due: [{ ...cat, id: "old", missed: true }] });
		expect(core.state.get("display").power).toBe("off");
		expect(chime()).toBeNull();
		await kept.says({ due: [{ ...cat, id: "now" }] });
		expect(core.state.get("display").power).toBe("on");
		core.stop();
	});

	it("chimes only where nothing says it aloud, also when that turns out later", async () => {
		const { core, kept, chime } = await hub();
		await kept.says({ due: [{ ...cat, aloud: true }] });
		expect(chime()).toBeNull();
		await kept.says({ due: [cat] });
		expect(chime()).toEqual({ seq: 1 });
		await vi.advanceTimersByTimeAsync(5_000);
		await kept.says({ due: [cat], people: [] });
		expect(chime()).toBeNull();
		core.stop();
	});

	it("goes when it is answered elsewhere, and does not count as missed", async () => {
		const { core, kept, notices, history } = await hub();
		await kept.says({ due: [cat] });
		await kept.says({ answered: ["cat"] });
		expect(notices()).toEqual([]);
		expect(history()).toMatchObject({
			unseen: 0,
			items: [{ ended: "acted", reminder: { person: "Sam" } }],
		});
		expect(kept.asked).toEqual([]);
		core.stop();
	});

	it("is counted in the center when nobody answers, until somebody does", async () => {
		const { core, kept, notices, history } = await hub();
		await kept.says({ due: [cat] });
		await minutes(6);
		expect(notices()).toEqual([]);
		expect(history()).toMatchObject({
			unseen: 1,
			items: [{ ended: "expired" }],
		});
		// Still due, and not shown again.
		await kept.says({ due: [{ ...cat, missed: true }] });
		expect(notices()).toEqual([]);
		await kept.says({ answered: ["cat"] });
		expect(history()).toMatchObject({ unseen: 0, items: [{ ended: "acted" }] });
		core.stop();
	});

	it("is answered by its buttons, and by dismissing it", async () => {
		const { core, kept, notices } = await hub();
		const act = async (actionId: string) => {
			await core.invoke("notify.act", { id: notices()[0]!.id, actionId }, ui);
			await settle();
		};
		await kept.says({ due: [cat] });
		await act("done");
		expect(notices()).toEqual([]);
		await kept.says({ due: [{ ...cat, id: "b" }] });
		await act("again");
		await kept.says({ due: [{ ...cat, id: "c" }] });
		await core.invoke("notify.dismiss", { id: notices()[0]!.id }, ui);
		await settle();
		expect(kept.asked).toEqual([
			["reminders.done", { reminder: "cat" }],
			["reminders.again", { reminder: "b", minutes: 10 }],
			["reminders.done", { reminder: "c" }],
		]);
		core.stop();
	});

	it("stays when the provider cannot take the answer", async () => {
		const { core, kept, notices } = await hub();
		await kept.says({ due: [cat] });
		kept.problem = "unavailable";
		const { id } = notices()[0]!;
		expect(
			await core.invoke("notify.act", { id, actionId: "done" }, ui),
		).toMatchObject({ value: { status: "failed", code: "unavailable" } });
		expect(notices()).toHaveLength(1);
		core.stop();
	});

	it("only shows where it may not be answered", async () => {
		const { core, kept, notices, ask } = await hub();
		await kept.says({ due: [cat], changeable: false });
		expect(notices()[0]!.actions).toBeUndefined();
		await core.invoke("notify.dismiss", { id: notices()[0]!.id }, ui);
		await settle();
		expect(await ask("done", { reminder: "keeper/cat" })).toMatchObject({
			code: "not-allowed",
		});
		expect(kept.asked).toEqual([]);
		core.stop();
	});

	it("goes with everything else of them when they are kept off the hub", async () => {
		const { core, kept, notices, history } = await hub();
		await kept.says({ due: [cat] });
		await kept.hasNothing();
		expect(notices()).toEqual([]);
		expect(history()).toMatchObject({
			unseen: 1,
			items: [{ ended: "expired" }],
		});
		expect(core.state.get("plugins.capabilities.reminders")).toBeUndefined();
		expect(core.state.get("plugins.providers")).toEqual({});
		core.stop();
	});

	it("comes back after a restart only if its notice was still there", async () => {
		const store = new MemoryDocumentStore();
		const first = await hub({ store });
		await first.kept.says({ due: [cat] });
		await minutes(6);
		await first.kept.says({ due: [cat, { ...cat, id: "bins" }] });
		first.core.stop();
		const second = await hub({ store });
		await second.kept.says({ due: [cat, { ...cat, id: "bins" }] });
		expect(second.notices().map(({ key }) => key)).toEqual([
			"reminder:keeper/bins",
		]);
		second.core.stop();
	});
});

describe("changing alarms and reminders (ADR-051)", () => {
	const at = "2027-01-09T07:00";

	it("asks the provider, by its own ids", async () => {
		const { core, kept, ask } = await hub();
		await kept.says({ coming: [alarm] });
		await ask("add", {
			kind: "reminder",
			text: "  Take the   bins out ",
			at,
			days: ["monday"],
			rooms: ["keeper/hall"],
			person: "Sam",
		});
		await ask("add", { kind: "alarm", at, rooms: [], text: " " });
		await ask("change", {
			reminder: "keeper/wake",
			every: true,
			at,
			rooms: [],
		});
		await ask("cancel", { reminder: "keeper/wake", every: false });
		expect(kept.asked).toEqual([
			[
				"reminders.add",
				{
					kind: "reminder",
					text: "Take the bins out",
					at,
					days: ["monday"],
					rooms: ["hall"],
					person: "Sam",
				},
			],
			["reminders.add", { kind: "alarm", at, rooms: [] }],
			["reminders.change", { reminder: "wake", every: true, at, rooms: [] }],
			["reminders.cancel", { reminder: "wake", every: false }],
		]);
		core.stop();
	});

	it("says why it cannot be done", async () => {
		const { core, kept, ask } = await hub();
		const add = { kind: "alarm", at, rooms: [] };
		// A request for later is only made by voice.
		expect(await ask("add", { ...add, kind: "request" })).toMatchObject({
			status: "rejected",
		});
		expect(await ask("add", add)).toMatchObject({ code: "unavailable" });
		await kept.says({});
		kept.problem = "past";
		expect(await ask("add", add)).toMatchObject({ code: "past" });
		kept.problem = "something-else";
		expect(await ask("add", add)).toMatchObject({ code: "unavailable" });
		expect(
			await ask("add", { ...add, rooms: ["keeper/hall", "other/hall"] }),
		).toMatchObject({ code: "mixed-providers" });
		expect(await ask("add", { ...add, at: "seven" })).toMatchObject({
			status: "rejected",
		});
		core.stop();
	});
});

describe("the timers that are alarms", () => {
	const start = async (
		core: ReturnType<typeof createCore>,
		durationMs: number,
		label?: string,
	) => {
		const r = await core.invoke<string | { timerId: string }>(
			"timer.start",
			{ durationMs, ...(label ? { label } : {}) },
			ui,
		);
		const { value } = r as { value: string | { timerId: string } };
		return typeof value === "string" ? value : value.timerId;
	};

	it("end when an alarm is, and stay alarms while they ring and when snoozed", async () => {
		const { core, kept } = await hub();
		const alarms = () => core.state.get("timers.alarms");
		await kept.says({ coming: [alarm] });
		const pasta = await start(core, 10 * 60_000, "pasta");
		expect(alarms()).toEqual([]);
		const rings = await start(core, 60_000, "alarm");
		expect(alarms()).toEqual([rings]);
		await minutes(1);
		await kept.says({ coming: [] });
		expect(core.state.get("timers.items")[rings]!.state).toBe("finished");
		expect(alarms()).toEqual([rings]);
		await core.invoke("timer.dismiss", { timerId: rings }, ui);
		expect(alarms()).toEqual([]);
		const snoozed = await start(core, 10 * 60_000, "alarm");
		expect(alarms()).toEqual([snoozed]);
		expect(core.state.get("timers.items")[pasta]).toBeDefined();
		core.stop();
	});

	it("are not another timer that ends just then", async () => {
		const { core, kept } = await hub();
		await kept.says({ coming: [{ ...alarm, text: "School" }] });
		await start(core, 60_000, "pasta");
		expect(core.state.get("timers.alarms")).toEqual([]);
		core.stop();
	});
});
