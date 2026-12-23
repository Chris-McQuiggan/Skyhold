import { createCore, inProcessLauncher, type Core } from "@skyhold/core";
import type {
	MediaLibraryState,
	TvLiveState,
	VideoLibraryState,
	VideoStream,
} from "@skyhold/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { createJellyfinPlugin, type JellyfinDeps } from "../src/plugin";
import {
	BASE,
	fakeJellyfin,
	ID,
	KIDS_TOKEN,
	TOKEN,
	VIDEO,
	VTT,
	type FakeJellyfin,
} from "./fake-jellyfin";

let cleanup: Array<() => void> = [];
afterEach(() => {
	cleanup.forEach((f) => f());
	cleanup = [];
});
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const ui = { channel: "ui", source: "ui" } as const;

async function start(
	options: {
		token?: string;
		fake?: FakeJellyfin;
		settings?: Record<string, unknown>;
		restricted?: boolean;
		deps?: JellyfinDeps;
	} = {},
) {
	const fake = options.fake ?? fakeJellyfin();
	const core = createCore({
		logSink: () => {},
		pluginLauncher: inProcessLauncher(
			{
				jellyfin: () =>
					createJellyfinPlugin({
						fetch: fake.fetch,
						setInterval: () => 0,
						clearInterval: () => {},
						WebSocket: null,
						disk: false,
						timeZone: "UTC",
						...options.deps,
					}),
			},
			{ media: true },
		),
	});
	core.start();
	core.plugins.add({
		instanceId: "jf",
		pluginId: "jellyfin",
		entry: "in-process",
		settings: { url: BASE, ...options.settings },
		credentials: { accessToken: options.token ?? TOKEN },
		grants: ["media:unbounded"],
		dataDir: "",
		...(options.restricted ? { restricted: true } : {}),
	});
	cleanup.push(() => core.stop());
	await settle();
	return { core, fake };
}

const entry = <T>(core: Core, capability: string) =>
	(
		core.state.get(`plugins.byInstance.jf.${capability}`) as
			{ data: T } | undefined
	)?.data;
const query = async <T>(
	core: Core,
	capability: string,
	name: string,
	params: unknown,
) => {
	const r = await core.queries.query(capability, name, params);
	if (!r.ok)
		throw new Error(`${name}: ${r.error.code} ${r.error.reason ?? ""}`);
	return r.result as T;
};
const fetchMedia = async (core: Core, url: string, range?: string) => {
	const res = await core.media.fetch({
		path: url,
		method: "GET",
		...(range ? { range } : {}),
	});
	const out: number[] = [];
	for await (const c of res.body ?? []) out.push(...c);
	return { res, bytes: Uint8Array.from(out) };
};

