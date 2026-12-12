import { describe, expect, it } from "vitest";
import {
	acceptCapabilityData,
	CAPABILITY_QUERIES,
	project,
	VIDEO_RESULT_SPECS,
	checkCapabilityData,
	checkVideoQuery,
	checkVideoResult,
	mapVideoIds,
	mapVideoRefs,
	type Programme,
	type TvLiveState,
	type VideoItem,
	type VideoLibraryState,
	type VideoStream,
} from "../src";

const img = (id: string) => ({
	small: `${id}:p:s`,
	screen: `${id}:p:m`,
	full: `${id}:p:l`,
});
const episode: VideoItem = {
	id: "e1",
	kind: "episode",
	name: "The Pool",
	seriesId: "s1",
	seriesName: "Bluey",
	seasonId: "se1",
	seasonNumber: 1,
	episodeNumber: 3,
	runtimeSec: 420,
	poster: img("e1"),
	resumeSec: 60,
	played: false,
	playable: true,
};
const programme: Programme = {
	id: "pr1",
	channelId: "c1",
	title: "News",
	start: "2026-11-26T18:00:00Z",
	end: "2026-11-26T18:30:00Z",
	image: img("pr1"),
	timer: "t1",
	flags: { news: true },
};
const library: VideoLibraryState = {
	version: 1,
	libraries: [{ id: "l1", name: "Films", kind: "films", count: 3 }],
	presentation: "standard",
	features: { search: true, record: true },
	access: { allowed: true },
	updatedAt: "2026-11-26T18:00:00Z",
};
const tv: TvLiveState = {
	version: 1,
	available: true,
	channels: [
		{ id: "c1", number: "1", name: "BBC One", logo: img("c1"), now: programme },
	],
	features: { record: true },
	updatedAt: "2026-11-26T18:00:00Z",
};
const stream: VideoStream = {
	ref: "st-abc",
	seek: "restart",
	startSec: 60,
	durationSec: 420,
	audioTracks: [{ index: 1, label: "English", language: "en", default: true }],
	audioTrack: 1,
	textTracks: [
		{ index: 2, kind: "subtitles", label: "English", ref: "st-abc.2.vtt" },
		{ index: 3, kind: "subtitles", label: "Français (PGS)" },
	],
};

describe("video.library and tv.live (D3)", () => {
	it("accepts valid state and refuses bad state", () => {
		expect(checkCapabilityData("video.library", library)).toBeNull();
		expect(checkCapabilityData("tv.live", tv)).toBeNull();
		expect(
			checkCapabilityData("video.library", { ...library, presentation: "x" }),
		).toMatch(/presentation/);
		expect(
			acceptCapabilityData("tv.live", {
				...tv,
				channels: [{ ...tv.channels[0], now: { ...programme, start: "soon" } }],
			}),
		).toMatchObject({ ok: true, dropped: ["/channels/0/now"] });
		expect(
			checkCapabilityData("tv.live", {
				...tv,
				channels: [{ ...tv.channels[0], name: undefined }],
			}),
		).toBe("/channels/0/name: missing");
	});

	it("checks query parameters", () => {
		expect(checkVideoQuery("video.list", { library: "l1" })).toBeNull();
		expect(checkVideoQuery("video.list", { library: "l1", sort: "x" })).toBe(
			"bad sort",
		);
		expect(checkVideoQuery("video.search", { text: " " })).toBe("needs text");
		expect(
			checkVideoQuery("video.playback", {
				id: "e1",
				startSec: 60,
				audioTrack: 1,
			}),
		).toBeNull();
		expect(
			checkVideoQuery("tv.guide", {
				from: "2026-11-26T18:00:00Z",
				to: "2026-11-29T18:00:00Z",
			}),
		).toMatch(/48 hours/);
		expect(checkVideoQuery("tv.playback", {})).toBe("needs channel");
	});

	it("checks results", () => {
		expect(checkVideoResult("video.playback", stream)).toBeNull();
		expect(
			checkVideoResult("video.playback", { ...stream, seek: "jump" }),
		).toBe("/seek: not one of the allowed values");
		expect(
			project(VIDEO_RESULT_SPECS["video.playback"], {
				...stream,
				textTracks: [{ index: 1, kind: "subtitles", label: "x", ref: "a/b" }],
			}),
		).toMatchObject({ ok: true, dropped: ["/textTracks/0/ref"] });
		expect(
			checkVideoResult("video.item", { item: episode, children: [] }),
		).toBeNull();
		expect(
			checkVideoResult("tv.guide", {
				rows: [{ channelId: "c1", programmes: [programme] }],
			}),
		).toBeNull();
		expect(
			checkVideoResult("tv.recordings", {
				timers: [
					{
						id: "t1",
						channelId: "c1",
						title: "News",
						start: programme.start,
						end: programme.end,
						state: "scheduled",
					},
				],
				series: [{ id: "st1", title: "Bluey" }],
			}),
		).toBeNull();
	});

	it("prefixes every id and maps every ref", () => {
		const pre = (s: string) => `jf/${s}`;
		expect(
			mapVideoIds("result", "video.item", { item: episode, children: [] }, pre),
		).toMatchObject({
			item: { id: "jf/e1", seriesId: "jf/s1", seasonId: "jf/se1" },
		});
		expect(
			mapVideoIds("params", "video.list", { library: "l1", cursor: "c" }, pre),
		).toEqual({ library: "jf/l1", cursor: "jf/c" });
		expect(mapVideoIds("state", "", tv, pre)).toMatchObject({
			channels: [
				{
					id: "jf/c1",
					now: { id: "jf/pr1", channelId: "jf/c1", timer: "jf/t1" },
				},
			],
		});
		expect(mapVideoIds("state", "", library, pre)).toMatchObject({
			libraries: [{ id: "jf/l1" }],
		});
		const url = (r: string) => `/_media/jf/${r}`;
		const mapped = mapVideoRefs("video.playback", stream, url) as VideoStream;
		expect(mapped.ref).toBe("/_media/jf/st-abc");
		expect(mapped.textTracks.map((t) => t.ref)).toEqual([
			"/_media/jf/st-abc.2.vtt",
			undefined,
		]);
		expect(
			(mapVideoRefs("state", tv, url) as TvLiveState).channels[0]!.now!.image!
				.small,
		).toBe("/_media/jf/pr1:p:s");
	});

	it("is registered for capability queries", () => {
		expect(CAPABILITY_QUERIES["video.library"]!.queries).toContain(
			"video.playback",
		);
		expect(CAPABILITY_QUERIES["tv.live"]!.queries).toContain("tv.guide");
	});
});
