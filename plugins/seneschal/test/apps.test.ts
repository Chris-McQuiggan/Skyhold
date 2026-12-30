import type { VoiceApp } from "@skyhold/sdk";
import { describe, expect, it } from "vitest";
import { appFor, finding, meantBy, namedApps } from "../src/apps";
import { APPS, TUBES, updates } from "./ask";

const app = (id: string, ...names: string[]): VoiceApp => ({
	id,
	type: id,
	names,
});

describe("what the apps are called", () => {
	it("gives each its own names, and one entry to those that share some", () => {
		expect(
			namedApps([
				app("a", "Sam's YouTube", "YouTube", "videos"),
				app("b", "Alex's YouTube", "youtube", "Videos", "You Tube"),
				app("c", "Films", "videos"),
				// The same name twice is still only its own.
				app("d", "Kids TV", "kids tv"),
			]),
		).toEqual([
			{ id: "a", names: ["Sam's YouTube"], apps: ["a"] },
			{ id: "b", names: ["Alex's YouTube", "You Tube"], apps: ["b"] },
			{ id: "c", names: ["Films"], apps: ["c"] },
			{ id: "d", names: ["Kids TV", "kids tv"], apps: ["d"] },
			{ id: "any:YouTube", names: ["YouTube"], apps: ["a", "b"] },
			{ id: "any:videos", names: ["videos"], apps: ["a", "b", "c"] },
		]);
		// One without a name of its own is only one of those.
		expect(namedApps([app("a", "Books"), app("b", "books")])).toEqual([
			{ id: "any:Books", names: ["Books"], apps: ["a", "b"] },
		]);
	});

	it("tells Seneschal of both, also of those that can be searched", () => {
		const { lists } = updates({ apps: [...APPS, ...TUBES] })[
			"lists.update"
		] as { lists: Record<string, { values: unknown[] }> };
		for (const list of ["app", "search_app"])
			expect(lists[list]!.values.slice(-3)).toEqual([
				{ value: "sams", names: ["Sam's YouTube"] },
				{ value: "alexs", names: ["Alex's YouTube"] },
				{ value: "any:YouTube", names: ["YouTube"] },
			]);
	});

	it("knows which are meant by what a request has", () => {
		expect(meantBy("sams", TUBES)).toEqual({
			which: { configured: "sams" },
			name: "Sam's YouTube",
		});
		expect(meantBy("any:YouTube", TUBES)).toEqual({
			which: { among: ["sams", "alexs"] },
			name: "YouTube",
		});
		// The hub says itself that there is none.
		expect(meantBy("gone", TUBES)).toEqual({ which: { configured: "gone" } });
		expect(meantBy("gone")).toEqual({ which: { configured: "gone" } });
	});

	it("finds things where they are what an app is most for", () => {
		const apps = [...APPS, ...TUBES];
		expect(finding("book", apps)).toEqual(["spoken"]);
		expect(finding("music", apps)).toEqual(["tunes"]);
		expect(finding("video", apps)).toEqual(["sams", "alexs"]);
		expect(finding("film", apps)).toEqual([]);
	});

	it("takes the household's own app of a type for the one that shows the same", () => {
		expect(appFor(APPS, "recipes")).toEqual({ id: "cookery", name: "Cookery" });
		const books = { ...app("books", "Sam's books"), type: "listen" };
		const listen = { ...app("listen", "Listen"), sameAs: "books" };
		expect(appFor([listen, books], "listen")).toEqual({
			id: "books",
			name: "Sam's books",
		});
		expect(appFor(undefined, "listen")).toEqual({
			id: "listen",
			name: "listen",
		});
	});
});
