import {
	createCore,
	inProcessLauncher,
	type Core,
	type SlideshowState,
} from "@skyhold/core";
import type { PhotoDetail, PhotosState } from "@skyhold/sdk";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createImmichPlugin } from "../src/plugin";
import {
	BASE,
	fakeImmich,
	fixtures,
	KEY,
	type FakeImmich,
} from "./fake-immich";

let cleanup: Array<() => void> = [];
afterEach(() => {
	cleanup.forEach((f) => f());
	cleanup = [];
});
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const ui = { channel: "ui", source: "ui" } as const;

async function start(
	options: { key?: string; fake?: FakeImmich; dataDir?: string } = {},
) {
	const fake = options.fake ?? fakeImmich();
	const core = createCore({
		logSink: () => {},
		pluginLauncher: inProcessLauncher(
			{
				immich: () =>
					createImmichPlugin({
						fetch: fake.fetch,
						setInterval: () => 0,
						clearInterval: () => {},
						cache: !!options.dataDir,
					}),
			},
			{ media: true },
		),
	});
	core.start();
	core.plugins.add({
		instanceId: "immich",
		pluginId: "immich",
		entry: "in-process",
		settings: { url: BASE },
		credentials: { apiKey: options.key ?? KEY },
		grants: [],
		dataDir: options.dataDir ?? "",
	});
	cleanup.push(() => core.stop());
	await settle();
	return { core, fake };
}

const photos = (core: Core) =>
	(core.state.get("plugins.capabilities.photos") as { data: PhotosState }).data;
const id = (n: number) => `immich/${fixtures().assets[n - 1]!.id}`;

describe("Immich plugin: connection and sources", () => {
	it("publishes sources and the features the key allows", async () => {
		const { core } = await start();
		expect(core.state.get("plugins.instances.immich.status")).toBe("ok");
		const state = photos(core);
		expect(state.features).toMatchObject({
			people: true,
			tags: true,
			folders: true,
			places: true,
			textSearch: false,
			memories: true,
		});
		const kinds = state.sources.map((s) => `${s.kind}:${s.name}`);
		expect(kinds).toEqual([
			"favourites:Favourites",
			"memories:On this day",
			"album:Summer 2024",
			"person:Gran",
			"tag:Holidays",
			"tag:Holidays/2024",
			"folder:photos",
			"folder:2024",
			"folder:lakes",
		]);
		const album = state.sources.find((s) => s.kind === "album")!;
		expect(album.cover).toMatch(/^\/_media\/immich\/.+:small$/);
	});

	it("turns features off for permissions the key lacks", async () => {
		const fake = fakeImmich();
		fake.forbidden = ["/people", "/tags"];
		const { core } = await start({ fake });
		expect(photos(core).features).toMatchObject({
			people: false,
			tags: false,
			folders: true,
		});
	});

	it("reports down for a rejected key or an old server, without retrying", async () => {
		const a = await start({ key: "wrong" });
		expect(a.core.state.get("plugins.instances.immich")).toMatchObject({
			status: "down",
			reason: "Immich rejected the API key",
		});
		const old = fakeImmich();
		old.version = { major: 3, minor: 3, patch: 0 };
		const b = await start({ fake: old });
		expect(b.core.state.get("plugins.instances.immich.reason")).toContain(
			"3.4",
		);
	});
});

