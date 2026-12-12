import { describe, expect, it } from "vitest";
import {
	CAPABILITY_QUERIES,
	checkCapabilityData,
	checkSpokenQuery,
	checkSpokenResult,
	mapSpokenIds,
	mapSpokenRefs,
	type SpokenDetail,
	type SpokenItem,
	type SpokenLibraryState,
	project,
	SPOKEN_RESULT_SPECS,
} from "../src";

const result = (name: keyof typeof SPOKEN_RESULT_SPECS, value: unknown) =>
	project(SPOKEN_RESULT_SPECS[name], value);

const cover = (id: string) => ({
	small: `${id}:small`,
	screen: `${id}:screen`,
	full: `${id}:full`,
});
const book: SpokenItem = {
	id: "b1",
	kind: "audiobook",
	title: "The Hobbit",
	authors: ["J. R. R. Tolkien"],
	narrators: ["Andy Serkis"],
	series: [{ id: "s1", name: "Middle-earth", sequence: "1" }],
	durationSec: 36_000,
	cover: cover("b1"),
	progress: {
		positionSec: 1200,
		finished: false,
		lastListenedAt: "2026-11-26T18:00:00Z",
	},
	playable: true,
};
const episode: SpokenItem = {
	id: "p1/e1",
	kind: "episode",
	title: "Episode 112",
	podcast: { id: "p1", title: "The Kitchen Podcast" },
	publishedAt: "2026-11-25T06:00:00Z",
	durationSec: 1800,
	playable: true,
};
const state: SpokenLibraryState = {
	version: 1,
	owner: "Sam",
	categories: ["audiobook", "author", "series", "podcast"],
	features: { search: true },
	updatedAt: "2026-11-27T10:00:00Z",
};

