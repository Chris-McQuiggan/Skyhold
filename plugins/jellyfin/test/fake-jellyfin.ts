/**
 * A fake Jellyfin server for tests: a `fetch` answering the endpoints the plugin uses from
 * in-memory data shaped like Jellyfin 12.4 responses (field names checked against
 * `fixtures/openapi-subset.json`, recorded from the 12.4.0 OpenAPI document). No real tokens,
 * users or personal media.
 */
import type { JItem, JSeriesTimer, JTimer, JUser } from "../src/mapping";

export const TOKEN = "test-token-not-real";
export const KIDS_TOKEN = "kids-token-not-real";
export const BASE = "http://jellyfin.test";

export const gid = (n: number) => n.toString(16).padStart(32, "0");

export const ID = {
	films: gid(1),
	shows: gid(2),
	music: gid(3),
	books: gid(4),
	livetv: gid(5),
	film: gid(10),
	film2: gid(11),
	series: gid(20),
	season: gid(21),
	ep1: gid(22),
	ep2: gid(23),
	recording: gid(30),
	artist: gid(40),
	album: gid(41),
	track1: gid(42),
	track2: gid(43),
	book: gid(50),
	ch1: gid(60),
	ch2: gid(61),
	hubUser: gid(90),
	kidUser: gid(91),
} as const;

const TICKS = 10_000_000;
const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
export const VIDEO = Uint8Array.from({ length: 4000 }, (_, i) => i % 251);
export const VTT = "WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n";

