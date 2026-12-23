import { describe, expect, it } from "vitest";
import type { Connection } from "../src/connection";
import type { IAsset } from "../src/mapping";
import { createSearch } from "../src/search";

const a = (id: string, over: Partial<IAsset> = {}): IAsset => ({
	id,
	type: "IMAGE",
	width: 4000,
	height: 3000,
	localDateTime: "2026-06-01T12:00:00.000Z",
	...over,
});

/** A fake Immich: GET answers by path, POST answers by path (a function gets the body). */
function fake(answers: {
	get?: Record<string, (q?: Record<string, unknown>) => unknown>;
	post?: Record<string, (body: Record<string, unknown>) => unknown>;
	withPartners?: boolean;
}) {
	const posted: Array<[string, Record<string, unknown>]> = [];
	const got: Array<[string, Record<string, unknown> | undefined]> = [];
	const api = {
		get: async (path: string, q?: Record<string, unknown>) => {
			got.push([path, q]);
			return answers.get![path]!(q);
		},
		post: async (path: string, body: Record<string, unknown>) => {
			posted.push([path, body]);
			return answers.post![path]!(body);
		},
	};
	const conn = {
		call: (_what: string, fn: (api: unknown) => Promise<unknown>) => fn(api),
		now: () => new Date("2026-12-11T09:00:00Z"),
		s: { withPartners: answers.withPartners ?? false },
	} as unknown as Connection;
	return { conn, posted, got };
}
const features =
	(textSearch = true) =>
	() =>
		({ textSearch }) as never;