describe("Immich plugin: queries", () => {
	it("builds a deck of visible photos only", async () => {
		const { core } = await start();
		const deck = await core.queries.query("photos", "photos.deck", {
			filter: { sources: [{ kind: "favourites" }], kinds: ["image"] },
		});
		const items = (deck as { result: { items: Array<{ id: string }> } }).result
			.items;
		expect(items.map((i) => i.id)).toEqual([id(1), id(2)]);
	});

	it("unions sources, including folders and memories", async () => {
		const { core } = await start();
		const deck = await core.queries.query("photos", "photos.deck", {
			filter: {
				sources: [
					{ kind: "folder", id: "immich//photos/2024", recursive: true },
					{ kind: "memories" },
				],
			},
		});
		const items = (deck as { result: { items: Array<{ id: string }> } }).result
			.items;
		expect(items.map((i) => i.id).sort()).toEqual([id(1), id(2), id(3)].sort());
	});

	it("gives full detail with the photo's own time zone, place, people and camera", async () => {
		const { core } = await start();
		const got = await core.queries.query("photos", "photos.get", { id: id(1) });
		const d = (got as { result: PhotoDetail }).result;
		expect(d).toMatchObject({
			takenAt: "2024-08-17T14:32:00+01:00",
			timeZone: "Europe/London",
			width: 4000,
			height: 3000,
			place: { city: "Keswick", region: "Cumbria", country: "United Kingdom" },
			description: "Picnic by the lake",
			rating: 4,
			favourite: true,
			camera: {
				make: "Google",
				model: "Pixel 8",
				fNumber: 1.7,
				exposureTime: 0.002,
				iso: 50,
			},
			tags: [{ name: "2024", path: "Holidays/2024" }],
			albums: [{ name: "Summer 2024" }],
		});
		expect(d.people.map((p) => p.name)).toEqual(["Gran"]);
		const [box] = d.focus!;
		expect(box!.x).toBeCloseTo(0.25);
		expect(box!.y).toBeCloseTo(1 / 6);
		expect(box!.width).toBeCloseTo(0.1);
		expect(box!.height).toBeCloseTo(1 / 6);
		expect(d.motion).toMatch(/^\/_media\/immich\/.+:video$/);
		expect(d.image.screen).toBe(`/_media/${id(1)}:screen`);
	});

	it("lists a page with a cursor, and a video with its duration", async () => {
		const { core } = await start();
		const first = await core.queries.query("photos", "photos.list", {
			limit: 2,
		});
		const r1 = (
			first as {
				result: { assets: Array<{ id: string }>; nextCursor?: string };
			}
		).result;
		expect(r1.assets).toHaveLength(2);
		expect(r1.nextCursor).toBe("immich/2");
		const second = await core.queries.query("photos", "photos.list", {
			limit: 2,
			cursor: r1.nextCursor,
		});
		const assets = (
			second as {
				result: { assets: Array<{ kind: string; durationMs?: number }> };
			}
		).result.assets;
		expect(assets.find((a) => a.kind === "video")?.durationMs).toBe(12_500);
	});

	it("groups places by country, region and city", async () => {
		const { core } = await start();
		const result = await core.queries.query("photos", "photos.places", {});
		const list = (
			result as {
				result: {
					places: Array<{
						country: string;
						region?: string;
						city?: string;
						count: number;
					}>;
				};
			}
		).result.places;
		expect(
			list.map((p) => [p.country, p.region ?? "", p.city ?? "", p.count]),
		).toEqual([
			["France", "", "", 1],
			["France", "Île-de-France", "", 1],
			["France", "Île-de-France", "Paris", 1],
			["United Kingdom", "", "", 2],
			["United Kingdom", "Cumbria", "", 2],
			["United Kingdom", "Cumbria", "Ambleside", 1],
			["United Kingdom", "Cumbria", "Keswick", 1],
		]);
	});

	it("counts months for the timeline", async () => {
		const { core } = await start();
		const result = await core.queries.query("photos", "photos.timeline", {});
		expect(result).toMatchObject({
			ok: true,
			result: {
				months: [
					{ month: "2024-08", count: 3 },
					{ month: "2024-07", count: 1 },
				],
			},
		});
	});
});

