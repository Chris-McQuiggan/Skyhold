/**
 * `video.library` (D2-D5): the user's libraries, published with what this instance offers, and
 * the Watch widget's queries: home, a library's items, an item with its seasons or episodes,
 * and search.
 */
import {
	PluginError,
	type MediaKind,
	type MediaLibraryState,
	type VideoItem,
	type VideoLibrary,
	type VideoLibraryState,
	type VideoQueries,
} from "@skyhold/sdk";
import type { Connection } from "./connection";
import type { LiveTv } from "./live-tv";
import {
	normaliseId,
	videoItem,
	videoItems,
	type JItem,
	type JQueryResult,
} from "./mapping";

const VIDEO_FIELDS =
	"Overview,Genres,ParentId,DateCreated,PremiereDate,ProductionYear,OfficialRating,RunTimeTicks";

const LIB_KIND: Record<string, VideoLibrary["kind"]> = {
	movies: "films",
	tvshows: "series",
	homevideos: "films",
	musicvideos: "films",
};

export function createVideoLibrary(conn: Connection, tv: LiveTv) {
	function libraries(): VideoLibrary[] {
		const out: VideoLibrary[] = conn.views.flatMap((v) => {
			const kind = LIB_KIND[v.CollectionType ?? ""];
			return kind
				? [
						{
							id: normaliseId(v.Id),
							name: (v.Name ?? "").slice(0, 200),
							kind,
							...(v.ChildCount !== undefined ? { count: v.ChildCount } : {}),
						},
					]
				: [];
		});
		if (tv.available && !conn.kids())
			out.push({ id: "recordings", name: "Recordings", kind: "recordings" });
		return out.slice(0, 100);
	}

	/** Publish `video.library`, and `media.library` where music is on and the user has any. */
	function publish(): void {
		const { ctx, settings } = conn;
		if (!ctx || !settings) return;
		const state: VideoLibraryState = {
			version: 1,
			libraries: libraries(),
			presentation: settings.presentation,
			features: { search: settings.search, record: tv.canRecord() },
			access: conn.notAllowed ? conn.access() : { allowed: true },
			updatedAt: new Date(conn.now()).toISOString(),
		};
		ctx.publish("video.library", state);
		if (settings.music) {
			const music = conn.views.some((v) => v.CollectionType === "music");
			const books = conn.views.some((v) => v.CollectionType === "books");
			if (music || books) {
				const media: MediaLibraryState = {
					version: 1,
					categories: [
						...(music
							? (["artist", "album", "playlist", "track"] as MediaKind[])
							: []),
						...(books ? (["audiobook"] as MediaKind[]) : []),
					],
					features: { searchSources: false },
					updatedAt: new Date(conn.now()).toISOString(),
				};
				ctx.publish("media.library", media);
			}
		}
	}

	/**
	 * Several requests for one answer: a part that fails gives its empty value, so one slow
	 * section (say recordings) does not empty the whole page. `settle` throws only when every
	 * part failed.
	 */
	function parts(what: string) {
		const failures: unknown[] = [];
		let count = 0;
		return {
			part<T>(request: Promise<T>, empty: T): Promise<T> {
				count++;
				return request.catch((error) => {
					failures.push(error);
					return empty;
				});
			},
			settle(): void {
				if (failures.length && failures.length === count) throw failures[0];
				for (const f of failures) conn.logError(`${what} (one section)`, f);
			},
		};
	}

	async function home(
		p: VideoQueries["video.home"]["params"],
	): Promise<VideoQueries["video.home"]["result"]> {
		const limit = p.limit ?? 20;
		const userId = conn.userId();
		return conn.call("Reading home", async (a) => {
			const some = parts("Reading home");
			const none: JQueryResult = { Items: [] };
			const [resume, nextUp, latest, recorded] = await Promise.all([
				some.part(
					a.get<JQueryResult>("/UserItems/Resume", {
						userId,
						mediaTypes: "Video",
						limit,
						fields: VIDEO_FIELDS,
						enableUserData: true,
					}),
					none,
				),
				some.part(
					a.get<JQueryResult>("/Shows/NextUp", {
						userId,
						limit,
						fields: VIDEO_FIELDS,
						enableUserData: true,
					}),
					none,
				),
				some.part(
					a.get<JItem[]>("/Items/Latest", {
						userId,
						includeItemTypes: "Movie,Episode,Series",
						limit,
						fields: VIDEO_FIELDS,
						enableUserData: true,
					}),
					[],
				),
				tv.available && !conn.kids()
					? some.part(
							a.get<JQueryResult>("/LiveTv/Recordings", {
								userId,
								isInProgress: false,
								limit,
								fields: VIDEO_FIELDS,
								enableUserData: true,
								enableTotalRecordCount: false,
							}),
							none,
						)
					: Promise.resolve(none),
			]);
			some.settle();
			return {
				continueWatching: videoItems(resume.Items ?? []).slice(0, limit),
				nextUp: videoItems(nextUp.Items ?? []).slice(0, limit),
				recentlyAdded: videoItems(latest ?? []).slice(0, limit),
				recentlyRecorded: videoItems(recorded.Items ?? [], true).slice(
					0,
					limit,
				),
			};
		});
	}

	async function list(
		p: VideoQueries["video.list"]["params"],
	): Promise<VideoQueries["video.list"]["result"]> {
		const limit = p.limit ?? 60;
		const start = p.cursor ? Number(p.cursor) || 0 : 0;
		if (p.library === "recordings") {
			if (!tv.available || conn.kids()) return { items: [] };
			return conn.call("Listing recordings", async (a) => {
				const r = await a.get<JQueryResult>("/LiveTv/Recordings", {
					userId: conn.userId(),
					isInProgress: false,
					startIndex: start,
					limit,
					fields: VIDEO_FIELDS,
					enableUserData: true,
					enableTotalRecordCount: true,
				});
				const items = videoItems(r.Items ?? [], true);
				const total = r.TotalRecordCount ?? items.length;
				return {
					items,
					total,
					...(start + limit < total ? { next: String(start + limit) } : {}),
				};
			});
		}
		const view = conn.views.find(
			(v) => normaliseId(v.Id) === normaliseId(p.library),
		);
		if (!view) throw new PluginError("not-found", "No such library");
		const kind = LIB_KIND[view.CollectionType ?? ""];
		const sortBy = {
			name: "SortName",
			added: "DateCreated,SortName",
			released: "PremiereDate,ProductionYear,SortName",
		}[p.sort ?? "name"];
		return conn.call("Listing a library", async (a) => {
			const [r, genres] = await Promise.all([
				a.get<JQueryResult>("/Items", {
					userId: conn.userId(),
					parentId: normaliseId(view.Id),
					recursive: true,
					includeItemTypes:
						kind === "series"
							? "Series"
							: view.CollectionType === "homevideos"
								? "Video"
								: "Movie",
					sortBy,
					sortOrder: p.sort && p.sort !== "name" ? "Descending" : "Ascending",
					...(p.genre ? { genres: p.genre } : {}),
					startIndex: start,
					limit,
					fields: VIDEO_FIELDS,
					enableUserData: true,
					enableTotalRecordCount: true,
					imageTypeLimit: 1,
				}),
				start === 0
					? a
							.get<JQueryResult>("/Genres", {
								userId: conn.userId(),
								parentId: normaliseId(view.Id),
								sortBy: "SortName",
							})
							.catch(() => ({ Items: [] }))
					: Promise.resolve(null),
			]);
			const items = videoItems(r.Items ?? []);
			const total = r.TotalRecordCount ?? items.length;
			return {
				items,
				total,
				...(start + limit < total ? { next: String(start + limit) } : {}),
				...(genres
					? {
							genres: (genres.Items ?? [])
								.map((g) => g.Name ?? "")
								.filter(Boolean)
								.slice(0, 500),
						}
					: {}),
			};
		});
	}

	async function item(
		p: VideoQueries["video.item"]["params"],
	): Promise<VideoQueries["video.item"]["result"]> {
		const id = normaliseId(p.id);
		return conn.call("Reading an item", async (a) => {
			const userId = conn.userId();
			const raw = await a.get<JItem>(`/Items/${id}`, { userId });
			const v = videoItem(raw);
			if (!v) throw new PluginError("not-found", "Not a video");
			let children: VideoItem[] = [];
			let nextUp: string | undefined;
			if (raw.Type === "Series") {
				const [below, next] = await Promise.all([
					p.episodes
						? a.get<JQueryResult>(`/Shows/${id}/Episodes`, {
								userId,
								fields: VIDEO_FIELDS,
								enableUserData: true,
							})
						: a.get<JQueryResult>(`/Shows/${id}/Seasons`, {
								userId,
								enableUserData: true,
							}),
					a.get<JQueryResult>("/Shows/NextUp", {
						userId,
						seriesId: id,
						limit: 1,
					}),
				]);
				children = videoItems(below.Items ?? []);
				const n = next.Items?.[0];
				if (n) nextUp = normaliseId(n.Id);
			} else if (raw.Type === "Season" && raw.SeriesId) {
				const r = await a.get<JQueryResult>(
					`/Shows/${normaliseId(raw.SeriesId)}/Episodes`,
					{
						userId,
						seasonId: id,
						fields: VIDEO_FIELDS,
						enableUserData: true,
					},
				);
				children = videoItems(r.Items ?? []);
				nextUp = children.find((c) => c.playable && !c.played)?.id;
			}
			return {
				item: v,
				children: children.slice(0, 2000),
				...(nextUp ? { nextUp } : {}),
			};
		});
	}

	async function search(
		p: VideoQueries["video.search"]["params"],
	): Promise<VideoQueries["video.search"]["result"]> {
		if (!conn.s.search)
			throw new PluginError("not-allowed", "Search is off here");
		return conn.call("Searching", async (a) => {
			const r = await a.get<JQueryResult>("/Items", {
				userId: conn.userId(),
				searchTerm: p.text.trim(),
				recursive: true,
				includeItemTypes: conn.kids()
					? "Movie,Series"
					: "Movie,Series,Episode,Video",
				limit: p.limit ?? 40,
				fields: VIDEO_FIELDS,
				enableUserData: true,
				imageTypeLimit: 1,
			});
			return { items: videoItems(r.Items ?? []) };
		});
	}

	return { publish, home, list, item, search };
}
