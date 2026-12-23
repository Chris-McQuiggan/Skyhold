/**
 * A fake Immich server for tests: a `fetch` answering the endpoints the plugin uses from
 * in-memory data shaped like Immich v4.0 responses (checked against
 * `fixtures/openapi-subset.json`). No real keys or personal photos.
 */
import type {
	IAlbum,
	IAsset,
	IFace,
	IMarker,
	IPerson,
	ITag,
} from "../src/mapping";

export const KEY = "test-key-not-real";
export const BASE = "http://immich.test";

const uuid = (n: number) =>
	`0000000${n}-0000-4000-8000-000000000000`.slice(-36);

export function fixtures() {
	const gran: IPerson = { id: uuid(101), name: "Gran", isHidden: false };
	const hidden: IPerson = { id: uuid(102), name: "Stranger", isHidden: true };
	const tag: ITag = {
		id: uuid(201),
		name: "2024",
		value: "Holidays/2024",
		parentId: uuid(200),
	};
	const parentTag: ITag = {
		id: uuid(200),
		name: "Holidays",
		value: "Holidays",
	};
	const base = (n: number, extra: Partial<IAsset> = {}): IAsset => ({
		id: uuid(n),
		type: "IMAGE",
		width: 4000,
		height: 3000,
		localDateTime: `2024-08-${String(10 + n).padStart(2, "0")}T14:32:00.000Z`,
		isFavorite: true,
		isTrashed: false,
		visibility: "timeline",
		duration: null,
		livePhotoVideoId: null,
		...extra,
	});
	const assets: IAsset[] = [
		base(1, {
			exifInfo: {
				dateTimeOriginal: "2024-08-17T13:32:00.000Z",
				timeZone: "Europe/London",
				city: "Keswick",
				state: "Cumbria",
				country: "United Kingdom",
				latitude: 54.6,
				longitude: -3.13,
				description: "Picnic by the lake",
				make: "Google",
				model: "Pixel 8",
				fNumber: 1.7,
				exposureTime: "1/500",
				iso: 50,
				focalLength: 6.9,
				rating: 4,
			},
			people: [gran, hidden],
			tags: [tag],
			livePhotoVideoId: uuid(90),
		}),
		base(2, { width: 3000, height: 4000 }),
		base(3, { type: "VIDEO", duration: "0:00:12.500000" }),
		base(4, { visibility: "archive" }),
		base(5, { isTrashed: true }),
		base(6, { isFavorite: false }),
	];
	const albums: IAlbum[] = [
		{
			id: uuid(301),
			albumName: "Summer 2024",
			albumThumbnailAssetId: uuid(1),
			assetCount: 2,
		},
	];
	const faces: IFace[] = [
		{
			boundingBoxX1: 1000,
			boundingBoxX2: 1400,
			boundingBoxY1: 500,
			boundingBoxY2: 1000,
			imageWidth: 4000,
			imageHeight: 3000,
			person: gran,
		},
	];
	const markers: IMarker[] = [
		{
			id: uuid(1),
			lat: 54.6,
			lon: -3.13,
			city: "Keswick",
			state: "Cumbria",
			country: "United Kingdom",
		},
		{
			id: uuid(2),
			lat: 54.5,
			lon: -3.1,
			city: "Ambleside",
			state: "Cumbria",
			country: "United Kingdom",
		},
		{
			id: uuid(6),
			lat: 48.8,
			lon: 2.3,
			city: "Paris",
			state: "Île-de-France",
			country: "France",
		},
	];
	return {
		assets,
		albums,
		people: [gran, hidden],
		tags: [parentTag, tag],
		faces,
		markers,
		folders: ["/photos/2024", "/photos/2024/lakes"],
	};
}