describe("Jellyfin plugin: connection", () => {
	it("signs requests with the user's token and publishes libraries, channels and music", async () => {
		const { core, fake } = await start();
		expect(core.state.get("plugins.instances.jf.status")).toBe("ok");
		const lib = entry<VideoLibraryState>(core, "video.library")!;
		expect(lib.libraries.map((l) => `${l.kind}:${l.name}`)).toEqual([
			"films:Films",
			"series:Shows",
			"recordings:Recordings",
		]);
		expect(lib).toMatchObject({
			presentation: "standard",
			features: { search: true, record: true },
			access: { allowed: true },
		});
		const tv = entry<TvLiveState>(core, "tv.live")!;
		expect(tv.available).toBe(true);
		expect(tv.channels[0]).toMatchObject({
			id: `jf/${ID.ch1}`,
			number: "1",
			favourite: true,
			now: { title: "News at Now", timer: "jf/t1", flags: { news: true } },
			next: { title: "Quiz Time" },
		});
		expect(tv.channels[0]!.logo?.small).toMatch(/^\/_media\/jf\//);
		expect(entry<MediaLibraryState>(core, "media.library")!.categories).toEqual(
			["artist", "album", "playlist", "track", "audiobook"],
		);
		const signed = fake.calls.filter((c) => c.path !== "/System/Info/Public");
		for (const c of signed) {
			expect(c.headers.authorization).toContain(`Token="${TOKEN}"`);
			expect(c.headers.authorization).toContain('Client="Skyhold"');
			expect(Object.keys(c.query).map((k) => k.toLowerCase())).not.toContain(
				"api_key",
			);
		}
		// Configured widgets from the templates (ADR-029): Watch for a standard instance.
		const apps = Object.values(core.state.get("settings.widgets"));
		expect(apps.some((a) => a.name === "Watch")).toBe(true);
		expect(apps.some((a) => a.name === "Kids films")).toBe(false);
	});

	it("refuses an unsupported server and a missing or rejected token", async () => {
		const old = fakeJellyfin();
		old.version = "10.11.2";
		const a = await start({ fake: old });
		expect(a.core.state.get("plugins.instances.jf")).toMatchObject({
			status: "down",
			reason: expect.stringMatching(/10\.11\.2 is not supported; 12\.4/),
		});
		const b = await start({ token: "" });
		expect(b.core.state.get("plugins.instances.jf.reason")).toMatch(
			/No access token configured/,
		);
		const revoked = fakeJellyfin();
		revoked.refuse = true;
		const c = await start({ fake: revoked });
		expect(c.core.state.get("plugins.instances.jf")).toMatchObject({
			status: "down",
			reason: expect.stringMatching(/sign in again/),
		});
	});

	it("reports degraded when Jellyfin cannot be reached", async () => {
		const offline = fakeJellyfin();
		offline.offline = true;
		const { core } = await start({ fake: offline });
		expect(core.state.get("plugins.instances.jf")).toMatchObject({
			status: "degraded",
		});
	});
});

describe("Jellyfin plugin: a slow server", () => {
	it("connects and shows the libraries while the channel list is still loading", async () => {
		const fake = fakeJellyfin();
		fake.hang.add("/LiveTv/Channels");
		const { core } = await start({ fake });
		expect(core.state.get("plugins.instances.jf")).toMatchObject({
			status: "ok",
		});
		const video = entry<VideoLibraryState>(core, "video.library");
		expect(video?.libraries.map((l) => l.name)).toContain("Films");
		// The guide never waits for the channel list: with none known yet, it answers at once.
		expect(
			await core.queries.query("tv.live", "tv.guide", {
				from: new Date().toISOString(),
				to: new Date(Date.now() + 3_600_000).toISOString(),
			}),
		).toEqual({ ok: true, result: { rows: [] } });
	});

	it("answers home without a section whose request fails", async () => {
		const fake = fakeJellyfin();
		const { core } = await start({ fake });
		fake.broken.add("/LiveTv/Recordings");
		const home = await query<{
			continueWatching: unknown[];
			recentlyRecorded: unknown[];
		}>(core, "video.library", "video.home", {});
		expect(home.continueWatching.length).toBeGreaterThan(0);
		expect(home.recentlyRecorded).toEqual([]);
		expect(core.state.get("plugins.instances.jf")).toMatchObject({
			status: "ok",
		});
	});
});

describe("Jellyfin plugin: browsing", () => {
	it("answers home, lists, items and search with prefixed ids and media URLs", async () => {
		const { core } = await start();
		const home = await query<{
			continueWatching: Array<{ id: string; resumeSec?: number }>;
			nextUp: Array<{ name: string }>;
			recentlyRecorded: Array<{ kind: string }>;
		}>(core, "video.library", "video.home", {});
		expect(home.continueWatching[0]).toMatchObject({
			id: `jf/${ID.film}`,
			resumeSec: 2520,
		});
		expect(home.nextUp[0]!.name).toBe("Episode 2");
		expect(home.recentlyRecorded[0]!.kind).toBe("recording");
		const films = await query<{
			items: Array<{ name: string; poster?: { small: string } }>;
			genres?: string[];
		}>(core, "video.library", "video.list", { library: `jf/${ID.films}` });
		expect(films.items.map((i) => i.name)).toContain("The Lighthouse Keeper");
		expect(films.items[0]!.poster?.small).toMatch(
			/^\/_media\/jf\/[0-9a-f]{32}:P:s:/,
		);
		expect(films.genres).toEqual(["Family"]);
		const series = await query<{
			item: { kind: string };
			children: Array<{ kind: string }>;
			nextUp?: string;
		}>(core, "video.library", "video.item", { id: `jf/${ID.series}` });
		expect(series).toMatchObject({
			item: { kind: "series" },
			children: [{ kind: "season" }],
			nextUp: `jf/${ID.ep2}`,
		});
		const all = await query<{ children: Array<{ episodeNumber?: number }> }>(
			core,
			"video.library",
			"video.item",
			{ id: `jf/${ID.series}`, episodes: true },
		);
		expect(all.children.map((c) => c.episodeNumber)).toEqual([1, 2]);
		const found = await query<{ items: Array<{ name: string }> }>(
			core,
			"video.library",
			"video.search",
			{ text: "lighthouse" },
		);
		expect(found.items.map((i) => i.name)).toEqual(["The Lighthouse Keeper"]);
	});

	it("serves posters through the media path", async () => {
		const { core } = await start();
		const films = await query<{
			items: Array<{ poster?: { screen: string } }>;
		}>(core, "video.library", "video.list", { library: `jf/${ID.films}` });
		const { res, bytes } = await fetchMedia(
			core,
			films.items[0]!.poster!.screen,
		);
		expect(res.status).toBe(200);
		expect(res.headers["Content-Type"]).toBe("image/jpeg");
		expect(bytes[0]).toBe(0xff);
	});
});

describe("Jellyfin plugin: playback", () => {
	it("direct-plays a film with byte ranges and gives text subtitles as WebVTT", async () => {
		const { core } = await start();
		const s = await query<VideoStream>(
			core,
			"video.library",
			"video.playback",
			{
				id: `jf/${ID.film}`,
			},
		);
		expect(s).toMatchObject({ seek: "range", durationSec: 5400 });
		expect(s.audioTracks.map((t) => t.label)).toEqual(["English", "Français"]);
		expect(s.textTracks).toMatchObject([
			{
				index: 3,
				kind: "subtitles",
				ref: expect.stringMatching(/^\/_media\/jf\/st-/),
			},
			{ index: 4, label: "English (PGS)" },
		]);
		expect(s.textTracks[1]!.ref).toBeUndefined();
		const { res, bytes } = await fetchMedia(core, s.ref, "bytes=100-199");
		expect(res.status).toBe(206);
		expect(res.headers["Content-Range"]).toBe(
			`bytes 100-199/${VIDEO.byteLength}`,
		);
		expect([...bytes]).toEqual([...VIDEO.slice(100, 200)]);
		const vtt = await fetchMedia(core, s.textTracks[0]!.ref!);
		expect(vtt.res.headers["Content-Type"]).toBe("text/vtt; charset=utf-8");
		expect(new TextDecoder().decode(vtt.bytes)).toBe(VTT);
	});

	it("transcodes an episode from a position as an unbounded stream, without the token in the URL", async () => {
		const { core, fake } = await start();
		const s = await query<VideoStream>(
			core,
			"video.library",
			"video.playback",
			{
				id: `jf/${ID.ep2}`,
				startSec: 60,
			},
		);
		expect(s).toMatchObject({ seek: "restart", startSec: 60 });
		const { res } = await fetchMedia(core, s.ref);
		expect(res.status).toBe(200);
		expect(res.headers["Accept-Ranges"]).toBe("none");
		const stream = fake.calls.find((c) => /stream\.mp4$/.test(c.path))!;
		expect(stream.query.StartTimeTicks).toBe(String(60 * 10_000_000));
		expect(JSON.stringify(stream.query)).not.toContain(TOKEN);
		// A burned-in subtitle and another audio track ask the server again.
		await query(core, "video.library", "video.playback", {
			id: `jf/${ID.film}`,
			subtitle: 4,
			audioTrack: 2,
		});
		const info = fake.calls
			.filter((c) => c.path.endsWith("/PlaybackInfo"))
			.at(-1)!;
		expect(info.body).toMatchObject({
			SubtitleStreamIndex: 4,
			AudioStreamIndex: 2,
			EnableDirectPlay: false,
		});
	});

	it("reports progress to Jellyfin and frees the tuner when live TV stops", async () => {
		const { core, fake } = await start();
		const opened = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ type: "watch" },
			ui,
		);
		if (opened.status !== "ok") throw new Error("no widget");
		const widgetId = opened.value.widgetId;
		await core.invoke(
			"video.play",
			{ widgetId, id: `jf/${ID.ch1}`, live: true, title: "One" },
			ui,
		);
		await settle();
		const v = core.state.get("media.video")!;
		expect(v).toMatchObject({ live: true, src: { seek: "none" } });
		await core.invoke(
			"video.report",
			{ generation: v.generation, event: "playing", positionSec: 1 },
			ui,
		);
		await core.invoke("media.pause", {}, ui);
		await settle();
		const paths = fake.calls.map((c) => `${c.method} ${c.path}`);
		expect(paths).toContain("POST /Sessions/Playing");
		expect(paths).toContain("POST /Sessions/Playing/Stopped");
		const close = fake.calls.find((c) => c.path === "/LiveStreams/Close")!;
		expect(close.query.liveStreamId).toBe("live-3c");
	});

	it("says when every tuner is busy", async () => {
		const busy = fakeJellyfin();
		busy.tunersBusy = true;
		const { core } = await start({ fake: busy });
		const r = await core.queries.query("tv.live", "tv.playback", {
			channel: `jf/${ID.ch2}`,
		});
		expect(r).toMatchObject({ ok: false, error: { reason: "tuners-busy" } });
	});
});