export function fixtures(nowMs = Date.now()) {
	const half = Math.floor(nowMs / 1_800_000) * 1_800_000;
	const at = (n: number) => new Date(half + n * 1_800_000).toISOString();
	const hub: JUser = {
		Id: ID.hubUser,
		Name: "Skyhold",
		Policy: {
			IsAdministrator: false,
			EnableLiveTvAccess: true,
			EnableLiveTvManagement: true,
			EnableAllFolders: true,
			AccessSchedules: [],
		},
		Configuration: {
			AudioLanguagePreference: "",
			SubtitleLanguagePreference: "",
		},
	};
	const kid: JUser = {
		Id: ID.kidUser,
		Name: "Kids",
		Policy: {
			IsAdministrator: false,
			EnableLiveTvAccess: true,
			EnableLiveTvManagement: false,
			EnableAllFolders: false,
			MaxParentalRating: 7,
			BlockUnratedItems: ["Movie", "Series", "Other"],
			AccessSchedules: [],
		},
	};
	const view = (id: string, name: string, type: string): JItem => ({
		Id: id,
		Name: name,
		Type: "CollectionFolder",
		CollectionType: type,
		ChildCount: 2,
	});
	const film: JItem = {
		Id: ID.film,
		Name: "The Lighthouse Keeper",
		Type: "Movie",
		ProductionYear: 2021,
		RunTimeTicks: 5400 * TICKS,
		OfficialRating: "PG",
		Overview: "A keeper and a storm.",
		Genres: ["Family"],
		ImageTags: { Primary: "aa11", Thumb: "bb22" },
		UserData: { PlaybackPositionTicks: 2520 * TICKS, Played: false },
		DateCreated: at(-100),
	};
	const film2: JItem = {
		Id: ID.film2,
		Name: "Night Garden Live",
		Type: "Movie",
		RunTimeTicks: 3600 * TICKS,
		ImageTags: { Primary: "cc33" },
		UserData: { Played: true },
	};
	const series: JItem = {
		Id: ID.series,
		Name: "Puppy Days",
		Type: "Series",
		ImageTags: { Primary: "dd44" },
		UserData: { UnplayedItemCount: 1 },
	};
	const season: JItem = {
		Id: ID.season,
		Name: "Season 1",
		Type: "Season",
		IndexNumber: 1,
		SeriesId: ID.series,
		SeriesName: "Puppy Days",
		SeriesPrimaryImageTag: "dd44",
	};
	const episode = (id: string, n: number, played: boolean): JItem => ({
		Id: id,
		Name: `Episode ${n}`,
		Type: "Episode",
		SeriesId: ID.series,
		SeriesName: "Puppy Days",
		SeasonId: ID.season,
		ParentIndexNumber: 1,
		IndexNumber: n,
		RunTimeTicks: 420 * TICKS,
		SeriesPrimaryImageTag: "dd44",
		ImageTags: { Primary: `ee${n}` },
		UserData: { Played: played },
	});
	const recording: JItem = {
		Id: ID.recording,
		Name: "Nature Hour",
		Type: "Recording",
		RunTimeTicks: 3600 * TICKS,
		PremiereDate: at(-48),
		ImageTags: { Primary: "ff66" },
	};
	const track = (id: string, n: number): JItem => ({
		Id: id,
		Name: `Song ${n}`,
		Type: "Audio",
		Album: "Morning",
		AlbumId: ID.album,
		AlbumPrimaryImageTag: "ab12",
		Artists: ["The Kettles"],
		RunTimeTicks: 180 * TICKS,
		IndexNumber: n,
	});
	const book: JItem = {
		Id: ID.book,
		Name: "The Long Walk",
		Type: "AudioBook",
		RunTimeTicks: 3600 * TICKS,
		ImageTags: { Primary: "bk01" },
		UserData: { PlaybackPositionTicks: 1200 * TICKS },
		Chapters: [
			{ StartPositionTicks: 0, Name: "One" },
			{ StartPositionTicks: 1800 * TICKS, Name: "Two" },
		],
	};
	const channel = (id: string, num: string, name: string): JItem => ({
		Id: id,
		Name: name,
		Type: "TvChannel",
		ChannelNumber: num,
		ImageTags: { Primary: `c${num}` },
		UserData: { IsFavorite: num === "1" },
	});
	const programme = (
		channelId: string,
		n: number,
		from: number,
		title: string,
		extra: Partial<JItem> = {},
	): JItem => ({
		Id: gid(1000 + n),
		Name: title,
		Type: "LiveTvProgram",
		ChannelId: channelId,
		StartDate: at(from),
		EndDate: at(from + 1),
		...extra,
	});
	const programmes: JItem[] = [
		programme(ID.ch1, 1, -1, "Breakfast"),
		programme(ID.ch1, 2, 0, "News at Now", { IsNews: true, TimerId: "t1" }),
		programme(ID.ch1, 3, 1, "Quiz Time", { IsSeries: true }),
		programme(ID.ch2, 4, 0, "Cartoons", { IsKids: true }),
		programme(ID.ch2, 5, 1, "Garden Show"),
	];
	const timers: JTimer[] = [
		{
			Id: "t1",
			ChannelId: ID.ch1,
			ProgramId: gid(1002),
			Name: "News at Now",
			StartDate: at(0),
			EndDate: at(1),
			Status: "InProgress",
		},
		{
			Id: "t-old",
			ChannelId: ID.ch1,
			Name: "Done",
			StartDate: at(-10),
			EndDate: at(-9),
			Status: "Completed",
		},
	];
	const seriesTimers: JSeriesTimer[] = [
		{ Id: "st1", Name: "Garden Show", ChannelId: ID.ch2 },
	];
	return {
		hub,
		kid,
		views: [
			view(ID.films, "Films", "movies"),
			view(ID.shows, "Shows", "tvshows"),
			view(ID.music, "Music", "music"),
			view(ID.books, "Books", "books"),
			view(ID.livetv, "Live TV", "livetv"),
		],
		film,
		film2,
		series,
		season,
		episodes: [episode(ID.ep1, 1, true), episode(ID.ep2, 2, false)],
		recording,
		artist: {
			Id: ID.artist,
			Name: "The Kettles",
			Type: "MusicArtist",
		} as JItem,
		album: {
			Id: ID.album,
			Name: "Morning",
			Type: "MusicAlbum",
			AlbumArtist: "The Kettles",
			ImageTags: { Primary: "ab12" },
		} as JItem,
		tracks: [track(ID.track1, 1), track(ID.track2, 2)],
		book,
		channels: [channel(ID.ch1, "1", "One"), channel(ID.ch2, "2", "Two")],
		programmes,
		timers,
		seriesTimers,
	};
}

export interface Call {
	method: string;
	path: string;
	query: Record<string, string>;
	body?: unknown;
	headers: Record<string, string>;
}