describe("Immich plugin: media", () => {
	it("keeps a shown photo's details with its image, for the slideshow while Immich is away", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "sky-immich-"));
		cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
		const { core, fake } = await start({ dataDir });
		const first = await core.queries.query("photos", "photos.get", {
			id: id(1),
		});
		expect(first.ok).toBe(true);
		await settle(100); // the slideshow image and the details are written to the cache
		fake.offline = true;
		const again = await core.queries.query("photos", "photos.get", {
			id: id(1),
		});
		expect(again).toEqual(first);
		// A photo never shown (not a favourite, so not in the slideshow) is not in the cache.
		expect(
			(await core.queries.query("photos", "photos.get", { id: id(6) })).ok,
		).toBe(false);
		expect(core.state.get("plugins.instances.immich")).toMatchObject({
			status: "degraded",
			reason: "Immich unavailable",
		});
		// The first answer once it is back clears the warning, without waiting for a refresh.
		fake.offline = false;
		await core.queries.query("photos", "photos.get", { id: id(6) });
		await settle();
		expect(core.state.get("plugins.instances.immich.status")).toBe("ok");
	});

	it("serves thumbnails and video byte ranges, never Immich URLs", async () => {
		const { core, fake } = await start();
		const image = await core.media.fetch({
			path: `/_media/${id(1)}:small`,
			method: "GET",
		});
		expect(image).toMatchObject({
			status: 200,
			headers: { "Content-Type": "image/png" },
		});
		expect(
			fake.requests.some((r) => r.includes("thumbnail?size=thumbnail")),
		).toBe(true);
		const got = await core.queries.query("photos", "photos.list", {
			sources: [{ kind: "favourites" }],
			kinds: ["video"],
		});
		expect(got.ok).toBe(true);
		const list = await core.queries.query("photos", "photos.list", {});
		const video = (
			list as { result: { assets: Array<{ video?: string }> } }
		).result.assets.find((a) => a.video)!;
		const read = async (method: "GET" | "HEAD", range?: string) => {
			const res = await core.media.fetch({
				path: video.video!,
				method,
				...(range ? { range } : {}),
			});
			const out: number[] = [];
			for await (const c of res.body ?? []) out.push(...c);
			return { res, bytes: out };
		};
		const part = await read("GET", "bytes=10-19");
		expect(part.res.status).toBe(206);
		expect(part.res.headers?.["Content-Range"]).toBe("bytes 10-19/100");
		expect(part.bytes).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
		const whole = await read("GET");
		expect(whole.res.status).toBe(200);
		expect(whole.bytes).toHaveLength(100);
		const head = await read("HEAD", "bytes=0-");
		expect(head.res.status).toBe(206);
		expect(head.res.headers?.["Content-Range"]).toBe("bytes 0-99/100");
		expect(head.bytes).toEqual([]);
		expect(JSON.stringify(core.state.get("plugins"))).not.toContain(BASE);
	});
	it("shows the preview for a full-size photo the key may not read, and stays healthy", async () => {
		const { core, fake } = await start();
		// Immich redirects a web-ready photo's full size to its original (asset.download).
		fake.forbidden = [`/assets/${id(1).split("/")[1]}/thumbnail?size=fullsize`];
		const full = (n: number) =>
			core.media.fetch({ path: `/_media/${id(n)}:full`, method: "GET" });
		expect(await full(1)).toMatchObject({ status: 200 });
		expect(core.state.get("plugins.instances.immich.status")).toBe("ok");
		fake.requests.length = 0;
		await full(2);
		// Once refused, it asks for the preview straight away.
		expect(fake.requests.filter((r) => r.includes("/thumbnail"))).toEqual([
			`GET /assets/${id(2).split("/")[1]}/thumbnail?size=preview`,
		]);
	});
});

describe("Immich plugin: with the core slideshow", () => {
	it("shows favourites on the ambient Photos element and changes with photos.show", async () => {
		const { core } = await start();
		const slideshow = () =>
			core.state.get(
				"widgets.slideshows.el-ambient-photos-photos",
			) as SlideshowState;
		await settle();
		const shown = slideshow().slide!.items.map((i) => i.id);
		expect([id(1), id(2)]).toEqual(expect.arrayContaining(shown));
		await core.invoke("photos.show", { person: "gran" }, ui);
		await settle();
		expect(slideshow().slide!.items.map((i) => i.id)).toEqual([id(1)]);
	});
});

