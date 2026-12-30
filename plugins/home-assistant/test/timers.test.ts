import { acceptCapabilityData, type TimersState } from "@skyhold/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RegistryEntry } from "../src/entities";
import {
	listOwners,
	TIMER_LIST_FEATURES,
	TimerLists,
	type HaDevice,
	type HaTimer,
	type HaTimerEvent,
} from "../src/timers";

const NOW = Date.parse("2026-12-11T09:00:00Z");
/** Home Assistant's own clock is this far behind. */
const BEHIND_MS = 3_600_000;
const KITCHEN = "timer_list.kitchen";
const ALL = Object.values(TIMER_LIST_FEATURES).reduce((a, b) => a + b, 0) + 48;

beforeEach(() => vi.useFakeTimers({ now: NOW }));
afterEach(() => vi.useRealTimers());

const settle = () => vi.advanceTimersByTimeAsync(0);
const there = (offsetMs = 0) =>
	new Date(Date.now() - BEHIND_MS + offsetMs).toISOString();

/** A timer as Home Assistant gives it. */
const timer = (id: string, more: Partial<HaTimer> = {}): HaTimer => ({
	timer_id: id,
	name: null,
	status: "active",
	created_duration: 300,
	total_duration: 300,
	remaining: 300,
	created_at: there(),
	finishes_at: there((more.remaining ?? 300) * 1000),
	paused_remaining: null,
	ended_at: null,
	...more,
});

const ENTRIES: RegistryEntry[] = [
	{ entity_id: KITCHEN, device_id: "d1", original_name: "Timers" },
	{
		entity_id: "switch.kitchen_ringing",
		device_id: "d1",
		original_name: "Timer ringing",
	},
	{ entity_id: "switch.kitchen_mute", device_id: "d1", original_name: "Mute" },
	{ entity_id: "light.kitchen", device_id: "d1" },
];
const DEVICES: HaDevice[] = [
	{ id: "d1", name: "Satellite 1", name_by_user: "Kitchen satellite" },
];

/** A Home Assistant with these entities, which can be cut off. */
function house(entries = ENTRIES, devices = DEVICES) {
	const state = (s: string, attributes: Record<string, unknown> = {}) => ({
		state: s,
		attributes,
	});
	let states: Record<string, ReturnType<typeof state>> = {
		"light.kitchen": state("on"),
		[KITCHEN]: state("0", {
			friendly_name: "Kitchen satellite Timers",
			supported_features: ALL,
		}),
		"switch.kitchen_ringing": state("off"),
	};
	const followed: Array<{ entity: string; on: (e: HaTimerEvent) => void }> = [];
	const stops: string[] = [];
	const published: TimersState[] = [];
	const h = {
		connected: true,
		refuse: null as unknown,
		answer: undefined as unknown,
		calls: [] as unknown[][],
		logs: [] as unknown[][],
		registries: vi.fn(async () => ({ entries, devices })),
		published,
		stops,
		followed,
		/** What the hub knows now, as the core would take it. */
		now: () => {
			const state = published.at(-1)!;
			expect(acceptCapabilityData("timers", state)).toEqual({
				ok: true,
				data: state,
				dropped: [],
			});
			return state.lists;
		},
		/** Entities as they are now; null takes one away. */
		set(changes: Record<string, [string, Record<string, unknown>?] | null>) {
			states = { ...states };
			for (const [id, change] of Object.entries(changes))
				if (change)
					states[id] = state(change[0], {
						...states[id]?.attributes,
						...change[1],
					});
				else delete states[id];
			lists.states(states);
		},
		/** What the latest subscription hears. */
		says: (event: HaTimerEvent) => followed.at(-1)!.on(event),
		has: (...timers: HaTimer[]) => h.says({ type: "timers", timers }),
		changes: (event_type: string, t: HaTimer) =>
			h.says({ type: "change", event_type, timer: t }),
	};
	const lists = new TimerLists({
		connected: () => h.connected,
		subscribe: async (entity, on) => {
			if (h.refuse !== null) throw h.refuse;
			followed.push({ entity, on });
			return async () => {
				stops.push(entity);
				throw new Error("unknown subscription");
			};
		},
		call: async (...args) => {
			h.calls.push(args);
			if (h.answer instanceof Error || h.refuse !== null)
				throw h.refuse ?? h.answer;
			return h.answer;
		},
		registries: h.registries,
		publish: (s) => published.push(s),
		log: (...args) => h.logs.push(args),
	});
	return { ...h, h, lists };
}