export interface FakeJellyfin {
	fetch: typeof fetch;
	calls: Call[];
	data: ReturnType<typeof fixtures>;
	version: string;
	/** Refuse every request (a revoked token, or outside an access schedule). */
	refuse: boolean;
	/** Answer nothing (Jellyfin stopped). */
	offline: boolean;
	/** Paths that never answer until the request is aborted (a busy server). */
	hang: Set<string>;
	/** Paths whose connection breaks. */
	broken: Set<string>;
	/** Channel 2 has no free tuner. */
	tunersBusy: boolean;
	/** Quick Connect is turned on in Jellyfin. */
	quickConnect: boolean;
	/** The Quick Connect code has been approved on another device. */
	approved: boolean;
}

const json = (v: unknown, status = 200) =>
	new Response(JSON.stringify(v), {
		status,
		headers: { "Content-Type": "application/json" },
	});
const result = (items: JItem[]) =>
	json({ Items: items, TotalRecordCount: items.length, StartIndex: 0 });

export function fakeJellyfin(nowMs = Date.now()): FakeJellyfin {
	const data = fixtures(nowMs);
	const fake: FakeJellyfin = {
		data,
		calls: [],
		version: "12.4.0",
		refuse: false,
		offline: false,
		hang: new Set(),
		broken: new Set(),
		tunersBusy: false,
		quickConnect: true,
		approved: false,
		fetch: async (input, init) => {
			if (fake.offline) throw new TypeError("fetch failed");
			const u = new URL(String(input));
			const method = init?.method ?? "GET";
			const headers = Object.fromEntries(
				Object.entries((init?.headers ?? {}) as Record<string, string>).map(
					([k, v]) => [k.toLowerCase(), v],
				),
			);
			const body = init?.body ? JSON.parse(String(init.body)) : undefined;
			const path = u.pathname;
			const query = Object.fromEntries(u.searchParams);
			fake.calls.push({ method, path, query, body, headers });
			if (fake.broken.has(path)) throw new TypeError("fetch failed");
			if (fake.hang.has(path))
				return new Promise<Response>((_, reject) => {
					const signal = init?.signal;
					signal?.addEventListener("abort", () => reject(signal.reason));
				});
			if (path === "/System/Info/Public")
				return json({
					Version: fake.version,
					ServerName: "Test",
					ProductName: "Jellyfin Server",
				});
			// The web client (the `jellyfin` web widget): static pages, no token.
			if (path === "/web/" || path === "/web/index.html")
				return new Response(
					'<!doctype html><title>Jellyfin Web (fake)</title><body style="margin:0;background:#123"><h1>Jellyfin Web</h1><a id="out" href="https://example.com/">out</a><form onsubmit="document.title=this.q.value;return false"><input id="q" name="q" style="display:block;width:300px;height:60px"></form></body>',
					{ headers: { "Content-Type": "text/html; charset=utf-8" } },
				);
			// Sign-in (D9): these need no token.
			const auth = (user: JUser) =>
				json({
					AccessToken: user === data.kid ? KIDS_TOKEN : TOKEN,
					User: user,
					ServerId: "s1",
				});
			if (path === "/QuickConnect/Enabled") return json(fake.quickConnect);
			if (path === "/QuickConnect/Initiate" && method === "POST")
				return fake.quickConnect
					? json({
							Code: "482913",
							Secret: "qc-secret-not-real",
							Authenticated: false,
						})
					: new Response("", { status: 401 });
			if (path === "/QuickConnect/Connect")
				return query.secret === "qc-secret-not-real"
					? json({ Authenticated: fake.approved, Code: "482913" })
					: new Response("", { status: 404 });
			if (path === "/Users/AuthenticateWithQuickConnect" && method === "POST")
				return (body as { Secret?: string }).Secret === "qc-secret-not-real" &&
					fake.approved
					? auth(data.hub)
					: new Response("", { status: 400 });
			if (path === "/Users/AuthenticateByName" && method === "POST") {
				const b = body as { Username?: string; Pw?: string };
				if (b.Pw !== "right-password-not-real")
					return new Response("", { status: 401 });
				return auth(b.Username === "kids" ? data.kid : data.hub);
			}
			const token = /Token="([^"]+)"/.exec(headers.authorization ?? "")?.[1];
			if (fake.refuse || (token !== TOKEN && token !== KIDS_TOKEN))
				return new Response("", { status: 401 });
			const kids = token === KIDS_TOKEN;
			const user = kids ? data.kid : data.hub;
			const all: JItem[] = [
				data.film,
				data.film2,
				data.series,
				data.season,
				...data.episodes,
				data.recording,
				data.artist,
				data.album,
				...data.tracks,
				data.book,
			];
			const byId = (id: string) => all.find((i) => i.Id === id);
			let m: RegExpExecArray | null;
			if (path === "/Users/Me") return json(user);
			if (path === "/UserViews")
				return result(
					kids
						? data.views.filter((v) => v.CollectionType === "movies")
						: data.views,
				);
			if (path === "/Items" && method === "GET") {
				const types = (query.includeItemTypes ?? "").split(",").filter(Boolean);
				let items = all.filter((i) => !types.length || types.includes(i.Type!));
				if (kids) items = items.filter((i) => i.Id === ID.film);
				if (query.searchTerm)
					items = items.filter((i) =>
						i.Name!.toLowerCase().includes(query.searchTerm!.toLowerCase()),
					);
				if (query.parentId === ID.album) items = data.tracks;
				if (query.albumArtistIds) items = [data.album];
				if (query.artistIds) items = data.tracks;
				return result(items);
			}
			if (path === "/Genres") return result([{ Id: gid(500), Name: "Family" }]);
			if ((m = /^\/Items\/([0-9a-f]{32})$/.exec(path))) {
				const item = byId(m[1]!);
				return item && !(kids && item.Id !== ID.film)
					? json(item)
					: new Response("", { status: 404 });
			}
			if (path === "/UserItems/Resume") return result(kids ? [] : [data.film]);
			if (path === "/Shows/NextUp")
				return result(kids ? [] : [data.episodes[1]!]);
			if (path === "/Items/Latest")
				return json(kids ? [data.film] : [data.film2, data.series]);
			if ((m = /^\/Shows\/([0-9a-f]{32})\/Seasons$/.exec(path)))
				return result([data.season]);
			if ((m = /^\/Shows\/([0-9a-f]{32})\/Episodes$/.exec(path)))
				return result(data.episodes);
			if ((m = /^\/Items\/([0-9a-f]{32})\/Images\/(\w+)$/.exec(path)))
				return new Response(jpeg, {
					headers: { "Content-Type": "image/jpeg" },
				});
			if (path === "/LiveTv/Info")
				return json({ IsEnabled: true, Services: [] });
			if (path === "/LiveTv/Channels") return result(data.channels);
			if (path === "/LiveTv/Programs" && method === "GET") {
				const ids = (query.channelIds ?? "").split(",");
				return result(
					data.programmes.filter((p) => ids.includes(p.ChannelId!)),
				);
			}
			if ((m = /^\/LiveTv\/Programs\/([0-9a-f]{32})$/.exec(path))) {
				const p = data.programmes.find((x) => x.Id === m![1]);
				return p ? json(p) : new Response("", { status: 404 });
			}
			if (path === "/LiveTv/Recordings")
				return result(kids ? [] : [data.recording]);
			if (path === "/LiveTv/Timers" && method === "GET")
				return json({
					Items: data.timers,
					TotalRecordCount: data.timers.length,
				});
			if (path === "/LiveTv/SeriesTimers" && method === "GET")
				return json({
					Items: data.seriesTimers,
					TotalRecordCount: data.seriesTimers.length,
				});
			if (path === "/LiveTv/Timers/Defaults") {
				const p = data.programmes.find((x) => x.Id === query.programId);
				return json({
					ChannelId: p?.ChannelId,
					ProgramId: query.programId,
					Name: p?.Name,
					PrePaddingSeconds: 60,
					PostPaddingSeconds: 120,
					RecordNewOnly: true,
					RecordAnyChannel: false,
					RecordAnyTime: true,
				});
			}
			if (path === "/LiveTv/Timers" && method === "POST") {
				const p = data.programmes.find(
					(x) => x.Id === (body as { ProgramId: string }).ProgramId,
				);
				if (p) p.TimerId = "t-new";
				return new Response(null, { status: 204 });
			}
			if (path === "/LiveTv/SeriesTimers" && method === "POST")
				return new Response(null, { status: 204 });
			if (
				/^\/LiveTv\/(Series)?Timers\/[\w-]+$/.test(path) &&
				method === "DELETE"
			)
				return new Response(null, { status: 204 });
			if ((m = /^\/Items\/([0-9a-f]{32})\/PlaybackInfo$/.exec(path))) {
				const id = m[1]!;
				const b = body as Record<string, unknown>;
				const live = id === ID.ch1 || id === ID.ch2;
				if (live && id === ID.ch2 && fake.tunersBusy)
					return new Response("", { status: 500 });
				const directOk =
					b.EnableDirectPlay === true &&
					(id === ID.film || id === ID.track1 || id === ID.book);
				const source = {
					Id: id,
					Container:
						id === ID.film
							? "mp4"
							: id === ID.track1 || id === ID.book
								? "mp3"
								: "mkv",
					RunTimeTicks: byId(id)?.RunTimeTicks,
					SupportsDirectPlay: directOk,
					SupportsTranscoding: true,
					ETag: "etag1",
					...(live
						? { LiveStreamId: `live-${id.slice(-2)}`, IsInfiniteStream: true }
						: {}),
					...(directOk
						? {}
						: {
								TranscodingUrl: `/${id === ID.track2 ? "audio" : "videos"}/${id}/stream.${id === ID.track2 ? "mp3" : "mp4"}?DeviceId=d&MediaSourceId=${id}&PlaySessionId=ps-${id.slice(-2)}&api_key=${TOKEN}&VideoCodec=h264&StartTimeTicks=0`,
								TranscodingSubProtocol: "http",
								TranscodingContainer: "mp4",
							}),
					MediaStreams: [
						{ Type: "Video", Index: 0, Codec: "h264" },
						{
							Type: "Audio",
							Index: 1,
							Codec: "aac",
							Language: "eng",
							DisplayTitle: "English",
							IsDefault: true,
						},
						{
							Type: "Audio",
							Index: 2,
							Codec: "aac",
							Language: "fra",
							DisplayTitle: "Français",
						},
						{
							Type: "Subtitle",
							Index: 3,
							Codec: "subrip",
							Language: "eng",
							DisplayTitle: "English",
							IsTextSubtitleStream: true,
							IsExternal: true,
						},
						{
							Type: "Subtitle",
							Index: 4,
							Codec: "pgssub",
							Language: "eng",
							DisplayTitle: "English (PGS)",
							IsTextSubtitleStream: false,
						},
					],
					DefaultAudioStreamIndex: 1,
				};
				return json({
					MediaSources: [source],
					PlaySessionId: `ps-${id.slice(-2)}`,
				});
			}
			if (
				(m = /^\/Videos\/([0-9a-f]{32})\/stream$/i.exec(path)) ||
				(m = /^\/Audio\/([0-9a-f]{32})\/stream$/i.exec(path))
			) {
				const range = /bytes=(\d+)-(\d*)/.exec(headers.range ?? "");
				if (range) {
					const start = Number(range[1]);
					const end = range[2] ? Number(range[2]) : VIDEO.byteLength - 1;
					return new Response(VIDEO.slice(start, end + 1), {
						status: 206,
						headers: {
							"Content-Type": path.startsWith("/Audio")
								? "audio/mpeg"
								: "video/mp4",
							"Content-Range": `bytes ${start}-${end}/${VIDEO.byteLength}`,
							"Content-Length": String(end - start + 1),
						},
					});
				}
				return new Response(VIDEO, {
					headers: {
						"Content-Type": path.startsWith("/Audio")
							? "audio/mpeg"
							: "video/mp4",
						"Content-Length": String(VIDEO.byteLength),
					},
				});
			}
			if (/^\/(videos|audio)\/[0-9a-f]{32}\/stream\.(mp4|mp3)$/i.test(path))
				return new Response(VIDEO.slice(0, 1000), {
					headers: {
						"Content-Type": path.endsWith("mp3") ? "audio/mpeg" : "video/mp4",
					},
				});
			if (/\/Subtitles\/\d+\/\d+\/Stream\.vtt$/.test(path))
				return new Response(VTT, { headers: { "Content-Type": "text/vtt" } });
			if (
				path.startsWith("/Sessions/Playing") ||
				path === "/LiveStreams/Close" ||
				path === "/Sessions/Logout"
			)
				return new Response(null, { status: 204 });
			return new Response("", { status: 404 });
		},
	};
	return fake;
}