describe("fixtures against the Immich OpenAPI subset", () => {
	const subset = JSON.parse(
		readFileSync(
			new URL("./fixtures/openapi-subset.json", import.meta.url),
			"utf8",
		),
	) as {
		paths: Record<string, { query: string[] }>;
		schemas: Record<
			string,
			{ properties: string[]; deprecated?: string[]; enum?: string[] }
		>;
	};
	const unknown = (obj: object, name: string) =>
		Object.keys(obj).filter(
			(k) => !subset.schemas[name]!.properties.includes(k),
		);
	const deprecated = (obj: object, name: string) =>
		Object.keys(obj).filter((k) =>
			subset.schemas[name]!.deprecated?.includes(k),
		);
	it("uses only documented fields", () => {
		const data = fixtures();
		for (const a of data.assets)
			expect(unknown(a, "AssetResponseDto")).toEqual([]);
		expect(unknown(data.assets[0]!.exifInfo!, "ExifResponseDto")).toEqual([]);
		for (const f of data.faces)
			expect(unknown(f, "AssetFaceResponseDto")).toEqual([]);
		for (const m of data.markers)
			expect(unknown(m, "MapMarkerResponseDto")).toEqual([]);
		for (const t of data.tags) expect(unknown(t, "TagResponseDto")).toEqual([]);
		for (const al of data.albums)
			expect(unknown(al, "AlbumResponseDto")).toEqual([]);
	});
	it("sends only documented search fields and query parameters", async () => {
		const { core, fake } = await start();
		await core.queries.query("photos", "photos.deck", {
			filter: {
				sources: [{ kind: "favourites" }],
				kinds: ["image"],
				place: { city: "Keswick" },
			},
		});
		expect(fake.bodies.length).toBeGreaterThan(0);
		for (const body of fake.bodies as Array<{ filter?: object }>) {
			expect(unknown(body, "MetadataSearchDto")).toEqual([]);
			// The top-level filters and `page` paging, deprecated since Immich 3.2, are not sent.
			expect(deprecated(body, "MetadataSearchDto")).toEqual([]);
			expect(unknown(body.filter ?? {}, "SearchFilter")).toEqual([]);
		}
		expect(subset.paths["/timeline/buckets"]!.query).toEqual(
			expect.arrayContaining([
				"albumId",
				"personId",
				"tagId",
				"isFavorite",
				"visibility",
				"order",
			]),
		);
		expect(subset.schemas.AssetMediaSize!.enum).toEqual(
			expect.arrayContaining(["thumbnail", "preview", "fullsize"]),
		);
		expect(subset.schemas.SearchOrderField!.enum).toContain("fileCreatedAt");
		for (const name of ["SmartSearchDto", "RandomSearchDto"])
			expect(subset.schemas[name]!.properties).toEqual(
				expect.arrayContaining(["filter", "size", "withExif"]),
			);
		expect(subset.schemas.SmartSearchDto!.deprecated).not.toContain("cursor");
		expect(subset.schemas.IdsFilter!.properties).toEqual(
			expect.arrayContaining(["any", "all"]),
		);
	});
});

describe("unnamed people", () => {
	it("are not sources, whether Immich sends null (4.0) or an empty name (3.x)", async () => {
		const { personSource } = await import("../src/mapping");
		expect(personSource({ id: "p", name: null })).toBeNull();
		expect(personSource({ id: "p", name: "" })).toBeNull();
		expect(personSource({ id: "p", name: "Gran" })).toMatchObject({
			name: "Gran",
		});
	});
});

describe("memories date", () => {
	it("is the calendar date in the time zone, as Immich 3.4 requires", async () => {
		const { localDate } = await import("../src/mapping");
		const late = Date.UTC(2026, 10, 23, 23, 30);
		expect(localDate(late, "UTC")).toBe("2026-11-23");
		expect(localDate(late, "Europe/Berlin")).toBe("2026-11-24");
	});
});
