import { describe, expect, it } from "vitest";
import { parseMarkdown, readAloud, withoutTags } from "../src";

describe("limited Markdown", () => {
	it("parses emphasis and lists, with links and HTML as their text", () => {
		expect(
			parseMarkdown("Mix **well**.\n\n- one\n- [two](http://x)\n<b>x</b>"),
		).toEqual([
			{
				kind: "p",
				inline: [
					{ text: "Mix " },
					{ text: "well", strong: true },
					{ text: "." },
				],
			},
			{ kind: "ul", items: [[{ text: "one" }], [{ text: "two" }]] },
			{ kind: "p", inline: [{ text: "x" }] },
		]);
	});

	it("keeps a heading apart from the text after it", () => {
		expect(parseMarkdown("## Filling\nFry the _onions_.\n#")).toEqual([
			{ kind: "p", inline: [{ text: "Filling" }] },
			{
				kind: "p",
				inline: [
					{ text: "Fry the " },
					{ text: "onions", em: true },
					{ text: "." },
				],
			},
		]);
	});

	it("reduces HTML as it is told to", () => {
		expect(parseMarkdown("a <b>c</b>", (html) => html.toUpperCase())).toEqual([
			{ kind: "p", inline: [{ text: "A <B>C</B>" }] },
		]);
	});
});

describe("text read aloud", () => {
	it("is one line, with a pause where a line ended", () => {
		expect(
			readAloud("**Heat** the oil.\nAdd the onions\n\nStir   now and then"),
		).toBe("Heat the oil. Add the onions. Stir now and then.");
	});

	it("runs a list together after what leads on to it", () => {
		expect(
			readAloud(
				"Mix together,\n\n- 200g flour\n- 2 eggs\n- a pinch of salt\n\nThen rest",
			),
		).toBe("Mix together: 200g flour, 2 eggs, a pinch of salt. Then rest.");
		expect(readAloud("You need:\n1. a bowl\n2. a whisk")).toBe(
			"You need: a bowl, a whisk.",
		);
	});

	it("reads list items that are sentences as sentences", () => {
		expect(
			readAloud("1. Chop the leeks. Wash them.\n2. Fry them in butter"),
		).toBe("Chop the leeks. Wash them. Fry them in butter.");
		expect(readAloud("- Season well\n- Keep warm")).toBe(
			"Season well. Keep warm.",
		);
		expect(readAloud("- Salt\n- Pepper")).toBe("Salt, Pepper.");
	});

	it("has nothing to say of nothing", () => {
		expect(readAloud("")).toBe("");
		expect(readAloud("<br>\n\n---\n\n- <i></i>\n- *")).toBe("");
	});
});

describe("text without its tags", () => {
	it("is the text of HTML, with what a page would run or hide left out", () => {
		expect(withoutTags("Bake<br>until <b title='a > b'>golden</b>")).toBe(
			"Bake until golden",
		);
		expect(withoutTags("<script>if (a<b) bad()</script >Fine")).toBe("Fine");
		expect(withoutTags("<STYLE>p > b {}</sTyLe>Fine<!-- > no -->!")).toBe(
			"Fine!",
		);
		expect(withoutTags("<template><b>t</b></template>a < b")).toBe("a < b");
	});

	it("never puts out a tag that its parts make", () => {
		expect(withoutTags("<scr<script>x</script>ipt>alert(1)</script>")).toBe(
			"xipt>alert(1)",
		);
		expect(withoutTags("&lt;b&gt;")).toBe("<b>");
	});

	it("leaves out a tag or comment without an end, as a browser does", () => {
		expect(withoutTags("Stir <b")).toBe("Stir ");
		expect(withoutTags('Stir <a title="x>y')).toBe("Stir ");
		expect(withoutTags("Stir <!-- and")).toBe("Stir ");
		expect(withoutTags("Stir <script>x")).toBe("Stir ");
	});

	it("knows characters by name and by number", () => {
		expect(
			withoutTags(
				"180&deg;C, 1&frac12; cr&egrave;me &amp; salt &#233;&#xE9; &nope; A&B;",
			),
		).toBe("180°C, 1½ crème & salt éé &nope; A&B;");
		expect(withoutTags("&#0;&#xD800;&#x110000;x")).toBe("x");
		expect(withoutTags("salt & pepper")).toBe("salt & pepper");
	});
});
