import { describe, expect, it } from "vitest";
import { bareName, findAsSaid, meantBy, stemOf, wordsOf } from "../src";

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

	it("takes letters by themselves as one word, however they are written", () => {
		for (const name of ["J. R. R. Tolkien", "J.R.R. Tolkien", "JRR tolkien"])
			expect(wordsOf(name), name).toEqual(["jrr", "tolkien"]);
		expect(wordsOf("A. A. Milne")).toEqual(["aa", "milne"]);
		expect(wordsOf("George R. R. Martin")).toEqual(["george", "rr", "martin"]);
		expect(wordsOf("Vitamin C & D")).toEqual(["vitamin", "c", "d"]);
		expect(wordsOf("Plan B: a story")).toEqual(["plan", "b", "story"]);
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

describe("finding what someone said in a service that takes a text as it is written", () => {
	const BOOKS = [
		{ title: "The Time Machine", by: "H. G. Wells" },
		{ title: "The War of the Worlds", by: "H. G. Wells" },
		{ title: "Emma", by: "Jane Austen" },
		{ title: "Emma, a sequel", by: "Jane Austen" },
		{ title: "Catch-22", by: "Joseph Heller" },
	];
	/** The titles found, and what the service was asked for. */
	const find = async (said: string) => {
		const asked: Array<[string, boolean]> = [];
		const found = await findAsSaid(
			said,
			async (text, byWord) => {
				asked.push([text, byWord]);
				return BOOKS.filter(({ title, by }) =>
					[title, by].some((s) => s.toLowerCase().includes(text.toLowerCase())),
				);
			},
			({ title, by }) => `${title} ${by}`,
		);
		return { titles: found.map(({ title }) => title), asked };
	};

	it("takes what the service finds for the words as they are", async () => {
		expect(await find(" jane austen ")).toEqual({
			titles: ["Emma", "Emma, a sequel"],
			asked: [["jane austen", false]],
		});
	});

	it("looks the words up one by one when those find nothing, the longest first", async () => {
		expect(await find("HG Wells")).toEqual({
			titles: ["The Time Machine", "The War of the Worlds"],
			asked: [
				["HG Wells", false],
				["wells", true],
			],
		});
		// The one that is called just that comes first.
		expect((await find("emma by jane austen")).titles).toEqual([
			"Emma",
			"Emma, a sequel",
		]);
		expect((await find("the times machine")).titles).toEqual([
			"The Time Machine",
		]);
		expect((await find("catch 22")).titles).toEqual(["Catch-22"]);
		expect((await find("time machina")).titles).toEqual(["The Time Machine"]);
	});

	it("finds nothing that lacks one of the words, and gives up after a few", async () => {
		expect(await find("the time machine by jane austen")).toEqual({
			titles: [],
			asked: [
				["the time machine by jane austen", false],
				["machine", true],
				["austen", true],
				["time", true],
			],
		});
		// Nothing more to ask for with one word, or with none that tells anything.
		for (const said of ["Ulysses", "h g"])
			expect((await find(said)).asked).toEqual([[said, false]]);
		expect((await find("Emma!")).titles).toEqual(["Emma", "Emma, a sequel"]);
	});
});
