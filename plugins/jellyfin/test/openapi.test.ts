/**
 * The fake server's data, the endpoints the plugin calls and the bodies it sends use only names
 * from the Jellyfin 12.4.0 OpenAPI document (a subset recorded in `fixtures/openapi-subset.json`),
 * so a renamed field or route shows up here when the subset is refreshed from the pinned version.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { access, image, parseImageRef, videoItem } from "../src/mapping";
import { deviceProfile } from "../src/playback";
import { parseSettings } from "../src/settings";
import { fixtures } from "./fake-jellyfin";

const subset = JSON.parse(
	readFileSync(
		new URL("./fixtures/openapi-subset.json", import.meta.url),
		"utf8",
	),
) as {
	version: string;
	paths: Record<string, Record<string, string[]>>;
	schemas: Record<string, { properties?: string[]; enum?: string[] }>;
};

const fields = (name: string) => new Set(subset.schemas[name]!.properties);
const unknown = (obj: object, name: string) =>
	Object.keys(obj).filter((k) => !fields(name).has(k));

describe("against the Jellyfin 12.4 OpenAPI subset", () => {
	it("is the pinned version", () => {
		expect(subset.version).toBe("12.4.0");
	});

	it("the fake's data uses real field names", () => {
		const d = fixtures();
		for (const i of [
			d.film,
			d.series,
			d.season,
			...d.episodes,
			d.recording,
			d.album,
			...d.tracks,
			d.book,
			...d.channels,
			...d.programmes,
			...d.views,
		])
			expect(unknown(i, "BaseItemDto")).toEqual([]);
		expect(unknown(d.hub, "UserDto")).toEqual([]);
		expect(unknown(d.kid.Policy!, "UserPolicy")).toEqual([]);
		for (const t of d.timers) expect(unknown(t, "TimerInfoDto")).toEqual([]);
		for (const t of d.seriesTimers)
			expect(unknown(t, "SeriesTimerInfoDto")).toEqual([]);
		expect(subset.schemas.RecordingStatus!.enum).toEqual(
			expect.arrayContaining(["New", "InProgress"]),
		);
	});

	it("the plugin's device profile and progress reports use real names", () => {
		const profile = deviceProfile(parseSettings({ url: "http://x" }));
		expect(unknown(profile, "DeviceProfile")).toEqual([]);
		for (const p of profile.DirectPlayProfiles)
			expect(unknown(p, "DirectPlayProfile")).toEqual([]);
		for (const p of profile.TranscodingProfiles)
			expect(unknown(p, "TranscodingProfile")).toEqual([]);
		for (const p of profile.SubtitleProfiles)
			expect(unknown(p, "SubtitleProfile")).toEqual([]);
		for (const p of profile.CodecProfiles) {
			expect(unknown(p, "CodecProfile")).toEqual([]);
			for (const c of p.Conditions)
				expect(unknown(c, "ProfileCondition")).toEqual([]);
		}
		for (const name of [
			"UserId",
			"DeviceProfile",
			"MaxStreamingBitrate",
			"StartTimeTicks",
			"AudioStreamIndex",
			"SubtitleStreamIndex",
			"EnableDirectPlay",
			"EnableDirectStream",
			"EnableTranscoding",
			"AllowVideoStreamCopy",
			"AllowAudioStreamCopy",
			"AutoOpenLiveStream",
			"AlwaysBurnInSubtitleWhenTranscoding",
		])
			expect(fields("PlaybackInfoDto").has(name)).toBe(true);
		for (const name of [
			"ItemId",
			"MediaSourceId",
			"PlaySessionId",
			"LiveStreamId",
			"PositionTicks",
			"IsPaused",
			"CanSeek",
			"PlayMethod",
			"AudioStreamIndex",
			"SubtitleStreamIndex",
		])
			expect(fields("PlaybackProgressInfo").has(name)).toBe(true);
		expect(fields("PlaybackStopInfo").has("LiveStreamId")).toBe(true);
		expect(subset.schemas.SessionMessageType!.enum).toEqual(
			expect.arrayContaining([
				"ForceKeepAlive",
				"KeepAlive",
				"LibraryChanged",
				"UserDataChanged",
				"TimerCreated",
				"TimerCancelled",
				"SeriesTimerCreated",
				"SeriesTimerCancelled",
			]),
		);
	});

	it("the routes and query parameters the plugin uses exist", () => {
		const has = (path: string, method: string, params: string[] = []) => {
			const op = subset.paths[path]?.[method];
			expect(op, `${method} ${path}`).toBeDefined();
			for (const p of params) expect(op, `${path} ${p}`).toContain(p);
		};
		has("/Items", "get", [
			"userId",
			"parentId",
			"recursive",
			"includeItemTypes",
			"searchTerm",
			"sortBy",
			"sortOrder",
			"startIndex",
			"limit",
			"fields",
			"genres",
			"albumArtistIds",
			"artistIds",
			"isFavorite",
			"mediaTypes",
			"filters",
		]);
		has("/LiveTv/Programs", "get", [
			"channelIds",
			"minEndDate",
			"maxStartDate",
			"sortBy",
		]);
		has("/LiveTv/Channels", "get", ["enableFavoriteSorting", "enableUserData"]);
		has("/LiveTv/Timers/Defaults", "get", ["programId"]);
		has("/LiveTv/Timers", "post");
		has("/LiveTv/SeriesTimers", "post");
		has("/LiveTv/Timers/{timerId}", "delete");
		has("/LiveTv/SeriesTimers/{timerId}", "delete");
		has("/Items/{itemId}/Images/{imageType}", "get", [
			"maxWidth",
			"quality",
			"tag",
		]);
		has("/Videos/{itemId}/stream", "get", [
			"static",
			"mediaSourceId",
			"playSessionId",
			"tag",
		]);
		has("/Videos/{itemId}/stream.{container}", "get", [
			"startTimeTicks",
			"liveStreamId",
		]);
		has(
			"/Videos/{routeItemId}/{routeMediaSourceId}/Subtitles/{routeIndex}/{routeStartPositionTicks}/Stream.{routeFormat}",
			"get",
		);
		has("/LiveStreams/Close", "post", ["liveStreamId"]);
		has("/Shows/NextUp", "get", ["seriesId"]);
		has("/Shows/{seriesId}/Episodes", "get", ["seasonId"]);
		has("/LiveTv/Recordings", "get", ["isInProgress"]);
		// Sign-in (D9).
		has("/QuickConnect/Enabled", "get");
		has("/QuickConnect/Initiate", "post");
		has("/QuickConnect/Connect", "get", ["secret"]);
		has("/Users/AuthenticateWithQuickConnect", "post");
		has("/Users/AuthenticateByName", "post");
		has("/Sessions/Logout", "post");
		for (const f of ["Code", "Secret", "Authenticated"])
			expect(fields("QuickConnectResult").has(f)).toBe(true);
		for (const f of ["AccessToken", "User"])
			expect(fields("AuthenticationResult").has(f)).toBe(true);
	});
});

describe("mapping", () => {
	it("makes image refs without URLs and reads them back", () => {
		const id = "0".repeat(31) + "a";
		const img = image(id, "P", "abc123")!;
		expect(img.small).toBe(`${id}:P:s:abc123`);
		expect(parseImageRef(img.full)).toEqual({
			itemId: id,
			type: "Primary",
			width: 1440,
			tag: "abc123",
		});
		expect(parseImageRef("../etc:P:s:x")).toBeNull();
		expect(image(id, "P", "bad/tag")).toBeUndefined();
	});

	it("gives an episode its series' poster and its own still", () => {
		const d = fixtures();
		const ep = videoItem(d.episodes[1]!)!;
		expect(ep).toMatchObject({
			kind: "episode",
			seasonNumber: 1,
			episodeNumber: 2,
			runtimeSec: 420,
		});
		expect(ep.poster?.small).toContain(":P:s:dd44");
		expect(ep.wide?.small).toContain(":P:s:ee2");
	});

	it("works out access schedules in the hub's time zone", () => {
		// Thursday 26 November 2026, 18:00 UTC.
		const t = Date.parse("2026-11-26T18:00:00Z");
		expect(access([], t, "UTC")).toEqual({ allowed: true });
		expect(
			access([{ DayOfWeek: "Weekday", StartHour: 17, EndHour: 19 }], t, "UTC"),
		).toEqual({ allowed: true });
		expect(
			access([{ DayOfWeek: "Weekend", StartHour: 9, EndHour: 11.5 }], t, "UTC"),
		).toEqual({ allowed: false, nextAllowedAt: "2026-11-28T09:00:00.000Z" });
		// 18:00 UTC is 19:00 in Paris: outside 17–19 there.
		expect(
			access(
				[{ DayOfWeek: "Thursday", StartHour: 17, EndHour: 19 }],
				t,
				"Europe/Paris",
			).allowed,
		).toBe(false);
	});

	it("reads settings with kids defaults", () => {
		expect(
			parseSettings({ url: "http://x/", presentation: "kids" }),
		).toMatchObject({
			url: "http://x",
			channels: [],
			search: false,
			music: false,
		});
		expect(parseSettings({ url: "http://x" })).toMatchObject({
			channels: null,
			search: true,
			music: true,
			maxBitrate: 8_000_000,
			maxHeight: 1080,
		});
		expect(() => parseSettings({ url: "x" })).toThrow(/http/);
	});

	it("reads the time limits, keeping a query's under the core's", () => {
		expect(parseSettings({ url: "http://x" })).toMatchObject({
			queryTimeoutSec: 8,
			backgroundTimeoutSec: 90,
		});
		expect(
			parseSettings({
				url: "http://x",
				queryTimeoutSec: 30,
				backgroundTimeoutSec: 240,
			}),
		).toMatchObject({ queryTimeoutSec: 9, backgroundTimeoutSec: 240 });
		expect(
			parseSettings({
				url: "http://x",
				queryTimeoutSec: 0,
				backgroundTimeoutSec: 1,
			}),
		).toMatchObject({ queryTimeoutSec: 2, backgroundTimeoutSec: 15 });
	});
});
