import { describe, expect, it } from "vitest";
import { filter, keyExpiry, supported } from "../src/api";
import { chaptersOf, paragraphs, parseCoverRef } from "../src/mapping";
import { parseSettings } from "../src/settings";
import { expiringKey } from "./fake-abs";

describe("Audiobookshelf helpers", () => {
	it("checks the minimum version, 2.37.1", () => {
		expect(supported("2.37.1")).toBe(true);
		expect(supported("2.38.0")).toBe(true);
		expect(supported("3.0.0")).toBe(true);
		expect(supported("2.37.0")).toBe(false);
		expect(supported("dev")).toBe(false);
		expect(supported(undefined)).toBe(false);
	});

	it("reads a key's expiry without checking it, and none from a key without one", () => {
		const at = Date.parse("2027-03-12T00:00:00Z");
		expect(keyExpiry(expiringKey(at))).toBe(at);
		expect(keyExpiry("not-a-jwt")).toBeNull();
		expect(keyExpiry("a.%%%.c")).toBeNull();
	});

	it("encodes library filters as the server's own client does", () => {
		expect(filter("progress", "finished")).toBe("progress.ZmluaXNoZWQ=");
	});

	it("reduces HTML descriptions to plain paragraphs", () => {
		expect(
			paragraphs(
				'<p>One &amp; <a href="x">two</a></p><script>bad()</script><p>Three<br>four &#233;</p>',
			),
		).toEqual(["One & two", "Three\nfour é"]);
		expect(paragraphs(null)).toEqual([]);
		expect(
			paragraphs(
				// A malformed tag is an element named `scr<script` (as in a browser), not a script.
				"<scr<script>ipt>x</script>ipt>Story<style>p{}</style><ul><li>a</li><li>b &lt;c&gt;</li></ul>",
			),
		).toEqual(["ipt>xipt>Story", "a", "b <c>"]);
		expect(paragraphs("<script>bad()</script>Fine")).toEqual(["Fine"]);
		expect(paragraphs("x".repeat(30_000))[0]!.length).toBe(20_000);
	});

	it("keeps sane chapters in order, within the item", () => {
		expect(
			chaptersOf(
				[
					{ start: 600, end: 1300, title: "Two" },
					{ start: 0, end: 600, title: "One" },
					{ start: 10, end: 5, title: "Bad" },
				],
				1200,
			),
		).toEqual([
			{ title: "One", startSec: 0, endSec: 600 },
			{ title: "Two", startSec: 600, endSec: 1200 },
		]);
	});

	it("only accepts its own cover refs", () => {
		expect(parseCoverRef("book-1:screen")).toEqual({
			itemId: "book-1",
			size: "screen",
		});
		expect(parseCoverRef("book-1:huge")).toBeNull();
		expect(parseCoverRef("a-0123")).toBeNull();
	});

	it("parses settings with defaults and bounds", () => {
		expect(parseSettings({ url: "https://books.example.lan/abs/" })).toEqual({
			url: "https://books.example.lan/abs",
			widgetName: "Audiobooks",
			child: false,
			defaultRate: 1,
			coverCacheMb: 200,
			refreshMinutes: 15,
			queryTimeoutSec: 8,
			deviceName: "Skyhold",
		});
		expect(
			parseSettings({
				url: "http://x.test",
				defaultRate: 1.33,
				queryTimeoutSec: 30,
			}),
		).toMatchObject({ defaultRate: 1.35, queryTimeoutSec: 9 });
		expect(() => parseSettings({ url: "ftp://x" })).toThrow(/url/);
	});
});