/** One that knows its registries and follows the kitchen's list. */
async function kitchen(entries = ENTRIES, devices = DEVICES) {
	const all = house(entries, devices);
	all.lists.know(entries, devices);
	all.h.set({});
	await settle();
	return all;
}

describe("whose a timer list is", () => {
	it("is its device's, by the name that people gave it, with the switch that stops it ringing", () => {
		expect(listOwners(ENTRIES, DEVICES).get(KITCHEN)).toEqual({
			name: "Kitchen satellite",
			satellite: "d1",
			bell: "switch.kitchen_ringing",
		});
		const [list, bell] = ENTRIES;
		const off = [list!, { ...bell!, disabled_by: "integration" }];
		expect(listOwners(off, [{ id: "d1", name: "Satellite 1" }])).toEqual(
			new Map([[KITCHEN, { name: "Satellite 1", satellite: "d1" }]]),
		);
	});

	it("is known to be kept by a satellite that rings by itself", () => {
		const owner = (device: Partial<HaDevice>) =>
			listOwners(ENTRIES, [{ ...DEVICES[0]!, ...device }]).get(KITCHEN)!;
		const manufacturer = "Open Home Foundation";
		expect(
			owner({ manufacturer, model: "Linux Voice Assistant" }).keepsOwn,
		).toBe(true);
		expect(owner({ manufacturer, model: "Another" }).keepsOwn).toBeUndefined();
	});

	it("is nobody's when it has no device", async () => {
		const { h } = await kitchen([{ entity_id: KITCHEN, original_name: "x" }]);
		h.has();
		expect(h.now()).toEqual([
			{
				id: KITCHEN,
				name: "Kitchen satellite Timers",
				live: true,
				since: expect.any(String),
				timers: [],
			},
		]);
	});
});

