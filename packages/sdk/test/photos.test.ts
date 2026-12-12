import { describe, expect, it } from "vitest";
import { checkCapabilityData } from "../src/capability-data";
import {
	checkPhotoAsset,
	checkPhotosQuery,
	checkPhotosResult,
	PHOTO_ASSET_SPEC,
	PHOTOS_LIMITS,
	PHOTOS_RESULT_SPECS,
	type PhotoAsset,
	type PhotoDetail,
	type PhotosState,
} from "../src/photos";
import { isMediaRef } from "../src/media-ref";
import { project } from "../src/project";

const asset: PhotoAsset = {
	id: "a1",
	kind: "image",
	takenAt: "2024-08-17T14:32:00+01:00",
	timeZone: "Europe/London",
	width: 3000,
	height: 4000,
	image: { small: "a1:small", screen: "a1:screen", full: "a1:full" },
	focus: [{ x: 0.4, y: 0.2, width: 0.1, height: 0.12 }],
};

const state: PhotosState = {
	version: 1,
	features: {
		people: true,
		tags: true,
		folders: true,
		places: true,
		markers: true,
		textSearch: false,
		memories: true,
		video: true,
	},
	sources: [
		{ id: "favourites", kind: "favourites", name: "Favourites" },
		{
			id: "al1",
			kind: "album",
			name: "Summer 2024",
			count: 120,
			cover: "a1:small",
		},
		{ id: "Holidays/2024", kind: "tag", name: "2024", parentId: "Holidays" },
	],
	updatedAt: "2026-11-22T10:00:00Z",
};

describe("photos capability data", () => {
	it("accepts well-formed state through the capability check", () => {
		expect(checkCapabilityData("photos", state)).toBeNull();
	});

	it("rejects an unknown version, source kind or too many sources", () => {
		expect(checkCapabilityData("photos", { ...state, version: 2 })).toMatch(
			/version/,
		);
		expect(
			checkCapabilityData("photos", {
				...state,
				sources: [{ id: "x", kind: "smart", name: "X" }],
			}),
		).toMatch(/kind/);
		const many = Array.from({ length: PHOTOS_LIMITS.sources + 1 }, (_, i) => ({
			id: `s${i}`,
			kind: "album",
			name: "A",
		}));
		expect(checkCapabilityData("photos", { ...state, sources: many })).toMatch(
			/more than 5000/,
		);
	});
});

describe("media refs", () => {
	it("allow opaque tokens but not URLs or paths", () => {
		expect(isMediaRef("asset:5f1c:screen")).toBe(true);
		expect(isMediaRef("https://photos.example/api/assets/1")).toBe(false);
		expect(isMediaRef("../../etc/passwd")).toBe(false);
		expect(isMediaRef("")).toBe(false);
		expect(isMediaRef("x".repeat(257))).toBe(false);
	});
});

describe("assets", () => {
	it("accepts offset and local date-times", () => {
		expect(checkPhotoAsset(asset)).toBeNull();
		expect(
			checkPhotoAsset({ ...asset, takenAt: "2024-08-17T14:32:00" }),
		).toBeNull();
	});

	it("rejects missing refs and bad sizes, and drops bad focus boxes and refs", () => {
		expect(checkPhotoAsset({ ...asset, image: { small: "a" } })).toMatch(
			/image/,
		);
		expect(checkPhotoAsset({ ...asset, width: 0 })).toMatch(/width/);
		expect(
			project(PHOTO_ASSET_SPEC, {
				...asset,
				focus: [{ x: 0.9, y: 0, width: 1.2, height: 1 }],
				video: "https://x/y",
			}),
		).toMatchObject({ ok: true, dropped: ["/video", "/focus"] });
	});
});

