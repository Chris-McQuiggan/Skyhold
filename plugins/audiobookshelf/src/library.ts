/**
 * `spoken.library` queries (D2, D4): home's shelves, a category listed across the person's
 * libraries, an item with its books or episodes, and search.
 */
import {
	findAsSaid,
	meantBy,
	PluginError,
	RestError,
	type RestQuery,
	type SpokenDetail,
	type SpokenItem,
	type SpokenQueries,
	type SpokenShelf,
	type SpokenShelfKind,
} from "@skyhold/sdk";
import { filter, type AbsApi } from "./api";
import type { Connection } from "./connection";
import {
	authorItem,
	bookItem,
	chaptersOf,
	episodeItem,
	listedItem,
	paragraphs,
	podcastItem,
	seriesItem,
	type AAuthor,
	type AItem,
	type ASeries,
} from "./mapping";

interface Paged<T> {
	results?: T[];
	total?: number;
}

interface ItemSort {
	sort: string;
	desc?: boolean;
}
const TITLE_SORT: ItemSort = { sort: "media.metadata.title" };
const ITEM_SORT: Record<string, ItemSort> = {
	title: TITLE_SORT,
	author: { sort: "media.metadata.authorName" },
	added: { sort: "addedAt", desc: true },
	listened: { sort: "progress", desc: true },
};

interface SearchResult {
	book?: Array<{ libraryItem?: AItem }>;
	series?: Array<{ series?: ASeries; books?: AItem[] }>;
	authors?: AAuthor[];
	podcast?: Array<{ libraryItem?: AItem }>;
	episodes?: Array<{ libraryItem?: AItem }>;
}

/** The most that a word is looked up for, when what was said found nothing. */
const MAX_BY_WORD = 100;

/** Everything that says which book, author or episode it is. */
const textOf = ({ title, authors, series, podcast }: SpokenItem) =>
	[
		title,
		...(authors ?? []),
		...(series ?? []).map(({ name }) => name),
		podcast?.title ?? "",
	].join(" ");

