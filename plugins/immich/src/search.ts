/**
 * Finding photos (`photos.list`, `photos.deck`, `photos.timeline`): Immich's search for most
 * sources, and a folder's or the memories' assets, which search cannot select, filtered here.
 */
import type {
	DeckItem,
	PhotoFilter,
	PhotosFeatures,
	PhotosQueries,
	SourceSelector,
} from "@skyhold/sdk";
import type { Connection } from "./connection";
import { asset, deckItem, localDate, type IAsset } from "./mapping";

const PAGE = 1000;
const DECK_MAX = 20_000;
/** Immich's largest `size` on its search endpoints (1 to 1000). */
const SAMPLE = 1000;

type SearchBody = Record<string, unknown>;

/** Search body for a filter and at most one source of the searchable kinds. */
function searchBody(filter: PhotoFilter, source?: SourceSelector): SearchBody {
	const body: SearchBody = { visibility: "timeline", withExif: true };
	if (source?.kind === "album") body.albumIds = [source.id];
	if (source?.kind === "person") body.personIds = [source.id];
	if (source?.kind === "tag") body.tagIds = [source.id];
	if (source?.kind === "favourites") body.isFavorite = true;
	if (filter.kinds?.length === 1)
		body.type = filter.kinds[0] === "video" ? "VIDEO" : "IMAGE";
	if (filter.from) body.takenAfter = `${filter.from}T00:00:00.000Z`;
	if (filter.to) body.takenBefore = `${filter.to}T23:59:59.999Z`;
	if (filter.personIds?.length)
		body.personIds = [
			...((body.personIds as string[]) ?? []),
			...filter.personIds,
		];
	if (filter.tagIds?.length)
		body.tagIds = [...((body.tagIds as string[]) ?? []), ...filter.tagIds];
	if (filter.place?.country) body.country = filter.place.country;
	if (filter.place?.region) body.state = filter.place.region;
	if (filter.place?.city) body.city = filter.place.city;
	if (filter.favourite) body.isFavorite = true;
	return body;
}

const searchable = (s?: SourceSelector) =>
	!s || !["folder", "memories"].includes(s.kind);

