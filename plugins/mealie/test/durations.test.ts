import { describe, expect, it } from "vitest";
import { durationsFromText, findDurations } from "../src/durations";

const offers = (text: string) => durationsFromText(text);
const offer = (text: string) => {
	const found = offers(text);
	return found.length === 1 ? found[0] : null;
};

describe("step durations from text (D2)", () => {
	it.each([
		["Simmer for 10 minutes, stirring now and then.", 600],
		["Bake for 25 mins until golden.", 1500],
		["Rest the dough for 1 hour.", 3600],
		["Roast for 1½ hours.", 5400],
		["Roast for 1.5 hrs.", 5400],
		["Chill for an hour before rolling.", 3600],
		["Leave to stand for half an hour.", 1800],
		["Braise for 1 hour 30 minutes.", 5400],
		["Braise for 1 hr and 15 mins.", 4500],
		["Microwave for 90 seconds.", 90],
		["Cook for **8** minutes.", 480],
		["Prove for 2 1/2 hours.", 9000],
		["Boil for five minutes.", 300],
		["Sear for 2-3 min a side.", 120],
	])("offers %s", (text, seconds) => {
		expect(offer(text)?.seconds).toBe(seconds);
	});

	it("offers the lower bound of a range and keeps the range", () => {
		expect(offer("Bake for 10–12 minutes.")).toEqual({
			seconds: 600,
			upToSeconds: 720,
		});
		expect(offer("Bake for 10 to 12 minutes.")).toEqual({
			seconds: 600,
			upToSeconds: 720,
		});
	});

	it("offers every duration in a step, in order and once each", () => {
		expect(
			offers(
				"Fry the onions for 5 minutes, then add the garlic and cook for 1 minute. Stir for another 5 minutes.",
			).map((d) => d.seconds),
		).toEqual([300, 60]);
	});

	it.each([
		"Mix the flour and butter.",
		"Cut into 2 cm cubes.",
		"Preheat the oven to 200°C, gas mark 6.",
		"Marinate for 48 hours.",
		"Use a 23 cm tin.",
	])("offers nothing for %s", (text) => {
		expect(offer(text)).toBeNull();
	});

	it("finds every duration", () => {
		expect(findDurations("5 minutes then 1 minute")).toHaveLength(2);
	});
});