describe("queries", () => {
	it("checks parameters against limits", () => {
		expect(
			checkPhotosQuery("photos.list", {
				sources: [{ kind: "person", id: "p1" }],
				from: "2024-01-01",
				limit: 100,
			}),
		).toBeNull();
		expect(checkPhotosQuery("photos.list", { limit: 1000 })).toMatch(/limit/);
		expect(checkPhotosQuery("photos.list", { from: "yesterday" })).toMatch(
			/from/,
		);
		expect(
			checkPhotosQuery("photos.deck", {
				filter: {
					sources: [{ kind: "folder", id: "/library/2024", recursive: true }],
				},
			}),
		).toBeNull();
		expect(checkPhotosQuery("photos.get", {})).toMatch(/id/);
		expect(checkPhotosQuery("photos.delete", {})).toMatch(/unknown/);
	});

	it("checks results before consumers see them", () => {
		expect(
			checkPhotosResult("photos.list", { assets: [asset], nextCursor: "c2" }),
		).toBeNull();
		const detail: PhotoDetail = {
			...asset,
			place: {
				city: "Keswick",
				country: "United Kingdom",
				latitude: 54.6,
				longitude: -3.13,
			},
			people: [{ id: "p1", name: "Gran", face: "p1:face" }],
			tags: [{ id: "t1", name: "2024", path: "Holidays/2024" }],
			albums: [{ id: "al1", name: "Summer 2024" }],
			rating: 4,
		};
		expect(checkPhotosResult("photos.get", detail)).toBeNull();
		expect(
			project(PHOTOS_RESULT_SPECS["photos.get"], { ...detail, rating: 9 }),
		).toMatchObject({ ok: true, dropped: ["/rating"] });
		expect(
			checkPhotosResult("photos.timeline", {
				months: [{ month: "2024-08", count: 3 }],
			}),
		).toBeNull();
		expect(
			checkPhotosResult("photos.markers", {
				markers: [{ id: "a1", latitude: 91, longitude: 0 }],
				truncated: false,
			}),
		).toMatch(/markers/);
		expect(
			checkPhotosResult("photos.deck", {
				items: [
					{
						id: "a1",
						kind: "image",
						width: 3,
						height: 4,
						takenAt: asset.takenAt,
					},
				],
				truncated: false,
			}),
		).toBeNull();
	});
});

describe("id mapping", () => {
	const tag = (id: string) => `p/${id}`;

	it("covers every id in state, parameters and results", async () => {
		const { mapPhotosIds } = await import("../src/photos");
		expect(mapPhotosIds("state", "", state, tag)).toMatchObject({
			sources: [
				{ id: "p/favourites" },
				{ id: "p/al1" },
				{ id: "p/Holidays/2024", parentId: "p/Holidays" },
			],
		});
		expect(
			mapPhotosIds(
				"params",
				"photos.deck",
				{
					filter: {
						sources: [{ kind: "favourites" }, { kind: "album", id: "al1" }],
						personIds: ["x"],
						tagIds: ["y"],
					},
				},
				tag,
			),
		).toEqual({
			filter: {
				sources: [{ kind: "favourites" }, { kind: "album", id: "p/al1" }],
				personIds: ["p/x"],
				tagIds: ["p/y"],
			},
		});
		expect(mapPhotosIds("params", "photos.get", { id: "a1" }, tag)).toEqual({
			id: "p/a1",
		});
		expect(
			mapPhotosIds("params", "photos.timeline", { personIds: ["x"] }, tag),
		).toEqual({ personIds: ["p/x"] });
		const detail = {
			...asset,
			people: [{ id: "pe", name: "Gran" }],
			tags: [{ id: "t", name: "2024", path: "Holidays/2024" }],
			albums: [{ id: "al", name: "Summer" }],
		};
		expect(mapPhotosIds("result", "photos.get", detail, tag)).toMatchObject({
			id: "p/a1",
			people: [{ id: "p/pe" }],
			tags: [{ id: "p/t", path: "Holidays/2024" }],
			albums: [{ id: "p/al" }],
		});
		expect(
			mapPhotosIds(
				"result",
				"photos.markers",
				{ markers: [{ id: "m", latitude: 1, longitude: 2 }], truncated: false },
				tag,
			),
		).toMatchObject({ markers: [{ id: "p/m" }] });
		expect(
			mapPhotosIds(
				"result",
				"photos.deck",
				{ items: [{ id: "d" }], truncated: false },
				tag,
			),
		).toMatchObject({ items: [{ id: "p/d" }] });
	});
});