describe("spoken.library", () => {
	it("checks spoken.resume and what spoken.progress answers", () => {
		const resume = { id: "b1", positionSec: 10, syncedSec: 5, heardAt: 1 };
		expect(checkSpokenQuery("spoken.resume", resume)).toBeNull();
		expect(checkSpokenQuery("spoken.resume", { id: "b1" })).toBe(
			"bad position",
		);
		expect(checkSpokenResult("spoken.resume", { positionSec: 3 })).toBeNull();
		expect(checkSpokenResult("spoken.resume", {})).toBe(
			"/positionSec: missing",
		);
		expect(checkSpokenResult("spoken.progress", {})).toBeNull();
		expect(result("spoken.progress", { syncedSec: -1 })).toEqual({
			ok: true,
			value: {},
			dropped: ["/syncedSec"],
		});
	});

	it("checks spoken.history", () => {
		const entry = { at: "2026-12-01T10:00:00Z", fromSec: 1, toSec: 2 };
		const check = (...entries: unknown[]) =>
			checkSpokenResult("spoken.history", { entries });
		expect(checkSpokenQuery("spoken.history", {})).toBe("needs id");
		expect(check(entry, { ...entry, reason: "jump", here: true })).toBeNull();
		expect(check({ ...entry, at: "never" })).toBe(
			"/entries/0/at: not a valid instant",
		);
		expect(check({ ...entry, fromSec: -1 })).toBe(
			"/entries/0/fromSec: out of range",
		);
		expect(
			result("spoken.history", {
				entries: [{ ...entry, reason: "because", device: 3 }],
			}),
		).toMatchObject({
			ok: true,
			dropped: ["/entries/0/device", "/entries/0/reason"],
		});
		expect(check(...Array(61).fill(entry))).toBe(
			"/entries: more than 60 entries",
		);
	});

	it("is a query capability with checked state", () => {
		expect(CAPABILITY_QUERIES["spoken.library"]?.queries).toContain(
			"spoken.play",
		);
		expect(checkCapabilityData("spoken.library", state)).toBeNull();
		expect(checkCapabilityData("spoken.library", { ...state, owner: 3 })).toBe(
			"/owner: expected text",
		);
		expect(
			checkCapabilityData("spoken.library", {
				...state,
				categories: ["track"],
			}),
		).toBe("/categories/0: not one of the allowed values");
	});

	it("checks query parameters", () => {
		expect(checkSpokenQuery("spoken.list", { kind: "series" })).toBeNull();
		expect(checkSpokenQuery("spoken.list", { kind: "album" })).toBe(
			"needs a kind",
		);
		expect(
			checkSpokenQuery("spoken.list", { kind: "audiobook", sort: "random" }),
		).toBe("bad sort");
		expect(checkSpokenQuery("spoken.search", { text: "  " })).toBe(
			"needs text",
		);
		expect(checkSpokenQuery("spoken.play", { id: "b1", startSec: -1 })).toBe(
			"bad startSec",
		);
		expect(
			checkSpokenQuery("spoken.progress", {
				id: "b1",
				state: "paused",
				positionSec: 12,
			}),
		).toBeNull();
		expect(
			checkSpokenQuery("spoken.progress", {
				id: "b1",
				state: "rewound",
				positionSec: 12,
			}),
		).toBe("bad state");
	});

	it("checks results: items, chapters, tracks", () => {
		expect(
			checkSpokenResult("spoken.home", {
				shelves: [{ kind: "continue", items: [book, episode] }],
			}),
		).toBeNull();
		expect(
			checkSpokenResult("spoken.home", {
				shelves: [{ kind: "favourites", items: [] }],
			}),
		).toBe("/shelves/0/kind: not one of the allowed values");
		const detail: SpokenDetail = {
			...book,
			chapters: [
				{ title: "One", startSec: 0, endSec: 600 },
				{ title: "Two", startSec: 600, endSec: 1200 },
			],
			description: ["A hobbit goes on an adventure."],
		};
		expect(
			checkSpokenResult("spoken.item", { item: detail, children: [] }),
		).toBeNull();
		expect(
			result("spoken.item", {
				item: { ...detail, chapters: [{ title: "x", startSec: 5, endSec: 1 }] },
				children: [],
			}),
		).toMatchObject({ ok: true, dropped: ["/item/chapters"] });
		expect(
			result("spoken.list", {
				items: [{ ...book, progress: { positionSec: 1 } }],
			}),
		).toMatchObject({ ok: true, dropped: ["/items/0/progress"] });
		const play = {
			tracks: [
				{ ref: "t-1", startSec: 0, durationSec: 600 },
				{ ref: "t-2", startSec: 600, durationSec: 600 },
			],
			durationSec: 1200,
			startSec: 300,
			serverPositionSec: 900,
		};
		expect(checkSpokenResult("spoken.play", play)).toBeNull();
		expect(checkSpokenResult("spoken.play", { ...play, tracks: [] })).toBe(
			"the value: needs tracks",
		);
		expect(
			checkSpokenResult("spoken.play", {
				...play,
				tracks: [{ ref: "https://x/y", startSec: 0, durationSec: 1 }],
			}),
		).toBe("/tracks/0/ref: not a valid ref");
		expect(result("spoken.play", { ...play, rate: 3 })).toMatchObject({
			ok: true,
			dropped: ["/rate"],
		});
	});

	it("prefixes ids and maps covers and track refs", () => {
		const prefix = (id: string) => `abs/${id}`;
		expect(
			mapSpokenIds("params", "spoken.item", { id: "abs/b1" }, (id) =>
				id.slice(4),
			),
		).toEqual({ id: "b1" });
		const mapped = mapSpokenIds(
			"result",
			"spoken.home",
			{ shelves: [{ kind: "continue", items: [book, episode] }] },
			prefix,
		) as { shelves: Array<{ items: SpokenItem[] }> };
		const [b, e] = mapped.shelves[0]!.items;
		expect(b!.id).toBe("abs/b1");
		expect(b!.series![0]!.id).toBe("abs/s1");
		expect(e!.id).toBe("abs/p1/e1");
		expect(e!.podcast!.id).toBe("abs/p1");
		const listed = mapSpokenIds(
			"result",
			"spoken.list",
			{ items: [], next: "2" },
			prefix,
		) as { next: string };
		expect(listed.next).toBe("abs/2");

		const url = (ref: string) => `/media/abs/${ref}`;
		const withCovers = mapSpokenRefs(
			"spoken.item",
			{ item: book, children: [episode] },
			url,
		) as { item: SpokenItem };
		expect(withCovers.item.cover!.small).toBe("/media/abs/b1:small");
		const play = mapSpokenRefs(
			"spoken.play",
			{ tracks: [{ ref: "t-1", startSec: 0, durationSec: 1 }] },
			url,
		) as { tracks: Array<{ ref: string }> };
		expect(play.tracks[0]!.ref).toBe("/media/abs/t-1");
	});
});
