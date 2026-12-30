/**
 * A fake Audiobookshelf server for tests: a `fetch` answering the endpoints the plugin uses from
 * in-memory data shaped like Audiobookshelf 2.37/2.38 responses. Field names follow the server's
 * source (`LibraryController`, `LibraryItemController`, `MeController`, `PlaybackSessionManager`,
 * `PlaybackSession.toJSONForClient`, `Book`/`Podcast`/`PodcastEpisode` `toOldJSON*` and
 * `User.toOldJSONForBrowser`). No real keys, users or personal libraries.
 */
import type { AListening, AProgress } from "../src/mapping";

export const BASE = "http://books.test";
/** Not real keys: a JWT-shaped string (its payload has no `exp`) and plain strings. */
export const KEY = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(
	JSON.stringify({ userId: "u-sam", keyId: "k1", type: "api" }),
).toString("base64url")}.c2lnbmF0dXJl`;
export const ADMIN_KEY = "admin-key-not-real";
export const REVOKED_KEY = "revoked-key-not-real";
/** A key that expires; `admin` makes the fake treat its user as an administrator. */
export const expiringKey = (expMs: number, admin = false) =>
	`eyJhbGciOiJIUzI1NiJ9.${Buffer.from(
		JSON.stringify({
			userId: "u-sam",
			exp: Math.floor(expMs / 1000),
			...(admin ? { admin: true } : {}),
		}),
	).toString("base64url")}.c2ln`;

export const AUDIO_A = Uint8Array.from({ length: 3000 }, (_, i) => i % 251);
export const AUDIO_B = Uint8Array.from(
	{ length: 2000 },
	(_, i) => (i * 7) % 251,
);
const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

interface Book {
	id: string;
	title: string;
	author: { id: string; name: string };
	narrators: string[];
	series?: { id: string; name: string; sequence: string };
	files: Array<{
		ino: string;
		duration: number;
		mimeType: string;
		codec: string;
	}>;
	chapters: Array<{ id: number; start: number; end: number; title: string }>;
	addedAt: number;
	cover: boolean;
	description?: string;
}

export interface FakeAbs {
	fetch: typeof fetch;
	version: string;
	/** Every request's method and path (no query, no headers). */
	calls: string[];
	syncs: Array<{ session: string; body: Record<string, unknown> }>;
	closes: Array<{ session: string; body: Record<string, unknown> }>;
	patches: Array<{ path: string; body: Record<string, unknown> }>;
	plays: Array<{ path: string; body: Record<string, unknown> }>;
	progress: AProgress[];
	/** How far the server's clock is from the hub's. */
	clockMs: number;
	/** Listening sessions, newest first, by item path. */
	listening: Record<string, AListening[]>;
	/** The server is unreachable. */
	offline: boolean;
	/** Sessions the server has forgotten (a restart). */
	forget(): void;
	/** Headers of the last file request. */
	lastRange?: string | null;
	auth: string[];
}

export function fakeAbs(): FakeAbs {
	const t0 = Date.parse("2026-11-01T10:00:00Z");
	const books: Book[] = [
		{
			id: "book-1",
			title: "The Hobbit",
			author: { id: "au-1", name: "J. R. R. Tolkien" },
			narrators: ["Andy Serkis"],
			series: { id: "se-1", name: "Middle-earth", sequence: "1" },
			files: [
				{ ino: "f1", duration: 1000, mimeType: "audio/mpeg", codec: "mp3" },
				{ ino: "f2", duration: 800, mimeType: "audio/mpeg", codec: "mp3" },
			],
			chapters: [
				{ id: 0, start: 0, end: 900, title: "An Unexpected Party" },
				{ id: 1, start: 900, end: 1800, title: "Roast Mutton" },
			],
			addedAt: t0,
			cover: true,
			description:
				"<p>In a hole in the ground <b>there lived</b> a hobbit.</p><p>Not a nasty&nbsp;hole.</p>",
		},
		{
			id: "book-2",
			title: "The Two Towers",
			author: { id: "au-1", name: "J. R. R. Tolkien" },
			narrators: [],
			series: { id: "se-1", name: "Middle-earth", sequence: "2" },
			files: [
				{ ino: "f3", duration: 3600, mimeType: "audio/mp4", codec: "aac" },
			],
			chapters: [],
			addedAt: t0 + 86_400_000,
			cover: false,
		},
		{
			id: "book-3",
			title: "Lossless",
			author: { id: "au-2", name: "A. Writer" },
			narrators: [],
			files: [
				{ ino: "f4", duration: 600, mimeType: "audio/mp4", codec: "alac" },
			],
			chapters: [],
			addedAt: t0 + 2 * 86_400_000,
			cover: false,
		},
	];
	const podcast = {
		id: "pod-1",
		title: "The Kitchen Podcast",
		author: "Kitchen Radio",
		episodes: [
			{
				id: "ep-1",
				title: "Episode 111",
				publishedAt: t0 + 3 * 86_400_000,
				duration: 1500,
				downloaded: true,
				description: '<p>Bread. <a href="https://example.test">Link</a></p>',
			},
			{
				id: "ep-2",
				title: "Episode 112",
				publishedAt: t0 + 10 * 86_400_000,
				duration: 1800,
				downloaded: true,
				description: "",
			},
			{
				id: "ep-3",
				title: "Episode 113 (not downloaded)",
				publishedAt: t0 + 11 * 86_400_000,
				duration: 1700,
				downloaded: false,
				description: "",
			},
		],
	};

	const fake: FakeAbs = {
		fetch: null as unknown as typeof fetch,
		version: "2.37.1",
		calls: [],
		syncs: [],
		closes: [],
		patches: [],
		plays: [],
		offline: false,
		auth: [],
		clockMs: 0,
		listening: {},
		progress: [
			{
				libraryItemId: "book-1",
				episodeId: null,
				currentTime: 1200,
				duration: 1800,
				isFinished: false,
				lastUpdate: t0 + 5 * 86_400_000,
			},
			{
				libraryItemId: "pod-1",
				episodeId: "ep-1",
				currentTime: 1500,
				duration: 1500,
				isFinished: true,
				lastUpdate: t0 + 4 * 86_400_000,
			},
		],
		forget: () => sessions.clear(),
	};
	const sessions = new Map<string, { item: string; episode?: string }>();
	let sessionSeq = 0;

	const minifiedBook = (b: Book, withSeries = false) => ({
		id: b.id,
		libraryId: "lib-books",
		mediaType: "book",
		addedAt: b.addedAt,
		isMissing: false,
		isInvalid: false,
		media: {
			id: `m-${b.id}`,
			coverPath: b.cover ? `/metadata/items/${b.id}/cover.jpg` : null,
			numTracks: b.files.length,
			numAudioFiles: b.files.length,
			numChapters: b.chapters.length,
			duration: b.files.reduce((n, f) => n + f.duration, 0),
			metadata: {
				title: b.title,
				authorName: b.author.name,
				narratorName: b.narrators.join(", "),
				seriesName: b.series ? `${b.series.name} #${b.series.sequence}` : "",
				description: b.description ?? null,
				...(withSeries && b.series ? { series: b.series } : {}),
			},
		},
	});
	const expandedBook = (b: Book) => {
		const m = minifiedBook(b);
		let offset = 0;
		return {
			...m,
			media: {
				...m.media,
				metadata: {
					...m.media.metadata,
					authors: [b.author],
					narrators: b.narrators,
					series: b.series ? [b.series] : [],
				},
				chapters: b.chapters,
				tracks: b.files.map((f, i) => {
					const t = {
						index: i + 1,
						startOffset: offset,
						duration: f.duration,
						contentUrl: `/api/items/${b.id}/file/${f.ino}`,
						mimeType: f.mimeType,
					};
					offset += f.duration;
					return t;
				}),
			},
			userMediaProgress:
				fake.progress.find((p) => p.libraryItemId === b.id && !p.episodeId) ??
				null,
		};
	};
	const episodeJson = (e: (typeof podcast.episodes)[number]) => ({
		libraryItemId: podcast.id,
		podcastId: "pm-1",
		id: e.id,
		title: e.title,
		description: e.description,
		pubDate: new Date(e.publishedAt).toUTCString(),
		publishedAt: e.publishedAt,
		addedAt: e.publishedAt + 3_600_000,
		chapters: [],
		audioFile: e.downloaded
			? { duration: e.duration, mimeType: "audio/mpeg" }
			: null,
		duration: e.duration,
	});
	const podcastItemJson = (expanded: boolean) => ({
		id: podcast.id,
		libraryId: "lib-pods",
		mediaType: "podcast",
		addedAt: t0,
		media: {
			id: "pm-1",
			coverPath: `/metadata/items/${podcast.id}/cover.jpg`,
			numEpisodes: podcast.episodes.filter((e) => e.downloaded).length,
			metadata: {
				title: podcast.title,
				author: podcast.author,
				description: "<p>Cooking, mostly.</p>",
			},
			...(expanded
				? {
						episodes: podcast.episodes
							.filter((e) => e.downloaded || true)
							.map(episodeJson)
							.filter((e) => e.audioFile),
					}
				: {}),
		},
	});
	/** As a search and the shelves have it: without its episodes, so that it seems to have none. */
	const podcastAlone = () => {
		const item = podcastItemJson(false);
		return { ...item, media: { ...item.media, numEpisodes: 0, episodes: [] } };
	};
	const withEpisode = (e: (typeof podcast.episodes)[number]) => ({
		...podcastItemJson(false),
		recentEpisode: episodeJson(e),
	});
	const user = (type: string) => ({
		id: "u-sam",
		username: "sam",
		type,
		token: "legacy-token-not-real",
		isActive: true,
		mediaProgress: fake.progress,
		permissions: { accessAllLibraries: true },
		librariesAccessible: [],
	});

	const json = (body: unknown, status = 200) =>
		new Response(JSON.stringify(body), {
			status,
			headers: { "content-type": "application/json" },
		});
	const status = (s: number) =>
		new Response(s === 200 ? "OK" : "", { status: s });
	const decode = (f: string | null) => {
		if (!f) return null;
		const [group, value] = [
			f.slice(0, f.indexOf(".")),
			f.slice(f.indexOf(".") + 1),
		];
		return {
			group,
			value: Buffer.from(decodeURIComponent(value), "base64").toString(),
		};
	};

	fake.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const u = new URL(String(input));
		const method = init?.method ?? "GET";
		fake.calls.push(`${method} ${u.pathname}`);
		if (fake.offline)
			throw new TypeError("fetch failed", {
				cause: { code: "ECONNREFUSED" },
			});
		const headers = (init?.headers ?? {}) as Record<string, string>;
		const auth = headers.Authorization ?? "";
		fake.auth.push(auth);
		if (u.pathname === "/status")
			return json({
				app: "audiobookshelf",
				serverVersion: fake.version,
				isInit: true,
			});
		const key = auth.replace(/^Bearer /, "");
		if (key === REVOKED_KEY || !key) return status(401);
		const admin =
			key === ADMIN_KEY ||
			(() => {
				try {
					const part = key.split(".")[1] ?? "";
					return (
						JSON.parse(Buffer.from(part, "base64url").toString()).admin === true
					);
				} catch {
					return false;
				}
			})();
		const body = init?.body
			? (JSON.parse(String(init.body)) as Record<string, unknown>)
			: {};
		const p = u.pathname;
		const q = u.searchParams;
		let m: RegExpExecArray | null;

		if (p === "/api/me") return json(user(admin ? "admin" : "user"));
		if (p === "/api/libraries")
			return json({
				libraries: [
					{ id: "lib-books", name: "Books", mediaType: "book" },
					{ id: "lib-pods", name: "Podcasts", mediaType: "podcast" },
					{ id: "lib-other", name: "Other", mediaType: "video" },
				],
			});
		if (p === "/api/me/items-in-progress") {
			const items = fake.progress
				.filter((x) => !x.isFinished && (x.currentTime ?? 0) > 0)
				.map((x) => {
					if (x.episodeId) {
						const e = podcast.episodes.find((y) => y.id === x.episodeId)!;
						return { ...withEpisode(e), progressLastUpdate: x.lastUpdate };
					}
					const b = books.find((y) => y.id === x.libraryItemId)!;
					return { ...minifiedBook(b), progressLastUpdate: x.lastUpdate };
				});
			return json({ libraryItems: items });
		}
		if ((m = /^\/api\/libraries\/([^/]+)\/personalized$/.exec(p))) {
			if (m[1] === "lib-books")
				return json([
					{
						id: "continue-series",
						type: "book",
						entities: [minifiedBook(books[1]!, true)],
					},
					{
						id: "recently-added",
						type: "book",
						entities: [...books].reverse().map((b) => minifiedBook(b)),
					},
				]);
			return json([
				{
					id: "newest-episodes",
					type: "episode",
					entities: podcast.episodes
						.filter((e) => e.downloaded)
						.reverse()
						.map(withEpisode),
				},
			]);
		}
		if ((m = /^\/api\/libraries\/([^/]+)\/items$/.exec(p))) {
			const limit = Number(q.get("limit") ?? 0);
			const page = Number(q.get("page") ?? 0);
			if (m[1] === "lib-pods")
				return json({
					results: [podcastItemJson(false)],
					total: 1,
					limit,
					page,
				});
			let list = [...books];
			const f = decode(q.get("filter"));
			if (f?.group === "series")
				list = list
					.filter((b) => b.series?.id === f.value)
					.sort((a, b) => a.series!.sequence.localeCompare(b.series!.sequence));
			if (f?.group === "authors")
				list = list.filter((b) => b.author.id === f.value);
			if (f?.group === "progress") {
				const done = (b: Book) =>
					fake.progress.some((x) => x.libraryItemId === b.id && x.isFinished);
				list = list.filter((b) =>
					f.value === "finished" ? done(b) : !done(b),
				);
			}
			if (q.get("sort") === "addedAt")
				list.sort((a, b) =>
					q.get("desc") === "1" ? b.addedAt - a.addedAt : a.addedAt - b.addedAt,
				);
			const slice = limit ? list.slice(page * limit, (page + 1) * limit) : list;
			return json({
				results: slice.map((b) => minifiedBook(b, f?.group === "series")),
				total: list.length,
				limit,
				page,
			});
		}
		if ((m = /^\/api\/libraries\/([^/]+)\/authors$/.exec(p)))
			return json({
				results: [
					{ id: "au-1", name: "J. R. R. Tolkien", numBooks: 2 },
					{ id: "au-2", name: "A. Writer", numBooks: 1 },
				],
				total: 2,
			});
		if ((m = /^\/api\/libraries\/([^/]+)\/series$/.exec(p)))
			return json({
				results: [
					{
						id: "se-1",
						name: "Middle-earth",
						books: books.filter((b) => b.series).map((b) => minifiedBook(b)),
					},
				],
				total: 1,
			});
		if ((m = /^\/api\/libraries\/([^/]+)\/series\/([^/]+)$/.exec(p)))
			return m[1] === "lib-books" && m[2] === "se-1"
				? json({ id: "se-1", name: "Middle-earth", libraryId: "lib-books" })
				: status(404);
		if ((m = /^\/api\/libraries\/([^/]+)\/search$/.exec(p))) {
			const text = (q.get("q") ?? "").toLowerCase();
			if (m[1] === "lib-pods")
				return json({
					podcast: podcast.title.toLowerCase().includes(text)
						? [{ libraryItem: podcastAlone() }]
						: [],
					episodes: podcast.episodes
						.filter((e) => e.title.toLowerCase().includes(text))
						.map((e) => ({ libraryItem: withEpisode(e) })),
					tags: [],
					genres: [],
				});
			return json({
				book: books
					.filter((b) => b.title.toLowerCase().includes(text))
					.map((b) => ({ libraryItem: minifiedBook(b) })),
				narrators: [],
				tags: [],
				genres: [],
				series: [],
				authors: books
					.filter((b) => b.author.name.toLowerCase().includes(text))
					.slice(0, 1)
					.map((b) => ({ ...b.author, numBooks: 2 })),
			});
		}
		if ((m = /^\/api\/authors\/([^/]+)$/.exec(p)))
			return m[1] === "au-1" || m[1] === "au-2"
				? json({
						id: m[1],
						name: m[1] === "au-1" ? "J. R. R. Tolkien" : "A. Writer",
					})
				: status(404);
		if ((m = /^\/api\/items\/([^/]+)\/cover$/.exec(p))) {
			const b = books.find((x) => x.id === m![1]);
			if ((b && b.cover) || m[1] === podcast.id)
				return new Response(jpeg, {
					headers: { "content-type": "image/jpeg" },
				});
			return status(404);
		}
		if ((m = /^\/api\/items\/([^/]+)\/file\/([^/]+)$/.exec(p))) {
			const bytes = m[2] === "f1" ? AUDIO_A : m[2] === "f2" ? AUDIO_B : null;
			if (!bytes) return status(404);
			const range = headers.Range ?? null;
			fake.lastRange = range;
			const r = /bytes=(\d+)-(\d*)/.exec(range ?? "");
			if (r) {
				const start = Number(r[1]);
				const end = r[2] ? Number(r[2]) : bytes.length - 1;
				return new Response(bytes.slice(start, end + 1), {
					status: 206,
					headers: {
						"content-type": "audio/mpeg",
						"content-range": `bytes ${start}-${end}/${bytes.length}`,
						"content-length": String(end - start + 1),
					},
				});
			}
			return new Response(bytes, {
				headers: {
					"content-type": "audio/mpeg",
					"content-length": String(bytes.length),
				},
			});
		}
		if ((m = /^\/api\/items\/([^/]+)\/play(?:\/([^/]+))?$/.exec(p))) {
			fake.plays.push({ path: p, body });
			const id = `ses-${++sessionSeq}`;
			sessions.set(id, { item: m[1]!, ...(m[2] ? { episode: m[2] } : {}) });
			const supported = (body.supportedMimeTypes as string[]) ?? [];
			if (m[2]) {
				const e = podcast.episodes.find((x) => x.id === m![2]);
				if (!e) return status(404);
				const prog = fake.progress.find((x) => x.episodeId === e.id);
				return json({
					id,
					libraryItemId: podcast.id,
					episodeId: e.id,
					mediaType: "podcast",
					duration: e.duration,
					playMethod: 0,
					startTime: prog?.isFinished ? 0 : (prog?.currentTime ?? 0),
					currentTime: prog?.isFinished ? 0 : (prog?.currentTime ?? 0),
					chapters: [],
					audioTracks: [
						{
							index: 1,
							startOffset: 0,
							duration: e.duration,
							contentUrl: `/api/items/${podcast.id}/file/f1`,
							mimeType: "audio/mpeg",
							codec: "mp3",
						},
					],
				});
			}
			const b = books.find((x) => x.id === m![1]);
			if (!b) return status(404);
			const prog = fake.progress.find(
				(x) => x.libraryItemId === b.id && !x.episodeId,
			);
			const start = prog?.isFinished ? 0 : (prog?.currentTime ?? 0);
			const direct = b.files.every((f) => supported.includes(f.mimeType));
			// The fake treats an ALAC file as the server would treat an unsupported type.
			const transcode =
				body.forceDirectPlay !== true &&
				(!direct || b.files.some((f) => f.codec === "alac"));
			let offset = 0;
			return json({
				id,
				libraryItemId: b.id,
				episodeId: null,
				mediaType: "book",
				duration: b.files.reduce((n, f) => n + f.duration, 0),
				playMethod: transcode ? 2 : 0,
				startTime: start,
				currentTime: start,
				chapters: b.chapters,
				audioTracks: transcode
					? [
							{
								index: 1,
								startOffset: 0,
								duration: 600,
								contentUrl: `/hls/${id}/output.m3u8`,
								mimeType: "application/vnd.apple.mpegurl",
							},
						]
					: b.files.map((f, i) => {
							const t = {
								index: i + 1,
								startOffset: offset,
								duration: f.duration,
								contentUrl: `/api/items/${b.id}/file/${f.ino}`,
								mimeType: f.mimeType,
								codec: f.codec,
							};
							offset += f.duration;
							return t;
						}),
			});
		}
		if ((m = /^\/api\/session\/([^/]+)\/(sync|close)$/.exec(p))) {
			if (!sessions.has(m[1]!)) return status(404);
			const s = sessions.get(m[1]!)!;
			(m[2] === "sync" ? fake.syncs : fake.closes).push({
				session: m[1]!,
				body,
			});
			if (body.currentTime !== undefined) {
				const existing = fake.progress.find(
					(x) =>
						x.libraryItemId === s.item &&
						(x.episodeId ?? undefined) === s.episode,
				);
				if (existing)
					Object.assign(existing, {
						currentTime: Number(body.currentTime),
						lastUpdate: Date.now() + fake.clockMs,
					});
				else
					fake.progress.push({
						libraryItemId: s.item,
						episodeId: s.episode ?? null,
						currentTime: Number(body.currentTime),
						isFinished: false,
						lastUpdate: Date.now() + fake.clockMs,
					});
			}
			if (m[2] === "close") sessions.delete(m[1]!);
			return status(200);
		}
		if ((m = /^\/api\/me\/item\/listening-sessions\/(.+)$/.exec(p)))
			return json({ sessions: fake.listening[m[1]!] ?? [] });
		if (
			(m = /^\/api\/me\/progress\/([^/]+)(?:\/([^/]+))?$/.exec(p)) &&
			method === "GET"
		) {
			const found = fake.progress.find(
				(x) =>
					x.libraryItemId === m![1] && (x.episodeId ?? undefined) === m![2],
			);
			return found ? json(found) : status(404);
		}
		if (
			(m = /^\/api\/me\/progress\/([^/]+)(?:\/([^/]+))?$/.exec(p)) &&
			method === "PATCH"
		) {
			fake.patches.push({ path: p, body });
			const existing = fake.progress.find(
				(x) =>
					x.libraryItemId === m![1] && (x.episodeId ?? undefined) === m![2],
			);
			if (existing) {
				// As the server does: clearing "finished" clears the place, and a place un-finishes.
				const update: Record<string, unknown> = {
					...body,
					lastUpdate: Date.now() + fake.clockMs,
				};
				if (body.isFinished === false && existing.isFinished)
					update.currentTime = 0;
				else if (
					body.isFinished === undefined &&
					body.currentTime !== existing.currentTime
				)
					update.isFinished = false;
				Object.assign(existing, update);
			} else
				fake.progress.push({
					libraryItemId: m[1]!,
					episodeId: m[2] ?? null,
					...(body as Partial<AProgress>),
				});
			return status(200);
		}
		if ((m = /^\/api\/items\/([^/]+)$/.exec(p))) {
			if (m[1] === podcast.id) return json(podcastItemJson(true));
			const b = books.find((x) => x.id === m![1]);
			return b ? json(expandedBook(b)) : status(404);
		}
		return status(404);
	}) as typeof fetch;
	return fake;
}