describe("following a list", () => {
	it("is there from the beginning, and live once its timers have come", async () => {
		const { h } = await kitchen();
		expect(h.now()).toEqual([
			{
				id: KITCHEN,
				name: "Kitchen satellite",
				live: false,
				since: "none",
				satellite: "d1",
				ringing: false,
				timers: [],
			},
		]);
		h.has(
			timer("a", { name: "Pasta", remaining: 200 }),
			timer("b", {
				status: "paused",
				finishes_at: null,
				paused_remaining: 90.5,
				remaining: 90.5,
				total_duration: 400,
			}),
			timer("c", {
				status: "finished",
				remaining: 0,
				finishes_at: null,
				created_at: there(-600_000),
				ended_at: there(-60_000),
			}),
		);
		// By this computer's clock, whatever Home Assistant's says.
		expect(h.now()[0]).toMatchObject({
			live: true,
			timers: [
				{
					id: "a",
					name: "Pasta",
					state: "running",
					durationMs: 300_000,
					createdAt: NOW,
					endsAt: NOW + 200_000,
				},
				{
					id: "b",
					state: "paused",
					durationMs: 300_000,
					totalMs: 400_000,
					remainingMs: 90_500,
				},
				{
					id: "c",
					state: "finished",
					createdAt: NOW - 600_000,
					endedAt: NOW - 60_000,
				},
			],
		});
	});

	it("follows each change, and says a time only once", async () => {
		const { h } = await kitchen();
		h.has();
		const a = timer("a", { name: "Pasta" });
		h.changes("created", a);
		const endsAt = NOW + 300_000;
		expect(h.now()[0]!.timers).toMatchObject([{ id: "a", endsAt }]);
		await vi.advanceTimersByTimeAsync(10_400);
		const count = h.published.length;
		// A message that took a little longer moves nothing.
		h.changes("unpaused", { ...a, remaining: 290 });
		expect(h.published).toHaveLength(count);
		h.changes("time_changed", {
			...a,
			remaining: 349.6,
			total_duration: 350,
			finishes_at: there(349_600),
		});
		expect(h.now()[0]!.timers).toMatchObject([
			{ endsAt: endsAt + 60_000, totalMs: 350_000 },
		]);
		h.changes("paused", {
			...a,
			status: "paused",
			finishes_at: null,
			paused_remaining: 349.6,
			remaining: 349.6,
		});
		expect(h.now()[0]!.timers).toMatchObject([
			{ state: "paused", remainingMs: 349_600 },
		]);
		expect(h.now()[0]!.timers[0]!.endsAt).toBeUndefined();
		h.changes("cancelled", {
			...a,
			status: "cancelled",
			finishes_at: null,
			remaining: 0,
			ended_at: there(),
		});
		expect(h.now()[0]!.timers).toMatchObject([
			{ state: "cancelled", createdAt: NOW, endedAt: Date.now() },
		]);
		h.changes("removed", { ...a, status: "cancelled", ended_at: there() });
		expect(h.now()[0]!.timers).toEqual([]);
	});

	it("knows the two clocks apart by what has just ended, and not by what is taken off the list", async () => {
		const { h } = await kitchen();
		h.has();
		const over = {
			status: "finished",
			remaining: 0,
			finishes_at: null,
		} as const;
		const paused = {
			status: "paused",
			finishes_at: null,
			paused_remaining: 60,
		} as const;
		h.changes("finished", timer("a", { ...over, ended_at: there() }));
		h.changes("removed", timer("a", { ...over, ended_at: there(-9_000_000) }));
		h.changes("paused", timer("b", { ...paused, created_at: there(-5_000) }));
		expect(h.now()[0]!.timers).toMatchObject([
			{ id: "b", createdAt: NOW - 5_000 },
		]);
	});

	it("leaves out a timer that it cannot use", async () => {
		const { h } = await kitchen();
		h.has(
			timer("a", { created_duration: Number.NaN }),
			timer("b", { status: "melted" as never }),
			timer("c", { status: "paused", paused_remaining: null }),
			timer("d", { created_at: "never" }),
		);
		expect(h.now()[0]!.timers).toMatchObject([{ id: "d", createdAt: NOW }]);
	});

	it("hears whether its satellite rings", async () => {
		const { h } = await kitchen();
		h.has();
		h.set({ "switch.kitchen_ringing": ["on"] });
		expect(h.now()[0]).toMatchObject({ ringing: true });
		h.set({ "switch.kitchen_ringing": ["unavailable"] });
		expect(h.now()[0]!.ringing).toBeUndefined();
	});

	it("says that there is none, and nothing twice", async () => {
		const { h, lists } = house([], []);
		h.set({ [KITCHEN]: null });
		h.set({ "light.kitchen": ["off"] });
		expect(h.published).toEqual([{ version: 1, lists: [] }]);
		lists.stop();
	});

	it("leaves out a list that cannot do what the hub's timers can", async () => {
		const { h } = await kitchen();
		h.set({ [KITCHEN]: ["0", { supported_features: 7 }] });
		expect(h.now()).toEqual([]);
	});
});

