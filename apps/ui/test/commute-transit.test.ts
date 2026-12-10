import type { Departure } from "@skyhold/sdk";
import { describe, expect, it } from "vitest";
import { dataCredits } from "../src/dock/credits";
import {
	boardSince,
	dueMinutes,
	upcoming,
} from "../src/widgets/commute/departures";
import { isDisrupted } from "../src/widgets/commute/transit";
import { shownItems } from "../src/widgets/commute/useCommute";

describe("line status", () => {
	it("marks only disruptions: not good service or a normal closure", () => {
		expect(
			(
				[
					"good",
					"part-closure",
					"service-closed",
					"unknown",
					"minor-delays",
				] as const
			).map(isDisrupted),
		).toEqual([false, true, false, true, true]);
	});
});

describe("departures", () => {
	const at = (min: number) => new Date(min * 60_000).toISOString();
	const train = (id: string, rest: Partial<Departure>): Departure => ({
		id,
		destination: "Woking",
		state: "on-time",
		...rest,
	});

	it("drops trains that have gone, but keeps a late one and a delayed one", () => {
		const list = [
			train("gone", { scheduledAt: at(99) }),
			train("late", {
				scheduledAt: at(95),
				expectedAt: at(101),
				state: "expected",
			}),
			train("delayed", { scheduledAt: at(90), state: "delayed" }),
			train("cancelled", {
				scheduledAt: at(98),
				expectedAt: at(120),
				state: "cancelled",
			}),
			train("next", { expectedAt: at(105), state: "predicted" }),
		];
		expect(upcoming(list, 100 * 60_000).map((d) => d.id)).toEqual([
			"late",
			"delayed",
			"next",
		]);
		expect(dueMinutes(list[4]!, 100 * 60_000 + 1000)).toBe(4);
	});
});

describe("a board's age", () => {
	const NOW = 10 * 60_000;
	const of = (
		updatedMin: number | null,
		problem?: "unavailable",
		stale = true,
	) =>
		boardSince(
			{
				item: {
					id: "b",
					name: "B",
					departures: [],
					...(updatedMin === null
						? {}
						: { updatedAt: new Date(updatedMin * 60_000).toISOString() }),
					...(problem ? { problem } : {}),
				},
				staleSince: stale ? NOW : null,
			},
			NOW,
		);

	it("is said when it has a problem or is old, not because another source fails", () => {
		expect(of(9.5)).toBeNull();
		expect(of(9.5, "unavailable")).toBe(9.5 * 60_000);
		expect(of(5)).toBe(5 * 60_000);
		expect(of(5, undefined, false)).toBeNull();
		expect(of(null, "unavailable")).toBeNull();
	});
});

describe("items", () => {
	const entry = (provider: string, ids: string[], stale = false) => ({
		provider,
		data: ids.map((id) => ({ id })),
		stale,
		updatedAt: 5,
	});
	const entries = [
		entry("ha", ["jubilee"]),
		entry("uk", ["jubilee", "dlr"], true),
	];

	it("shows everything, the same line from two sources twice", () => {
		expect(
			shownItems(entries, (i) => i.id, undefined).map((s) => [
				s.key,
				s.staleSince,
			]),
		).toEqual([
			["ha/jubilee", null],
			["uk/jubilee", 5],
			["uk/dlr", 5],
		]);
	});

	it("shows exactly the chosen ones in order, keeping one that is not there", () => {
		const chosen = [
			{ instance: "uk", id: "dlr" },
			{ instance: "gone", id: "x" },
			{ instance: "ha", id: "jubilee" },
		];
		expect(
			shownItems(entries, (i) => i.id, chosen).map((s) => [s.key, !!s.item]),
		).toEqual([
			["uk/dlr", true],
			["gone/x", false],
			["ha/jubilee", true],
		]);
		expect(shownItems(entries, (i) => i.id, [])).toEqual([]);
	});
});

describe("data credits", () => {
	it("lists each credit once, from every provider", () => {
		const data = (attribution: string[]) => ({ data: { attribution } });
		expect(
			dataCredits({
				a: {
					transit: { status: data(["TfL"]), departures: data(["TfL", "NR"]) },
				},
				b: { transit: { status: { data: {} } } },
			}),
		).toEqual(["TfL", "NR"]);
	});
});