export function createSearch(conn: Connection, features: () => PhotosFeatures) {
	/** Assets of a folder or the memories, which search cannot select. */
	async function special(
		source: SourceSelector,
		filter: PhotoFilter,
	): Promise<IAsset[]> {
		let assets: IAsset[];
		if (source.kind === "folder") {
			assets = await conn.call("Reading a folder", (a) =>
				a.get<IAsset[]>("/view/folder", { path: source.id }),
			);
			if (source.recursive) {
				const paths = await conn.call("Reading folders", (a) =>
					a.get<string[]>("/view/folder/unique-paths"),
				);
				const below = paths.filter((p) => p.startsWith(`${source.id}/`));
				for (const p of below)
					assets.push(
						...(await conn.call("Reading a folder", (a) =>
							a.get<IAsset[]>("/view/folder", { path: p }),
						)),
					);
			}
		} else {
			const memories = await conn.call("Reading memories", (a) =>
				a.get<Array<{ assets: IAsset[] }>>("/memories", {
					for: localDate(conn.now()),
				}),
			);
			assets = memories.flatMap((m) => m.assets);
		}
		return assets.filter((a) => {
			if (
				filter.kinds?.length === 1 &&
				(a.type === "VIDEO") !== (filter.kinds[0] === "video")
			)
				return false;
			if (filter.favourite && !a.isFavorite) return false;
			return true;
		});
	}

	async function list(
		params: PhotosQueries["photos.list"]["params"],
	): Promise<PhotosQueries["photos.list"]["result"]> {
		const limit = params.limit ?? 60;
		const source = params.sources?.[0];
		if (!searchable(source)) {
			const all = (await special(source!, params)).sort((a, b) =>
				b.localDateTime.localeCompare(a.localDateTime),
			);
			if (params.order === "oldest") all.reverse();
			const start = Number(params.cursor ?? 0) || 0;
			const page = all.slice(start, start + limit);
			return {
				assets: page.map(asset).filter((x) => x !== null),
				total: all.length,
				...(start + limit < all.length
					? { nextCursor: String(start + limit) }
					: {}),
			};
		}
		if (params.text && features().textSearch) {
			const result = await conn.call("Searching", (a) =>
				a.post<{ assets: { items: IAsset[]; nextPage: string | null } }>(
					"/search/smart",
					{
						...searchBody(params, source),
						query: params.text,
						size: limit,
						page: Number(params.cursor ?? 1) || 1,
					},
				),
			);
			return {
				assets: result.assets.items.map(asset).filter((x) => x !== null),
				...(result.assets.nextPage
					? { nextCursor: result.assets.nextPage }
					: {}),
			};
		}
		const result = await conn.call("Searching", (a) =>
			a.post<{
				assets: { items: IAsset[]; nextPage: string | null; total: number };
			}>("/search/metadata", {
				...searchBody(params, source),
				size: limit,
				page: Number(params.cursor ?? 1) || 1,
				order: params.order === "oldest" ? "asc" : "desc",
			}),
		);
		return {
			assets: result.assets.items.map(asset).filter((x) => x !== null),
			...(typeof result.assets.total === "number"
				? { total: result.assets.total }
				: {}),
			...(result.assets.nextPage ? { nextCursor: result.assets.nextPage } : {}),
		};
	}

	async function deck(
		params: PhotosQueries["photos.deck"]["params"],
	): Promise<PhotosQueries["photos.deck"]["result"]> {
		const max = Math.min(params.limit ?? DECK_MAX, DECK_MAX);
		const filter = params.filter;
		const sources: Array<SourceSelector | undefined> = filter.sources?.length
			? filter.sources
			: [undefined];
		const seen = new Map<string, DeckItem>();
		let truncated = false;
		for (const source of sources) {
			if (!searchable(source)) {
				for (const a of await special(source!, filter)) {
					const d = deckItem(a);
					if (d) seen.set(d.id, d);
				}
				continue;
			}
			let page = 1;
			for (;;) {
				const result = await conn.call("Building a slideshow", (a) =>
					a.post<{
						assets: { items: IAsset[]; nextPage: string | null; total: number };
					}>("/search/metadata", {
						...searchBody(filter, source),
						size: PAGE,
						page,
						withExif: true,
					}),
				);
				for (const a of result.assets.items) {
					const d = deckItem(a);
					if (d) seen.set(d.id, d);
				}
				if (!result.assets.nextPage) break;
				if (seen.size >= max) {
					truncated = true;
					break;
				}
				page = Number(result.assets.nextPage) || page + 1;
			}
		}
		if (truncated && sources.length === 1 && searchable(sources[0])) {
			// A large source: a random sample instead of the first pages, in batches Immich accepts.
			// Batches overlap, so stop when one adds nothing new, and after twice the calls a sample
			// without overlap would need.
			const sample = new Map<string, DeckItem>();
			const calls = Math.ceil(max / SAMPLE) * 2;
			for (let call = 0; sample.size < max && call < calls; call++) {
				const batch = await conn.call("Sampling a slideshow", (a) =>
					a.post<IAsset[]>("/search/random", {
						...searchBody(filter, sources[0]),
						size: Math.min(SAMPLE, max - sample.size),
					}),
				);
				const before = sample.size;
				for (const a of batch) {
					const d = deckItem(a);
					if (d && !sample.has(d.id)) sample.set(d.id, d);
				}
				if (sample.size === before) break;
			}
			return { items: [...sample.values()].slice(0, max), truncated: true };
		}
		return {
			items: [...seen.values()].slice(0, max),
			truncated: truncated || seen.size > max,
		};
	}

	async function timeline(filter: PhotoFilter) {
		const source = filter.sources?.[0];
		if (!searchable(source)) {
			const counts = new Map<string, number>();
			for (const a of await special(source!, filter)) {
				const month = a.localDateTime.slice(0, 7);
				counts.set(month, (counts.get(month) ?? 0) + 1);
			}
			return {
				months: [...counts]
					.sort(([a], [b]) => b.localeCompare(a))
					.map(([month, count]) => ({ month, count })),
			};
		}
		const buckets = await conn.call("Reading the timeline", (a) =>
			a.get<Array<{ timeBucket: string; count: number }>>("/timeline/buckets", {
				visibility: "timeline",
				order: "desc",
				...(source?.kind === "album" ? { albumId: source.id } : {}),
				...(source?.kind === "person" ? { personId: source.id } : {}),
				...(source?.kind === "tag" ? { tagId: source.id } : {}),
				...(source?.kind === "favourites" || filter.favourite
					? { isFavorite: true }
					: {}),
				...(conn.s.withPartners ? { withPartners: true } : {}),
			}),
		);
		return {
			months: buckets
				.map((b) => ({ month: b.timeBucket.slice(0, 7), count: b.count }))
				.filter((m) => /^\d{4}-\d{2}$/.test(m.month)),
		};
	}

	return { list, deck, timeline };
}
