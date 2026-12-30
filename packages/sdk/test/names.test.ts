import { describe, expect, it } from "vitest";
import { bareName, meantBy, stemOf, wordsOf } from "../src";

const RECIPES = [
	"Beef Lasagne",
	"Vegetable Lasagne",
	"Chicken & Leek Pie",
	"Apple Pies",
	"Crème brûlée (easy)",
	"Lemon Cheesecake",
	"Shepherd's Pie",
	"Tomato Soup",
	"Tomato and Basil Soup",
	"Pierogi",
	"Chocolate Chip Cookies",
];
const found = (said: string, names = RECIPES) =>
	meantBy(said, names, (name) => name);

describe("the words of a name", () => {
	it("leaves out case, accents, punctuation and small words", () => {
		expect(wordsOf("The Crème-Brûlée (easy)")).toEqual([
			"creme",
			"brulee",
			"easy",
		]);
		expect(wordsOf("Chicken & Leek Pie")).toEqual(["chicken", "leek", "pie"]);
		expect(wordsOf("Shepherd’s pie")).toEqual(["shepherds", "pie"]);
		expect(wordsOf("Süße Grüße, smørrebrød")).toEqual([
			"susse",
			"grusse",
			"smorrebrod",
		]);
	});

	it("keeps small words when there are no others", () => {
		expect(wordsOf("The The")).toEqual(["the", "the"]);
		expect(wordsOf(" … ")).toEqual([]);
	});
});

describe("a name without the small word before it", () => {
	it.each([
		[" a pie ", "pie"],
		["The Apple Pie", "Apple Pie"],
		["some of my soup", "of my soup"],
		["my the best soup", "best soup"],
		["another pie", "another pie"],
		["Anzac biscuits", "Anzac biscuits"],
		["the", "the"],
	])("%s: %s", (said, name) => {
		expect(bareName(said)).toBe(name);
	});
});

describe("what a word begins with, whether it is one or several", () => {
	it.each([
		["leeks", "leek"],
		["eggs", "egg"],
		["tomatoes", "tomato"],
		["berries", "berr"],
		["berry", "berr"],
		["cookie", "cook"],
		["cookies", "cook"],
		["pies", "pie"],
		["quiches", "quich"],
		["leaves", "lea"],
		["leaf", "lea"],
		// Not of several, or too short to be cut.
		["hummus", "hummus"],
		["brie", "brie"],
		["soy", "soy"],
		["gas", "gas"],
	])("%s: %s", (word, stem) => {
		expect(stemOf(word)).toBe(stem);
		expect(word.startsWith(stem)).toBe(true);
	});
});

describe("what someone means by a name", () => {
	it("is what is called just that, before what only has the words in its name", () => {
		expect(found("tomato soup")).toEqual(["Tomato Soup"]);
		expect(found("soup")).toEqual(["Tomato Soup", "Tomato and Basil Soup"]);
		expect(found("the beef lasagne")).toEqual(["Beef Lasagne"]);
	});

	it("makes no difference between one and several, and none of small words", () => {
		expect(found("apple pie")).toEqual(["Apple Pies"]);
		expect(found("chicken and leeks pie")).toEqual(["Chicken & Leek Pie"]);
		expect(found("shepherds pie")).toEqual(["Shepherd's Pie"]);
		expect(found("chocolate chip cookie")).toEqual(["Chocolate Chip Cookies"]);
	});

	it("takes whole words, so that a pie is no pierogi", () => {
		expect(found("pie")).toEqual([
			"Chicken & Leek Pie",
			"Apple Pies",
			"Shepherd's Pie",
		]);
	});

	it("takes two words for one, on either side", () => {
		expect(found("cheese cake")).toEqual(["Lemon Cheesecake"]);
		expect(found("lemon cheese cake")).toEqual(["Lemon Cheesecake"]);
		expect(found("meatballs", ["Swedish Meat Balls"])).toEqual([
			"Swedish Meat Balls",
		]);
	});

	it("takes a word that is spelled much alike only when none is the same", () => {
		expect(found("lasagna")).toEqual(["Beef Lasagne", "Vegetable Lasagne"]);
		expect(found("beef lasagna")).toEqual(["Beef Lasagne"]);
		expect(found("creme brule")).toEqual(["Crème brûlée (easy)"]);
		expect(found("chilli", ["Chili", "Chilli con carne"])).toEqual([
			"Chilli con carne",
		]);
		expect(found("spaghetti bolognaise", ["Spaghetti Bolognese"])).toHaveLength(
			1,
		);
		expect(found("leak and potato soup", ["Leek & Potato Soup"])).toHaveLength(
			1,
		);
	});

	it("does not take short or other words for one another", () => {
		expect(found("beans", ["Beef stew"])).toEqual([]);
		expect(found("beet", ["Beef stew"])).toEqual([]);
		expect(found("toast", ["Roast potatoes"])).toEqual([]);
		expect(found("chickpea", ["Chicken pie"])).toEqual([]);
		expect(found("vegetable curry")).toEqual([]);
		expect(found("")).toEqual([]);
	});
});