describe("Jellyfin plugin: the guide and recordings (D8)", () => {
	it("pages the guide by channel from its cache", async () => {
		const { core } = await start();
		const from = new Date(Date.now() - 3_600_000).toISOString();
		const to = new Date(Date.now() + 3 * 3_600_000).toISOString();
		const page = await query<{
			rows: Array<{ channelId: string; programmes: Array<{ title: string }> }>;
			next?: string;
			cachedAt?: string;
		}>(core, "tv.live", "tv.guide", { from, to, limit: 1 });
		expect(page.rows).toHaveLength(1);
		expect(page.rows[0]!.channelId).toBe(`jf/${ID.ch1}`);
		expect(page.rows[0]!.programmes.map((p) => p.title)).toEqual([
			"Breakfast",
			"News at Now",
			"Quiz Time",
		]);
		expect(page.cachedAt).toBeUndefined();
		const rest = await query<{ rows: unknown[]; next?: string }>(
			core,
			"tv.live",
			"tv.guide",
			{ from, to, cursor: page.next, limit: 1 },
		);
		expect(rest.rows).toHaveLength(1);
		expect(rest.next).toBeUndefined();
		const recordings = await query<{
			timers: Array<{ id: string; state: string }>;
			series: Array<{ title: string }>;
		}>(core, "tv.live", "tv.recordings", {});
		expect(recordings.timers).toEqual([
			expect.objectContaining({ id: "jf/t1", state: "recording" }),
		]);
		expect(recordings.series[0]!.title).toBe("Garden Show");
	});

	it("records a programme or its series with the server's defaults, and cancels", async () => {
		const { core, fake } = await start();
		const quiz = `jf/${fake.data.programmes[2]!.Id}`;
		expect(
			await core.invoke(
				"plugin.jellyfin.record",
				{ instanceId: "jf", programme: quiz, series: true },
				ui,
			),
		).toMatchObject({ status: "ok" });
		const series = fake.calls.find(
			(c) => c.method === "POST" && c.path === "/LiveTv/SeriesTimers",
		)!;
		expect(series.body).toMatchObject({
			RecordNewOnly: true,
			PrePaddingSeconds: 60,
		});
		await core.invoke(
			"plugin.jellyfin.record",
			{ instanceId: "jf", programme: quiz },
			ui,
		);
		await settle();
		expect(entry<TvLiveState>(core, "tv.live")!.channels[0]!.next?.timer).toBe(
			"jf/t-new",
		);
		// Not part of a series: refused.
		expect(
			await core.invoke(
				"plugin.jellyfin.record",
				{
					instanceId: "jf",
					programme: `jf/${fake.data.programmes[0]!.Id}`,
					series: true,
				},
				ui,
			),
		).toMatchObject({ status: "failed", code: "not-series" });
		await core.invoke(
			"plugin.jellyfin.cancel-recording",
			{ instanceId: "jf", recording: "jf/st1", series: true },
			ui,
		);
		expect(
			fake.calls.some(
				(c) => c.method === "DELETE" && c.path === "/LiveTv/SeriesTimers/st1",
			),
		).toBe(true);
		expect(
			await core.invoke(
				"plugin.jellyfin.cancel-recording",
				{ instanceId: "jf", recording: "other/t1" },
				ui,
			),
		).toMatchObject({ status: "failed", code: "mixed-providers" });
	});
});

