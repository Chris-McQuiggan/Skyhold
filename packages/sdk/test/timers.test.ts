import { describe, expect, it } from "vitest";
import {
	acceptCapabilityData,
	checkCapabilityData,
	TIMERS_LIMITS,
	type ListedTimer,
	type TimerList,
	type TimersState,
} from "../src";
import { CAPABILITY_QUERIES } from "../src/queries";

const eggs: ListedTimer = {
	id: "t1",
	name: "Eggs",
	state: "running",
	durationMs: 240_000,
	createdAt: 1_000,
	endsAt: 241_000,
};
const kitchen: TimerList = {
	id: "kitchen",
	name: "Kitchen",
	live: true,
	since: "1",
	satellite: "sat-1",
	keepsOwn: true,
	ringing: false,
	timers: [
		eggs,
		{
			id: "t2",
			state: "paused",
			durationMs: 60_000,
			totalMs: 120_000,
			createdAt: 1_000,
			remainingMs: 90_000,
		},
		{ id: "t3", state: "cancelled", durationMs: 1, createdAt: 1, endedAt: 2 },
	],
};
const of = (...lists: unknown[]) => ({ version: 1, lists });
const withTimers = (...timers: unknown[]) => of({ ...kitchen, timers });

describe("timers", () => {
	it("takes lists as they are, and one that says no more than it must", () => {
		const state: TimersState = { version: 1, lists: [kitchen] };
		expect(acceptCapabilityData("timers", state)).toEqual({
			ok: true,
			data: state,
			dropped: [],
		});
		const bare = { id: "a", name: "A", live: false, since: "x", timers: [] };
		expect(checkCapabilityData("timers", of(bare))).toBeNull();
	});

	it("refuses a timer without the time that it has left, and two of one id", () => {
		const { endsAt: _until, ...endless } = eggs;
		expect(checkCapabilityData("timers", withTimers(endless))).toMatch(
			/a running timer needs the time it has left/,
		);
		expect(
			checkCapabilityData("timers", withTimers({ ...eggs, state: "paused" })),
		).toMatch(/a paused timer needs the time it has left/);
		expect(checkCapabilityData("timers", withTimers(eggs, eggs))).toMatch(
			/timer ids must be unique/,
		);
		expect(checkCapabilityData("timers", of(kitchen, kitchen))).toMatch(
			/list ids must be unique/,
		);
	});

	it("is bounded, and refuses what is not one of its states", () => {
		const many = Array.from(
			{ length: TIMERS_LIMITS.timersPerList + 1 },
			(_, i) => ({
				...eggs,
				id: `t${i}`,
			}),
		);
		expect(checkCapabilityData("timers", withTimers(...many))).toMatch(
			/timers/,
		);
		expect(
			checkCapabilityData("timers", withTimers({ ...eggs, state: "late" })),
		).toMatch(/state/);
		expect(checkCapabilityData("timers", of({ ...kitchen, since: 1 }))).toMatch(
			/since/,
		);
	});

	it("has its lists and timers prefixed, and not its satellites", () => {
		const { mapIds } = CAPABILITY_QUERIES.timers!;
		const mapped = mapIds("state", "", of(kitchen), (id) => `ha/${id}`);
		expect(mapped).toMatchObject({
			lists: [
				{
					id: "ha/kitchen",
					satellite: "sat-1",
					timers: [{ id: "ha/t1" }, { id: "ha/t2" }, { id: "ha/t3" }],
				},
			],
		});
		const params = { list: "kitchen" };
		expect(mapIds("params", "", params, (id) => `ha/${id}`)).toBe(params);
	});
});