export interface FakeImmich {
	fetch: typeof fetch;
	data: ReturnType<typeof fixtures>;
	version: { major: number; minor: number; patch: number };
	requests: string[];
	bodies: unknown[];
	offline: boolean;
	/** Permissions the key lacks, as path prefixes (with any query) answered with 403. */
	forbidden: string[];
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

/** A real 1 x 1 PNG, so a browser can decode it. */
const PNG = Uint8Array.from(
	atob(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
	),
	(c) => c.charCodeAt(0),
);
const VIDEO = new Uint8Array(Array.from({ length: 100 }, (_, i) => i));

export function fakeImmich(): FakeImmich {
	const fake: FakeImmich = {
		data: fixtures(),
		version: { major: 3, minor: 4, patch: 2 },
		requests: [],
		bodies: [],
		offline: false,
		forbidden: [],
		fetch: (async (input: string | URL, init?: RequestInit) => {
			const url = new URL(String(input));
			const method = init?.method ?? "GET";
			const path = url.pathname.replace(/^\/api/, "");
			fake.requests.push(`${method} ${path}${url.search}`);
			if (fake.offline) throw new TypeError("fetch failed");
			const headers = (init?.headers ?? {}) as Record<string, string>;
			if (headers["x-api-key"] !== KEY)
				return json({ message: "Invalid API key" }, 401);
			if (fake.forbidden.some((p) => `${path}${url.search}`.startsWith(p)))
				return json({ message: "Missing permission" }, 403);
			const body = init?.body
				? (JSON.parse(String(init.body)) as Record<string, unknown>)
				: {};
			if (init?.body) fake.bodies.push(body);
			const { assets, albums, people, tags, faces, markers, folders } =
				fake.data;
			let m: RegExpExecArray | null;
			if (path === "/users/me") return json({ id: "user-1", name: "Hub" });
			if (path === "/server/version")
				return json({ ...fake.version, prerelease: null, featureLevel: 1 });
			if (path === "/server/features")
				return json({
					facialRecognition: true,
					map: true,
					reverseGeocoding: true,
					smartSearch: false,
				});
			if (path === "/albums")
				return json(
					url.searchParams.get("assetId") === assets[0]!.id ||
						!url.searchParams.get("assetId")
						? albums
						: [],
				);
			if (path === "/people")
				return json({ people, total: people.length, hidden: 1 });
			if (path === "/tags") return json(tags);
			if (path === "/view/folder/unique-paths") return json(folders);
			if (path === "/view/folder")
				return json(
					url.searchParams.get("path") === "/photos/2024"
						? [assets[0], assets[1]]
						: [assets[2]],
				);
			if (path === "/memories") {
				// Immich 3.4 validates `for` as a plain date and answers 400 otherwise.
				const day = url.searchParams.get("for");
				if (day !== null && !/^\d{4}-\d{2}-\d{2}$/.test(day))
					return json({ message: "Validation failed" }, 400);
				return json([{ id: "m1", assets: [assets[1]] }]);
			}
			if (path === "/map/markers") return json(markers);
			if (path === "/faces")
				return json(url.searchParams.get("id") === assets[0]!.id ? faces : []);
			if (path === "/timeline/buckets")
				return json([
					{ timeBucket: "2024-08-01T00:00:00.000Z", count: 3 },
					{ timeBucket: "2024-07-01T00:00:00.000Z", count: 1 },
				]);
			if (path === "/search/metadata") {
				// Immich's `SearchFilter` for the fields the plugin sends; the cursor is opaque, here an offset.
				const f = (body.filter ?? {}) as Record<
					string,
					{ eq?: unknown; any?: string[]; all?: string[] }
				>;
				let items = assets.filter((a) =>
					f.visibility ? a.visibility === f.visibility.eq : true,
				);
				if (f.isFavorite?.eq) items = items.filter((a) => a.isFavorite);
				if (f.type) items = items.filter((a) => a.type === f.type!.eq);
				if (f.albumIds)
					items = items.filter(
						(a) => a.id === assets[0]!.id || a.id === assets[1]!.id,
					);
				if (f.personIds?.all)
					items = items.filter((a) =>
						f.personIds!.all!.every((id) => a.people?.some((p) => p.id === id)),
					);
				if (f.city)
					items = items.filter((a) => a.exifInfo?.city === f.city!.eq);
				const size = Number(body.size ?? 250);
				const offset = Number(body.cursor ?? 0);
				const slice = items.slice(offset, offset + size);
				return json({
					assets: {
						items: slice,
						count: slice.length,
						nextCursor:
							offset + size < items.length ? String(offset + size) : null,
						nextPage: null,
					},
				});
			}
			if ((m = /^\/assets\/([^/]+)$/.exec(path))) {
				const a = assets.find((x) => x.id === m![1]);
				return a ? json(a) : json({ message: "Not found" }, 404);
			}
			if ((m = /^\/assets\/([^/]+)\/thumbnail$/.exec(path)))
				return new Response(PNG, {
					headers: { "content-type": "image/png" },
				});
			if ((m = /^\/people\/([^/]+)\/thumbnail$/.exec(path)))
				return new Response(PNG, {
					headers: { "content-type": "image/png" },
				});
			if ((m = /^\/assets\/([^/]+)\/video\/playback$/.exec(path))) {
				const range = /bytes=(\d+)-(\d*)/.exec(headers.Range ?? "");
				if (!range)
					return new Response(VIDEO, {
						headers: { "content-type": "video/mp4" },
					});
				const start = Number(range[1]);
				const end = range[2] ? Number(range[2]) : VIDEO.length - 1;
				return new Response(VIDEO.slice(start, end + 1), {
					status: 206,
					headers: {
						"content-type": "video/mp4",
						"content-range": `bytes ${start}-${end}/${VIDEO.length}`,
					},
				});
			}
			return json({ message: `No fake for ${method} ${path}` }, 404);
		}) as typeof fetch,
	};
	return fake;
}