describe("Jellyfin plugin: the kids presentation (D4)", () => {
	it("shows only what the restricted user may see, with no Live TV, search, music or recording", async () => {
		const { core } = await start({
			token: KIDS_TOKEN,
			settings: { presentation: "kids" },
			restricted: true,
		});
		const lib = entry<VideoLibraryState>(core, "video.library")!;
		expect(lib).toMatchObject({
			presentation: "kids",
			features: { search: false, record: false },
		});
		expect(lib.libraries.map((l) => l.kind)).toEqual(["films"]);
		expect(entry<TvLiveState>(core, "tv.live")!.available).toBe(false);
		expect(entry(core, "media.library")).toBeUndefined();
		const apps = Object.values(core.state.get("settings.widgets"));
		expect(apps.some((a) => a.name === "Kids films")).toBe(true);
		expect(apps.some((a) => a.name === "Watch")).toBe(false);
		expect(
			await core.invoke(
				"plugin.jellyfin.record",
				{ instanceId: "jf", programme: `jf/${ID.ch1}` },
				ui,
			),
		).toMatchObject({ status: "failed", code: "not-allowed" });
	});

	it("shows Live TV only for listed channels", async () => {
		const { core } = await start({
			token: KIDS_TOKEN,
			settings: { presentation: "kids", channels: [ID.ch2] },
			restricted: true,
		});
		const tv = entry<TvLiveState>(core, "tv.live")!;
		expect(tv.channels.map((c) => c.name)).toEqual(["Two"]);
		expect(
			await core.queries.query("tv.live", "tv.playback", {
				channel: `jf/${ID.ch1}`,
			}),
		).toMatchObject({ ok: false });
	});

	it("says 'not now' outside the access schedule instead of going down", async () => {
		const fake = fakeJellyfin();
		const hour = new Date().getUTCHours();
		// Allowed only in an hour that is not now.
		fake.data.kid.Policy!.AccessSchedules = [
			{
				DayOfWeek: "Everyday",
				StartHour: (hour + 2) % 24,
				EndHour: ((hour + 2) % 24) + 1,
			},
		];
		const { core } = await start({
			fake,
			token: KIDS_TOKEN,
			settings: { presentation: "kids" },
			restricted: true,
		});
		// Queries reach a restricted instance only for a widget mapped to it (ADR-029).
		const app = Object.values(core.state.get("settings.widgets")).find(
			(a) => a.name === "Kids films",
		)!;
		const opened = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ configured: app.id },
			ui,
		);
		if (opened.status !== "ok") throw new Error("no widget");
		fake.refuse = true;
		const r = await core.queries.query(
			"video.library",
			"video.home",
			{},
			undefined,
			opened.value.widgetId,
		);
		expect(r).toMatchObject({ ok: false, error: { reason: "not-allowed" } });
		await settle();
		expect(core.state.get("plugins.instances.jf.status")).toBe("ok");
		const lib = entry<VideoLibraryState>(core, "video.library")!;
		expect(lib.access.allowed).toBe(false);
		expect(lib.access.nextAllowedAt).toBeDefined();
	});
});

