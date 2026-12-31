import { describe, expect, it } from "vitest";
import {
	acceptCapabilityData,
	mapRemindersIds,
	type RemindersState,
} from "../src";

const state: RemindersState = {
	version: 1,
	changeable: true,
	timeZone: "Europe/London",
	due: [{ id: "d1", text: "Feed the cat", at: "2027-01-08T18:00:00Z" }],
	answered: ["d0"],
	coming: [
		{
			id: "c1",
			kind: "alarm",
			at: "2027-01-09T07:00:00+00:00",
			rooms: ["kitchen"],
			repeats: true,
			days: ["monday", "friday"],
		},
	],
	rooms: [{ id: "kitchen", name: "Kitchen", alarms: true, here: true }],
	people: ["Sam"],
	updatedAt: "2027-01-08T18:00:01Z",
};

describe("reminders schema", () => {
	it("takes alarms and reminders as they are", () => {
		expect(acceptCapabilityData("reminders", state)).toEqual({
			ok: true,
			data: state,
			dropped: [],
		});
	});

	it("refuses two of the same id, and a time that is none", () => {
		const of = (more: Partial<RemindersState>) =>
			acceptCapabilityData("reminders", { ...state, ...more }).ok;
		expect(of({ due: [state.due[0]!, state.due[0]!] })).toBe(false);
		expect(of({ coming: [{ ...state.coming[0]!, at: "at seven" }] })).toBe(
			false,
		);
	});

	it("has reminders and rooms prefixed, wherever they are named", () => {
		const mapped = mapRemindersIds(
			"state",
			"",
			state,
			(id) => `p/${id}`,
		) as RemindersState;
		expect(mapped.due[0]!.id).toBe("p/d1");
		expect(mapped.answered).toEqual(["p/d0"]);
		expect(mapped.coming[0]).toMatchObject({
			id: "p/c1",
			rooms: ["p/kitchen"],
		});
		expect(mapped.rooms[0]!.id).toBe("p/kitchen");
		expect(mapRemindersIds("params", "", state, (id) => id)).toBe(state);
	});
});