describe("a list that goes and comes back", () => {
	it("is as it was last while Home Assistant is away, and has begun anew after that", async () => {
		const { h, lists } = await kitchen();
		h.has(timer("a"));
		const { since } = h.now()[0]!;
		h.connected = false;
		lists.disconnected();
		expect(h.now()[0]).toMatchObject({
			live: false,
			since,
			timers: [{ id: "a" }],
		});
		h.connected = true;
		lists.reconnected();
		await settle();
		expect(h.followed).toHaveLength(2);
		expect(h.now()[0]!.live).toBe(false);
		h.has();
		expect(h.now()[0]).toMatchObject({ live: true, timers: [] });
		expect(h.now()[0]!.since).not.toBe(since);
	});

	it("is followed once Home Assistant has it again, which may take a while", async () => {
		const { h, lists } = await kitchen();
		h.has(timer("a"));
		lists.disconnected();
		h.refuse = { code: "not_found", message: "Timer list entity not found" };
		lists.reconnected();
		await settle();
		h.set({ [KITCHEN]: ["unavailable"] });
		await vi.advanceTimersByTimeAsync(60_000);
		expect(h.followed).toHaveLength(1);
		h.refuse = null;
		h.set({ [KITCHEN]: ["0"] });
		await settle();
		expect(h.followed).toHaveLength(2);
		h.has();
		expect(h.now()[0]).toMatchObject({ live: true, timers: [] });
		expect(h.logs).toEqual([
			[
				"info",
				"A timer list cannot be followed now",
				{ list: KITCHEN, error: "not_found" },
			],
		]);
	});

	it("is tried again when nothing says why it was refused", async () => {
		const { h, lists } = house();
		lists.know(ENTRIES, DEVICES);
		h.refuse = 3;
		h.set({});
		await vi.advanceTimersByTimeAsync(20_000);
		expect(h.logs).toHaveLength(3);
		h.refuse = null;
		await vi.advanceTimersByTimeAsync(10_000);
		expect(h.followed).toHaveLength(1);
	});

	it("does not listen to what it followed before", async () => {
		const { h } = await kitchen();
		h.has(timer("a"));
		const old = h.followed[0]!;
		h.set({ [KITCHEN]: ["unavailable"] });
		expect(h.stops).toEqual([KITCHEN]);
		h.set({ [KITCHEN]: ["0"] });
		await settle();
		h.has(timer("b"));
		old.on({ type: "timers", timers: [] });
		expect(h.now()[0]!.timers).toMatchObject([{ id: "b" }]);
	});

	it("stops one that was left before it was followed", async () => {
		const { h, lists } = house();
		lists.know(ENTRIES, DEVICES);
		h.set({});
		h.set({ [KITCHEN]: null });
		await settle();
		expect(h.stops).toEqual([KITCHEN]);
		expect(h.now()).toEqual([]);
		lists.stop();
	});
});

describe("reading the registries again", () => {
	it("does so once they have changed, and may have changed while it was away", async () => {
		const { h, lists } = await kitchen(ENTRIES.slice(0, 1));
		await vi.advanceTimersByTimeAsync(5_000);
		expect(h.registries).not.toHaveBeenCalled();
		expect(h.now()[0]).not.toHaveProperty("ringing");
		h.registries.mockResolvedValue({
			entries: ENTRIES,
			devices: [{ id: "d1", name: "Galley" }],
		});
		// Each entity of a satellite that is added tells it.
		for (let i = 0; i < 5; i++) {
			lists.changed();
			await vi.advanceTimersByTimeAsync(500);
		}
		expect(h.registries).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(500);
		expect(h.registries).toHaveBeenCalledOnce();
		expect(h.now()).toMatchObject([{ name: "Galley", ringing: false }]);
		lists.disconnected();
		lists.reconnected();
		await vi.advanceTimersByTimeAsync(1_000);
		expect(h.registries).toHaveBeenCalledTimes(2);
	});

	it("does so for a list that it does not know, and not without a list", async () => {
		const { h, lists } = await kitchen();
		const hall = { friendly_name: "Hall Timers", supported_features: ALL };
		h.set({ "timer_list.hall": ["0", hall] });
		await vi.advanceTimersByTimeAsync(1_000);
		expect(h.registries).toHaveBeenCalledOnce();
		// Nobody's list stays that, without being asked about each time.
		h.set({ "timer_list.hall": ["1"] });
		await vi.advanceTimersByTimeAsync(1_000);
		expect(h.registries).toHaveBeenCalledOnce();
		expect(h.now().map((l) => l.name)).toEqual([
			"Kitchen satellite",
			"Hall Timers",
		]);
		h.set({ "timer_list.hall": null, [KITCHEN]: null });
		lists.changed();
		await vi.advanceTimersByTimeAsync(1_000);
		expect(h.registries).toHaveBeenCalledOnce();
	});

	it("goes on with what it knows when they cannot be read", async () => {
		const { h, lists } = await kitchen();
		h.registries.mockRejectedValue(new Error("forbidden"));
		lists.changed();
		await vi.advanceTimersByTimeAsync(1_000);
		expect(h.now()[0]).toMatchObject({ name: "Kitchen satellite" });
		expect(h.logs).toEqual([
			[
				"warn",
				"Cannot tell whose the timer lists are",
				{ error: "Error: forbidden" },
			],
		]);
	});
});