describe("Jellyfin plugin: music and audiobooks (D6)", () => {
	it("lists an album's tracks and resumes an audiobook from Jellyfin's position", async () => {
		const { core, fake } = await start();
		const album = await query<{ children: Array<{ name: string }> }>(
			core,
			"media.library",
			"media.item",
			{ id: `jf/${ID.album}` },
		);
		expect(album.children.map((c) => c.name)).toEqual(["Song 1", "Song 2"]);
		const book = await query<{
			items: Array<{ kind: string; chapters?: unknown[] }>;
		}>(core, "media.library", "media.tracks", { id: `jf/${ID.book}` });
		expect(book.items[0]).toMatchObject({ kind: "audiobook" });
		expect(book.items[0]!.chapters).toHaveLength(2);
		const s = await query<{ seek: string; startSec?: number; ref: string }>(
			core,
			"media.library",
			"media.playback",
			{ id: `jf/${ID.book}` },
		);
		expect(s).toMatchObject({ seek: "range", startSec: 1200 });
		const { res } = await fetchMedia(core, s.ref);
		expect(res.headers["Content-Type"]).toBe("audio/mpeg");
		// A track the hub cannot play directly is an MP3 transcode.
		const t = await query<{ seek: string }>(
			core,
			"media.library",
			"media.playback",
			{
				id: `jf/${ID.track2}`,
			},
		);
		expect(t.seek).toBe("restart");
		expect(
			fake.calls.some((c) => /\/audio\/.*\/stream\.mp3$/.test(c.path)),
		).toBe(false);
	});
});