describe("Immich photo search", () => {
	it("pages a folder, with the folders below it, newest first and filtered", async () => {
		const f = fake({
			get: {
				"/view/folder": (q) =>
					q!.path === "/photos"
						? [
								a("1", { localDateTime: "2026-01-01T00:00:00Z" }),
								a("v", {
									type: "VIDEO",
									localDateTime: "2026-02-01T00:00:00Z",
								}),
								a("hidden", {
									visibility: "hidden",
									localDateTime: "2025-01-01T00:00:00Z",
								}),
							]
						: [
								a("2", {
									localDateTime: "2026-03-01T00:00:00Z",
									isFavorite: true,
								}),
							],
				"/view/folder/unique-paths": () => [
					"/photos",
					"/photos/2026",
					"/other",
				],
			},
		});
		const s = createSearch(f.conn, features());
		const source = { kind: "folder", id: "/photos", recursive: true } as never;
		const first = await s.list({ sources: [source], limit: 2 } as never);
		expect(first.assets.map((x) => x.id)).toEqual(["2", "v"]);
		expect(first).toMatchObject({ total: 4, nextCursor: "2" });
		const rest = await s.list({
			sources: [source],
			limit: 2,
			cursor: "2",
		} as never);
		// A hidden asset counts in the total but is never shown.
		expect(rest.assets.map((x) => x.id)).toEqual(["1"]);
		expect(rest.nextCursor).toBeUndefined();
		const oldest = await s.list({
			sources: [source],
			order: "oldest",
		} as never);
		expect(oldest.assets[0]!.id).toBe("1");
		const images = await s.list({
			sources: [source],
			kinds: ["image"],
			favourite: true,
		} as never);
		expect(images.assets.map((x) => x.id)).toEqual(["2"]);
	});

	it("reads today's memories", async () => {
		const f = fake({
			get: {
				"/memories": () => [
					{ assets: [a("m1")] },
					{ assets: [a("m2", { type: "VIDEO" })] },
				],
			},
		});
		const s = createSearch(f.conn, features());
		const r = await s.list({
			sources: [{ kind: "memories", id: "" }],
			kinds: ["video"],
		} as never);
		expect(r.assets.map((x) => x.id)).toEqual(["m2"]);
		expect(f.got[0]![1]).toEqual({
			for: expect.stringMatching(/^2026-12-1[01]$/),
		});
	});

	it("searches by text when the server can, and by metadata otherwise", async () => {
		const f = fake({
			post: {
				"/search/smart": () => ({
					assets: { items: [a("s1")], nextCursor: "c2", nextPage: null },
				}),
				"/search/metadata": () => ({
					assets: { items: [a("m1")], nextCursor: null, nextPage: null },
				}),
			},
		});
		const smart = await createSearch(f.conn, features(true)).list({
			text: "beach",
			sources: [{ kind: "album", id: "al" }],
			kinds: ["video"],
			from: "2026-01-01",
			to: "2026-02-01",
			personIds: ["p2"],
			tagIds: ["t1"],
			place: { country: "UK", region: "Wales", city: "Cardiff" },
			favourite: true,
		} as never);
		expect(smart).toMatchObject({ nextCursor: "c2" });
		expect(f.posted[0]).toEqual([
			"/search/smart",
			{
				filter: {
					visibility: { eq: "timeline" },
					albumIds: { any: ["al"] },
					personIds: { all: ["p2"] },
					tagIds: { all: ["t1"] },
					isFavorite: { eq: true },
					type: { eq: "VIDEO" },
					takenAt: {
						gte: "2026-01-01T00:00:00.000Z",
						lte: "2026-02-01T23:59:59.999Z",
					},
					country: { eq: "UK" },
					state: { eq: "Wales" },
					city: { eq: "Cardiff" },
				},
				withExif: true,
				query: "beach",
				size: 60,
			},
		]);
		// The next page sends back the cursor Immich gave.
		await createSearch(f.conn, features(true)).list({
			text: "beach",
			cursor: "c2",
		} as never);
		expect(f.posted[1]![1]).toMatchObject({ query: "beach", cursor: "c2" });
		const meta = await createSearch(f.conn, features(false)).list({
			text: "beach",
			sources: [{ kind: "person", id: "p1" }],
			personIds: ["p2"],
			order: "oldest",
		} as never);
		expect(meta).toEqual({
			assets: [expect.objectContaining({ id: "m1" })],
		});
		expect(f.posted[2]![1]).toMatchObject({
			filter: { personIds: { all: ["p1", "p2"] } },
			orderBy: { field: "fileCreatedAt", direction: "asc" },
		});
		expect(f.posted[2]![1]).not.toHaveProperty("cursor");
		await createSearch(f.conn, features()).list({
			sources: [{ kind: "tag", id: "t" }],
			tagIds: ["u"],
			kinds: ["image"],
		} as never);
		expect(f.posted[3]![1]).toMatchObject({
			filter: { tagIds: { all: ["t", "u"] }, type: { eq: "IMAGE" } },
		});
		await createSearch(f.conn, features()).list({
			sources: [{ kind: "favourites", id: "" }],
		} as never);
		expect(f.posted[4]![1]).toMatchObject({
			filter: { isFavorite: { eq: true } },
			orderBy: { direction: "desc" },
		});
		// A person chosen as the source and again in the filter is sent once.
		await createSearch(f.conn, features()).list({
			sources: [{ kind: "person", id: "p1" }],
			personIds: ["p1"],
		} as never);
		expect(f.posted[5]![1]).toMatchObject({
			filter: { personIds: { all: ["p1"] } },
		});
	});

	it("builds a slideshow from every page, sampling a source too large to read", async () => {
		let page = 0;
		const f = fake({
			post: {
				"/search/metadata": () => {
					page++;
					return {
						assets: {
							items: [a(`p${page}a`), a(`p${page}b`)],
							nextCursor: page < 3 ? `after-p${page}` : null,
						},
					};
				},
				"/search/random": () => [a("r1"), a("r2"), a("r3")],
			},
		});
		const s = createSearch(f.conn, features());
		const all = await s.deck({ filter: {} } as never);
		expect(all.items).toHaveLength(6);
		expect(f.posted.map(([, body]) => body.cursor)).toEqual([
			undefined,
			"after-p1",
			"after-p2",
		]);
		expect(all.truncated).toBe(false);
		page = 0;
		const sampled = await s.deck({ filter: {}, limit: 2 } as never);
		expect(sampled).toEqual({
			items: [
				expect.objectContaining({ id: "r1" }),
				expect.objectContaining({ id: "r2" }),
			],
			truncated: true,
		});
	});

	it("samples a large source in batches Immich accepts, stopping when no new photo comes", async () => {
		const page = (n: number) =>
			Array.from({ length: 1000 }, (_, i) => a(`m${n}-${i}`));
		let drawn = 0;
		const sizes: unknown[] = [];
		const f = fake({
			post: {
				"/search/metadata": (body) => ({
					assets: {
						items: page(Number(body.cursor ?? 0)),
						nextCursor: String(Number(body.cursor ?? 0) + 1),
					},
				}),
				"/search/random": (body) => {
					sizes.push(body.size);
					return Array.from({ length: Number(body.size) }, () =>
						a(`r${drawn++}`),
					);
				},
			},
		});
		const s = createSearch(f.conn, features());
		const deck = await s.deck({ filter: {}, limit: 2500 } as never);
		// Immich refuses a `size` over 1000 (HTTP 400).
		expect(sizes).toEqual([1000, 1000, 500]);
		expect(deck.items).toHaveLength(2500);
		expect(deck.truncated).toBe(true);

		// A source that keeps returning the same photos: stop rather than ask forever.
		sizes.length = 0;
		const same = fake({
			post: {
				"/search/metadata": (body) => ({
					assets: {
						items: page(Number(body.cursor ?? 0)),
						nextCursor: String(Number(body.cursor ?? 0) + 1),
					},
				}),
				"/search/random": (body) => {
					sizes.push(body.size);
					return [a("x1"), a("x2")];
				},
			},
		});
		const small = await createSearch(same.conn, features()).deck({
			filter: {},
			limit: 2500,
		} as never);
		expect(sizes).toHaveLength(2);
		expect(small.items.map((i) => i.id)).toEqual(["x1", "x2"]);
	});

	it("combines several sources in a slideshow, folders included", async () => {
		const f = fake({
			get: { "/view/folder": () => [a("f1"), a("shared")] },
			post: {
				"/search/metadata": () => ({
					assets: { items: [a("shared"), a("al1")], nextCursor: null },
				}),
			},
		});
		const r = await createSearch(f.conn, features()).deck({
			filter: {
				sources: [
					{ kind: "folder", id: "/x" },
					{ kind: "album", id: "al" },
				],
			},
		} as never);
		expect(r.items.map((x) => x.id).sort()).toEqual(["al1", "f1", "shared"]);
		expect(r.truncated).toBe(false);
	});

	it("counts photos by month, from buckets or from a folder", async () => {
		const f = fake({
			withPartners: true,
			get: {
				"/timeline/buckets": () => [
					{ timeBucket: "2026-06-01T00:00:00.000Z", count: 4 },
					{ timeBucket: "bad", count: 1 },
				],
				"/view/folder": () => [
					a("1", { localDateTime: "2026-05-02T00:00:00Z" }),
					a("2", { localDateTime: "2026-06-02T00:00:00Z" }),
					a("3", { localDateTime: "2026-06-03T00:00:00Z" }),
				],
			},
		});
		const s = createSearch(f.conn, features());
		expect(
			await s.timeline({
				sources: [{ kind: "album", id: "al" }],
				favourite: true,
			} as never),
		).toEqual({ months: [{ month: "2026-06", count: 4 }] });
		expect(f.got[0]![1]).toEqual({
			visibility: "timeline",
			order: "desc",
			albumId: "al",
			isFavorite: true,
			withPartners: true,
		});
		await s.timeline({ sources: [{ kind: "person", id: "p" }] } as never);
		await s.timeline({ sources: [{ kind: "tag", id: "t" }] } as never);
		expect(f.got[1]![1]).toMatchObject({ personId: "p" });
		expect(f.got[2]![1]).toMatchObject({ tagId: "t" });
		expect(
			await s.timeline({ sources: [{ kind: "folder", id: "/x" }] } as never),
		).toEqual({
			months: [
				{ month: "2026-06", count: 2 },
				{ month: "2026-05", count: 1 },
			],
		});
	});
});