export function createLibrary(conn: Connection) {
	async function home(
		p: SpokenQueries["spoken.home"]["params"],
	): Promise<SpokenQueries["spoken.home"]["result"]> {
		const limit = p.limit ?? 12;
		return conn.call("Reading home", async (a) => {
			await conn.fresh();
			const visible = new Set(conn.libraries.map((l) => l.id));
			const inProgress = await a.get<{ libraryItems?: AItem[] }>(
				"/api/me/items-in-progress",
				{ limit: limit * 2 },
			);
			const shelves = new Map<SpokenShelfKind, SpokenItem[]>();
			const add = (kind: SpokenShelfKind, items: SpokenItem[]) =>
				shelves.set(kind, [...(shelves.get(kind) ?? []), ...items]);
			add(
				"continue",
				(inProgress.libraryItems ?? [])
					.filter((li) => !li.libraryId || visible.has(li.libraryId))
					.map((li) => listedItem(li, conn.progress))
					.filter((i) => i.kind !== "podcast"),
			);
			// One library's shelves failing leaves the rest of home (fails soft).
			const personal = await Promise.allSettled(
				conn.libraries.map((l) =>
					a.get<Array<{ id?: string; entities?: AItem[] }>>(
						`/api/libraries/${l.id}/personalized`,
						{ limit },
					),
				),
			);
			for (const r of personal) {
				if (r.status !== "fulfilled" || !Array.isArray(r.value)) continue;
				for (const shelf of r.value) {
					const kind: SpokenShelfKind | undefined =
						shelf.id === "continue-series"
							? "next-in-series"
							: shelf.id === "newest-episodes"
								? "newest-episodes"
								: shelf.id === "recently-added"
									? "recently-added"
									: undefined;
					if (kind && Array.isArray(shelf.entities))
						add(
							kind,
							shelf.entities.map((li) => listedItem(li, conn.progress)),
						);
				}
			}
			const order: SpokenShelfKind[] = [
				"continue",
				"next-in-series",
				"newest-episodes",
				"recently-added",
			];
			const out: SpokenShelf[] = [];
			for (const kind of order) {
				const items = shelves.get(kind) ?? [];
				if (kind === "continue")
					items.sort(
						(x, y) =>
							Date.parse(y.progress?.lastListenedAt ?? "") -
								Date.parse(x.progress?.lastListenedAt ?? "") || 0,
					);
				if (kind === "newest-episodes")
					items.sort(
						(x, y) =>
							Date.parse(y.publishedAt ?? y.addedAt ?? "") -
								Date.parse(x.publishedAt ?? x.addedAt ?? "") || 0,
					);
				if (items.length) out.push({ kind, items: items.slice(0, limit) });
			}
			return { shelves: out };
		});
	}

	async function list(
		p: SpokenQueries["spoken.list"]["params"],
	): Promise<SpokenQueries["spoken.list"]["result"]> {
		const libs = p.kind === "podcast" ? conn.podcasts() : conn.books();
		const limit = p.limit ?? 60;
		const [li, page] = (p.cursor ?? "0.0").split(".").map(Number) as [
			number,
			number,
		];
		const lib = libs[li];
		if (!lib || !Number.isInteger(page) || page < 0) return { items: [] };
		return conn.call("Reading a list", async (a) => {
			if (p.kind === "audiobook") await conn.fresh();
			const base: RestQuery = { limit, page };
			let items: SpokenItem[];
			let total: number;
			if (p.kind === "author") {
				const r = await a.get<Paged<AAuthor>>(
					`/api/libraries/${lib.id}/authors`,
					{
						...base,
						sort: p.sort === "added" ? "addedAt" : "name",
						...(p.sort === "added" ? { desc: 1 } : {}),
					},
				);
				items = (r.results ?? []).map(authorItem);
				total = r.total ?? 0;
			} else if (p.kind === "series") {
				const r = await a.get<Paged<ASeries>>(
					`/api/libraries/${lib.id}/series`,
					{
						...base,
						sort: p.sort === "added" ? "addedAt" : "name",
						...(p.sort === "added" ? { desc: 1 } : {}),
					},
				);
				items = (r.results ?? []).map(seriesItem);
				total = r.total ?? 0;
			} else {
				const sort = ITEM_SORT[p.sort ?? "title"] ?? TITLE_SORT;
				const r = await a.get<Paged<AItem>>(`/api/libraries/${lib.id}/items`, {
					...base,
					minified: 1,
					sort:
						p.kind === "podcast" && sort.sort !== "addedAt"
							? "media.metadata.title"
							: sort.sort,
					...(sort.desc ? { desc: 1 } : {}),
					...(p.finished !== undefined && p.kind === "audiobook"
						? {
								filter: filter(
									"progress",
									p.finished ? "finished" : "not-finished",
								),
							}
						: {}),
				});
				items = (r.results ?? []).map((i) =>
					p.kind === "podcast" ? podcastItem(i) : bookItem(i, conn.progress),
				);
				total = r.total ?? 0;
			}
			const more = (page + 1) * limit < total;
			const next = more
				? `${li}.${page + 1}`
				: li + 1 < libs.length
					? `${li + 1}.0`
					: undefined;
			return {
				items: items.slice(0, 200),
				...(next ? { next } : {}),
				...(libs.length === 1 ? { total } : {}),
			};
		});
	}

	async function itemQuery(
		p: SpokenQueries["spoken.item"]["params"],
	): Promise<SpokenQueries["spoken.item"]["result"]> {
		const id = p.id;
		const who = { owner: conn.owner() };
		return conn.call("Reading an item", async (a) => {
			// Opening an item reads the person's progress, so a phone's place shows up (Updates).
			await conn.fresh(10_000);
			if (id.startsWith("author:")) {
				const authorId = id.slice(7);
				const author = await a.get<AAuthor>(
					`/api/authors/${encodeURIComponent(authorId)}`,
				);
				const children = await booksBy(a, authorId, 500);
				return {
					item: { ...authorItem(author), count: children.length },
					children: children.slice(0, 2000),
					...who,
				};
			}
			if (id.startsWith("series:")) {
				const seriesId = id.slice(7);
				for (const lib of conn.books()) {
					let series: ASeries;
					try {
						series = await a.get<ASeries>(
							`/api/libraries/${lib.id}/series/${encodeURIComponent(seriesId)}`,
						);
					} catch (error) {
						if (error instanceof RestError && error.kind === "not-found")
							continue;
						throw error;
					}
					const r = await a.get<Paged<AItem>>(
						`/api/libraries/${lib.id}/items`,
						{
							minified: 1,
							limit: 500,
							sort: "sequence",
							filter: filter("series", seriesId),
						},
					);
					const books = r.results ?? [];
					const children = books.map((i) => bookItem(i, conn.progress));
					return {
						item: {
							...seriesItem({ ...series, books }),
							count: children.length,
						},
						children: children.slice(0, 2000),
						...who,
					};
				}
				throw new PluginError("not-found", "No such series");
			}
			const at = id.indexOf("/");
			const itemId = at < 0 ? id : id.slice(0, at);
			const episodeId = at < 0 ? undefined : id.slice(at + 1);
			const li = await a.get<AItem>(
				`/api/items/${encodeURIComponent(itemId)}`,
				{ expanded: 1, include: "progress" },
			);
			if (li.libraryId && !conn.libraries.some((l) => l.id === li.libraryId))
				throw new PluginError("not-found", "Not in this person's libraries");
			if (li.mediaType === "podcast") {
				const episodes = (li.media?.episodes ?? []).filter(
					(e) => e && typeof e.id === "string",
				);
				if (episodeId) {
					const ep = episodes.find((e) => e.id === episodeId);
					if (!ep) throw new PluginError("not-found", "No such episode");
					const item = episodeItem(li, ep, conn.progress);
					const chapters = chaptersOf(ep.chapters, item.durationSec);
					const description = paragraphs(ep.description);
					const detail: SpokenDetail = {
						...item,
						...(chapters ? { chapters } : {}),
						...(description.length ? { description } : {}),
					};
					return { item: detail, children: [], ...who };
				}
				const children = episodes
					.map((e) => episodeItem(li, e, conn.progress))
					.filter((e) => e.playable)
					.sort(
						(x, y) =>
							Date.parse(y.publishedAt ?? y.addedAt ?? "") -
								Date.parse(x.publishedAt ?? x.addedAt ?? "") || 0,
					);
				const description = paragraphs(li.media?.metadata?.description);
				return {
					item: {
						...podcastItem(li),
						count: children.length,
						...(description.length ? { description } : {}),
					},
					children: children.slice(0, 2000),
					...who,
				};
			}
			if (episodeId) throw new PluginError("not-found", "No such episode");
			const item = bookItem(li, conn.progress);
			const chapters = chaptersOf(li.media?.chapters, item.durationSec);
			const description = paragraphs(li.media?.metadata?.description);
			return {
				item: {
					...item,
					...(chapters ? { chapters } : {}),
					...(description.length ? { description } : {}),
				},
				children: [],
				...who,
			};
		});
	}

	/** An author's books, by title, over all of the person's libraries. */
	async function booksBy(
		a: AbsApi,
		authorId: string,
		limit: number,
	): Promise<SpokenItem[]> {
		const books: SpokenItem[] = [];
		for (const lib of conn.books()) {
			const r = await a.get<Paged<AItem>>(`/api/libraries/${lib.id}/items`, {
				minified: 1,
				limit,
				sort: "media.metadata.title",
				filter: filter("authors", authorId),
			});
			books.push(...(r.results ?? []).map((i) => bookItem(i, conn.progress)));
		}
		return books;
	}

	/** What Audiobookshelf finds: only a text as it is written, in a title or in a name. */
	async function lookUp(
		a: AbsApi,
		q: string,
		limit: number,
	): Promise<SpokenItem[]> {
		const out: SpokenItem[] = [];
		for (const lib of conn.libraries) {
			const r = await a.get<SearchResult>(`/api/libraries/${lib.id}/search`, {
				q,
				limit,
			});
			for (const m of r.book ?? [])
				if (m.libraryItem) out.push(bookItem(m.libraryItem, conn.progress));
			for (const m of r.authors ?? []) if (m?.id) out.push(authorItem(m));
			for (const m of r.series ?? [])
				if (m.series?.id)
					out.push(seriesItem({ ...m.series, books: m.books ?? [] }));
			for (const m of r.podcast ?? [])
				if (m.libraryItem) out.push(podcastItem(m.libraryItem));
			for (const m of r.episodes ?? [])
				if (m.libraryItem?.recentEpisode)
					out.push(
						episodeItem(
							m.libraryItem,
							m.libraryItem.recentEpisode,
							conn.progress,
						),
					);
		}
		return out;
	}

	async function search(
		p: SpokenQueries["spoken.search"]["params"],
	): Promise<SpokenQueries["spoken.search"]["result"]> {
		const limit = p.limit ?? 25;
		return conn.call("Searching", async (a) => {
			const found = await findAsSaid(
				p.text,
				(q, byWord) => lookUp(a, q, byWord ? MAX_BY_WORD : limit),
				textOf,
			);
			// Whoever asks for an author wants the books, and is not told of them by the search.
			const authors = found.filter(({ kind }) => kind === "author");
			const [author, another] = meantBy(p.text, authors, ({ title }) => title);
			const ids = new Set(found.map(({ id }) => id));
			const books =
				author && !another
					? await booksBy(a, author.id.slice("author:".length), limit)
					: [];
			const items = [...found, ...books.filter(({ id }) => !ids.has(id))];
			return { items: items.slice(0, 200) };
		});
	}

	return { home, list, item: itemQuery, search };
}