describe("what the hub asks of a list", () => {
	it("is done by Home Assistant's own actions", async () => {
		const { h, lists } = await kitchen();
		h.has();
		const { commands } = lists;
		const list = KITCHEN;
		h.answer = { context: {}, response: { [KITCHEN]: { timer_id: "a" } } };
		const start = commands["timers.start"];
		expect(await start({ list, durationMs: 90_500, name: "Eggs" })).toEqual({
			id: "a",
		});
		await start({ list, durationMs: 60_000 });
		await commands["timers.pause"]({ list, timer: "a" });
		await commands["timers.resume"]({ list, timer: "a" });
		await commands["timers.extend"]({ list, timer: "a", byMs: 60_000 });
		await commands["timers.extend"]({ list, timer: "a", byMs: -1_500 });
		await commands["timers.cancel"]({ list, timer: "a" });
		await commands["timers.silence"]({ list });
		const timer_id = "a";
		expect(h.calls).toEqual([
			[
				"timer_list",
				"create_timer",
				{ name: "Eggs", duration: { seconds: 90.5 } },
				list,
				true,
			],
			["timer_list", "create_timer", { duration: { seconds: 60 } }, list, true],
			["timer_list", "pause_timer", { timer_id }, list, false],
			["timer_list", "unpause_timer", { timer_id }, list, false],
			[
				"timer_list",
				"add_time",
				{ timer_id, duration: { seconds: 60 } },
				list,
				false,
			],
			[
				"timer_list",
				"subtract_time",
				{ timer_id, duration: { seconds: 1.5 } },
				list,
				false,
			],
			["timer_list", "cancel_timer", { timer_id }, list, false],
			["switch", "turn_off", {}, "switch.kitchen_ringing"],
		]);
	});

	it("tells a refusal from no answer, after which the hub looks for itself", async () => {
		const { h, lists } = await kitchen();
		const start = () =>
			lists.commands["timers.start"]({ list: KITCHEN, durationMs: 60_000 });
		// Its timers have not come yet.
		await expect(start()).rejects.toMatchObject({ code: "unavailable" });
		h.has();
		h.refuse = { code: "service_validation_error", message: "No such timer" };
		await expect(start()).rejects.toMatchObject({
			code: "refused",
			message: "No such timer",
		});
		for (const lost of [3, { type: "result", error: { code: 3 } }]) {
			h.refuse = lost;
			await expect(start()).rejects.toMatchObject({ code: "unavailable" });
		}
		h.refuse = null;
		// An entity that went away in that moment answers with nothing.
		for (const nothing of [undefined, { response: {} }, { response: null }]) {
			h.answer = nothing;
			await expect(start()).rejects.toMatchObject({ code: "unavailable" });
		}
	});

	it("cannot stop a satellite ringing that has no switch for it", async () => {
		const { lists } = await kitchen(ENTRIES.slice(0, 1));
		await expect(
			lists.commands["timers.silence"]({ list: KITCHEN }),
		).rejects.toMatchObject({ code: "not-supported" });
	});
});
