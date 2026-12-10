import { describe, expect, it } from "vitest";
import { fitStarters, fitTimers } from "../src/widgets/timersLayout";

describe("timers element layout", () => {
	it("shows two rows and a strip when there is room or the size is unknown", () => {
		const roomy = { prominent: 2, columns: 1, rest: "strip" };
		expect(fitTimers(508, 320, 5, 0)).toEqual(roomy);
		expect(fitTimers(0, 0, 5, 0)).toEqual(roomy);
	});

	it("gives up a row rather than overlap in a short slot", () => {
		expect(fitTimers(508, 208, 5, 0)).toEqual({
			prominent: 1,
			columns: 1,
			rest: "strip",
		});
		expect(fitTimers(508, 208, 2, 0)).toEqual({
			prominent: 2,
			columns: 1,
			rest: "none",
		});
		// Two done timers need the footer for Stop all done.
		expect(fitTimers(508, 208, 2, 2).prominent).toBe(1);
	});

	it("puts two timers side by side in a wide, short slot", () => {
		expect(fitTimers(1032, 208, 5, 0)).toEqual({
			prominent: 2,
			columns: 2,
			rest: "strip",
		});
	});

	it("falls back to one row and +n when there is no room for chips", () => {
		expect(fitTimers(360, 120, 3, 0)).toEqual({
			prominent: 1,
			columns: 1,
			rest: "more",
		});
	});

	it("swipes the starters when they do not all fit", () => {
		expect(fitStarters(508, 320, 6)).toEqual({ title: true, stripRows: 0 });
		expect(fitStarters(508, 208, 6)).toEqual({ title: true, stripRows: 0 });
		expect(fitStarters(508, 208, 9)).toEqual({ title: true, stripRows: 2 });
		expect(fitStarters(360, 120, 7)).toEqual({ title: true, stripRows: 1 });
		expect(fitStarters(360, 90, 7)).toEqual({ title: false, stripRows: 1 });
	});
});
