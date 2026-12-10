/**
 * Playback decisions and sessions (docs/plugins/jellyfin.md#playback).
 *
 * - `PlaybackInfo` with the hub's device profile decides direct play or transcode. Direct play
 *   is the file with byte ranges (`seek: "range"`); anything else, and every live channel, is a
 *   progressive MP4 (or MP3 for audio) transcode, served `unbounded` (ADR-019) and
 *   asked for again to seek (`seek: "restart"`). No HLS (D2).
 * - Each stream gets an opaque ref, forgotten when its session stops; refs never hold the token.
 * - Text subtitles become WebVTT tracks (ADR-019); image subtitles are drawn into a
 *   transcode when asked for (`subtitle`).
 * - Progress from the core (`media.progress`) is reported to Jellyfin as any client does (D10),
 *   with the play session id from `PlaybackInfo`; stopping closes a live stream so the tuner is
 *   freed.
 */
import { randomBytes } from "node:crypto";
import {
	PluginError,
	type MediaContentType,
	type VideoAudioTrack,
	type VideoStream,
	type VideoTextTrack,
	failureFields,
	RestError,
} from "@skyhold/sdk";
import type { JellyfinApi } from "./api";
import { toSec, toTicks } from "./mapping";
import type { Settings } from "./settings";

interface JMediaStream {
	Type?: string;
	Index?: number;
	Codec?: string;
	Language?: string;
	DisplayTitle?: string;
	Title?: string;
	IsDefault?: boolean;
	IsForced?: boolean;
	IsHearingImpaired?: boolean;
	IsExternal?: boolean;
	IsTextSubtitleStream?: boolean;
	DeliveryMethod?: string;
}

interface JMediaSource {
	Id?: string;
	Container?: string;
	Size?: number;
	RunTimeTicks?: number;
	ETag?: string;
	SupportsDirectPlay?: boolean;
	SupportsTranscoding?: boolean;
	TranscodingUrl?: string;
	TranscodingSubProtocol?: string;
	LiveStreamId?: string;
	IsInfiniteStream?: boolean;
	MediaStreams?: JMediaStream[];
	DefaultAudioStreamIndex?: number;
	DefaultSubtitleStreamIndex?: number;
}

interface JPlaybackInfo {
	MediaSources?: JMediaSource[];
	PlaySessionId?: string;
	ErrorCode?: string;
}

/** What the hub decodes (spike S5: H.264 1080p and VP9 1080p on the panel). */
export function deviceProfile(settings: Settings, audioOnly = false) {
	const height = String(settings.maxHeight);
	return {
		Name: "Skyhold",
		MaxStreamingBitrate: settings.maxBitrate,
		MaxStaticBitrate: settings.maxBitrate,
		MusicStreamingTranscodingBitrate: 192_000,
		DirectPlayProfiles: [
			...(audioOnly
				? []
				: [
						{
							Type: "Video",
							Container: "mp4,m4v",
							VideoCodec: "h264",
							AudioCodec: "aac,mp3,opus,flac",
						},
						{
							Type: "Video",
							Container: "webm",
							VideoCodec: "vp8,vp9,av1",
							AudioCodec: "opus,vorbis",
						},
					]),
			{ Type: "Audio", Container: "mp3", AudioCodec: "mp3" },
			{ Type: "Audio", Container: "m4a,m4b,mp4", AudioCodec: "aac,alac" },
			{ Type: "Audio", Container: "flac", AudioCodec: "flac" },
			{ Type: "Audio", Container: "ogg,oga,opus", AudioCodec: "opus,vorbis" },
			{ Type: "Audio", Container: "webm,webma", AudioCodec: "opus,vorbis" },
			{ Type: "Audio", Container: "wav", AudioCodec: "pcm_s16le,pcm_s24le" },
		],
		TranscodingProfiles: [
			{
				Type: "Video",
				Container: "mp4",
				VideoCodec: "h264",
				AudioCodec: "aac",
				Protocol: "http",
				Context: "Streaming",
				MaxAudioChannels: "2",
				CopyTimestamps: false,
				BreakOnNonKeyFrames: true,
			},
			{
				Type: "Audio",
				Container: "mp3",
				AudioCodec: "mp3",
				Protocol: "http",
				Context: "Streaming",
				MaxAudioChannels: "2",
			},
		],
		ContainerProfiles: [],
		CodecProfiles: [
			{
				Type: "Video",
				Codec: "h264",
				Conditions: [
					{
						Condition: "LessThanEqual",
						Property: "Height",
						Value: height,
						IsRequired: false,
					},
					{
						Condition: "LessThanEqual",
						Property: "VideoBitDepth",
						Value: "8",
						IsRequired: false,
					},
				],
			},
			{
				Type: "Video",
				Codec: "vp9,av1",
				Conditions: [
					{
						Condition: "LessThanEqual",
						Property: "Height",
						Value: height,
						IsRequired: false,
					},
				],
			},
		],
		SubtitleProfiles: [
			{ Format: "vtt", Method: "External" },
			{ Format: "subrip", Method: "External" },
			{ Format: "srt", Method: "External" },
			{ Format: "ass", Method: "External" },
			{ Format: "ssa", Method: "External" },
			{ Format: "pgssub", Method: "Encode" },
			{ Format: "dvdsub", Method: "Encode" },
			{ Format: "dvbsub", Method: "Encode" },
		],
	};
}

const VIDEO_TYPES: Record<string, MediaContentType> = {
	mp4: "video/mp4",
	m4v: "video/mp4",
	webm: "video/webm",
};
const AUDIO_TYPES: Record<string, MediaContentType> = {
	mp3: "audio/mpeg",
	m4a: "audio/mp4",
	m4b: "audio/mp4",
	mp4: "audio/mp4",
	aac: "audio/aac",
	flac: "audio/flac",
	ogg: "audio/ogg",
	oga: "audio/ogg",
	opus: "audio/ogg",
	webm: "audio/webm",
	webma: "audio/webm",
	wav: "audio/wav",
};

export function contentType(
	header: string | null,
	container: string | undefined,
	audio: boolean,
): MediaContentType | null {
	const fromHeader = (header ?? "").split(";")[0]!.trim().toLowerCase();
	const table = audio ? AUDIO_TYPES : VIDEO_TYPES;
	if (Object.values(table).includes(fromHeader as MediaContentType))
		return fromHeader as MediaContentType;
	if (fromHeader === "audio/x-flac") return "audio/flac";
	return table[(container ?? "").split(",")[0]!.toLowerCase()] ?? null;
}

/** One stream the plugin serves: the Jellyfin path and query it maps to. */
export interface StreamTarget {
	path: string;
	query: Record<string, string>;
	/** A transcode or live stream: no size, no ranges. */
	unbounded: boolean;
	audio: boolean;
	container?: string;
	/** Text tracks are small WebVTT files. */
	text?: boolean;
	/** The session the ref belongs to. */
	key: string;
}

/** A play session: one item (or channel) the hub is playing. */
export interface PlaySession {
	key: string;
	itemId: string;
	mediaSourceId?: string;
	playSessionId?: string;
	liveStreamId?: string;
	method: "DirectPlay" | "Transcode";
	audioStreamIndex?: number;
	subtitleStreamIndex?: number;
	canSeek: boolean;
	started: boolean;
	/** The last position reported. */
	positionSec: number;
	refs: Set<string>;
}

const newRef = () => `st-${randomBytes(9).toString("base64url")}`;

export class Playback {
	private readonly targets = new Map<string, StreamTarget>();
	private readonly sessions = new Map<string, PlaySession>();

	constructor(
		private readonly api: () => JellyfinApi | null,
		private readonly settings: () => Settings,
		private readonly userId: () => string,
		private readonly deviceId: string,
		private readonly preferences: () => {
			audioLanguage?: string;
			subtitleLanguage?: string;
		},
		private readonly log: (message: string, data?: unknown) => void,
	) {}

	target(ref: string): StreamTarget | undefined {
		return this.targets.get(ref);
	}

	session(key: string): PlaySession | undefined {
		return this.sessions.get(key);
	}

	/** A stream for a video item, or for a live channel (`live`). */
	async video(
		itemId: string,
		options: {
			startSec?: number;
			audioTrack?: number;
			subtitle?: number;
			live?: boolean;
		},
	): Promise<VideoStream> {
		const live = options.live === true;
		const startSec = live ? 0 : (options.startSec ?? 0);
		const prefs = this.preferences();
		const { info, source } = await this.decide(itemId, {
			startSec,
			...(options.audioTrack !== undefined
				? { audioTrack: options.audioTrack }
				: {}),
			...(options.subtitle !== undefined ? { subtitle: options.subtitle } : {}),
			live,
			audio: false,
		});
		const streams = source.MediaStreams ?? [];
		const audioTracks: VideoAudioTrack[] = streams
			.filter((s) => s.Type === "Audio" && Number.isInteger(s.Index))
			.slice(0, 100)
			.map((s) => ({
				index: s.Index!,
				label: (s.DisplayTitle ?? s.Title ?? s.Language ?? `${s.Index}`).slice(
					0,
					200,
				),
				...(s.Language ? { language: s.Language.slice(0, 35) } : {}),
				...(s.IsDefault ? { default: true } : {}),
			}));
		const direct =
			!live &&
			source.SupportsDirectPlay === true &&
			options.subtitle === undefined;
		const session = this.open(itemId, info, source, direct, live, options);
		const ref = newRef();
		const startTicks = direct ? 0 : toTicks(startSec);
		this.targets.set(
			ref,
			direct
				? {
						path: `/Videos/${itemId}/stream`,
						query: this.directQuery(source, info),
						unbounded: false,
						audio: false,
						...(source.Container ? { container: source.Container } : {}),
						key: session.key,
					}
				: {
						...this.transcodeTarget(itemId, source, info, startTicks, false),
						key: session.key,
					},
		);
		session.refs.add(ref);
		// Text tracks: WebVTT from Jellyfin, timed from where this stream starts.
		const textTracks: VideoTextTrack[] = [];
		for (const s of streams) {
			if (s.Type !== "Subtitle" || !Number.isInteger(s.Index)) continue;
			if (textTracks.length >= 100) break;
			const text = s.IsTextSubtitleStream === true;
			const track: VideoTextTrack = {
				index: s.Index!,
				kind: s.IsHearingImpaired ? "captions" : "subtitles",
				label: (s.DisplayTitle ?? s.Title ?? s.Language ?? `${s.Index}`).slice(
					0,
					200,
				),
				...(s.Language ? { language: s.Language.slice(0, 35) } : {}),
			};
			const preferred =
				prefs.subtitleLanguage && s.Language === prefs.subtitleLanguage;
			if (s.IsDefault || s.IsForced || preferred) track.default = true;
			if (text && source.Id) {
				const tref = `${ref}.t${s.Index}`;
				this.targets.set(tref, {
					path: `/Videos/${itemId}/${source.Id}/Subtitles/${s.Index}/${startTicks}/Stream.vtt`,
					query: {},
					unbounded: false,
					audio: false,
					text: true,
					key: session.key,
				});
				session.refs.add(tref);
				track.ref = tref;
			}
			textTracks.push(track);
		}
		const duration = toSec(source.RunTimeTicks);
		return {
			ref,
			seek: live ? "none" : direct ? "range" : "restart",
			...(duration && !live ? { durationSec: duration } : {}),
			...(!direct && !live ? { startSec } : {}),
			...(live ? { live: true } : {}),
			audioTracks,
			...(session.audioStreamIndex !== undefined
				? { audioTrack: session.audioStreamIndex }
				: {}),
			textTracks,
			...(options.subtitle !== undefined ? { subtitle: options.subtitle } : {}),
		};
	}

	/** A stream for an audio item (the hub player). */
	async audio(
		itemId: string,
		startSec: number,
	): Promise<{
		ref: string;
		seek: "range" | "restart";
		durationSec?: number;
		startSec?: number;
	}> {
		const { info, source } = await this.decide(itemId, {
			startSec,
			live: false,
			audio: true,
		});
		const direct = source.SupportsDirectPlay === true;
		const session = this.open(itemId, info, source, direct, false, {});
		const ref = newRef();
		this.targets.set(
			ref,
			direct
				? {
						path: `/Audio/${itemId}/stream`,
						query: this.directQuery(source, info),
						unbounded: false,
						audio: true,
						...(source.Container ? { container: source.Container } : {}),
						key: session.key,
					}
				: {
						...this.transcodeTarget(
							itemId,
							source,
							info,
							toTicks(startSec),
							true,
						),
						key: session.key,
					},
		);
		session.refs.add(ref);
		const duration = toSec(source.RunTimeTicks);
		return {
			ref,
			seek: direct ? "range" : "restart",
			...(duration ? { durationSec: duration } : {}),
			...(direct ? (startSec > 0 ? { startSec } : {}) : { startSec }),
		};
	}

	private async decide(
		itemId: string,
		o: {
			startSec: number;
			audioTrack?: number;
			subtitle?: number;
			live: boolean;
			audio: boolean;
		},
	): Promise<{ info: JPlaybackInfo; source: JMediaSource }> {
		const api = this.api();
		if (!api) throw new PluginError("unavailable", "Jellyfin is not connected");
		const settings = this.settings();
		const prefs = this.preferences();
		let info: JPlaybackInfo;
		try {
			info = await api.post<JPlaybackInfo>(`/Items/${itemId}/PlaybackInfo`, {
				UserId: this.userId(),
				DeviceProfile: deviceProfile(settings, o.audio),
				MaxStreamingBitrate: settings.maxBitrate,
				StartTimeTicks: toTicks(o.startSec),
				...(o.audioTrack !== undefined
					? { AudioStreamIndex: o.audioTrack }
					: {}),
				...(o.subtitle !== undefined
					? { SubtitleStreamIndex: o.subtitle }
					: {}),
				// A chosen audio track or burned-in subtitle needs the server to transcode.
				EnableDirectPlay:
					!o.live && o.audioTrack === undefined && o.subtitle === undefined,
				EnableDirectStream: false,
				EnableTranscoding: true,
				AllowVideoStreamCopy: true,
				AllowAudioStreamCopy: true,
				AutoOpenLiveStream: o.live,
				AlwaysBurnInSubtitleWhenTranscoding: false,
			});
		} catch (error) {
			if (error instanceof RestError && error.kind === "not-found")
				throw new PluginError("not-found", "That item is not in Jellyfin");
			if (o.live && error instanceof RestError && error.kind === "http")
				throw new PluginError("tuners-busy", "All TV tuners are in use");
			throw error;
		}
		if (info.ErrorCode === "NotAllowed")
			throw new PluginError("not-allowed", "Jellyfin does not allow that now");
		if (info.ErrorCode === "NoCompatibleStream")
			throw new PluginError("cannot-play", "Can't play this here");
		if (info.ErrorCode)
			throw new PluginError("unavailable", "Jellyfin could not play that");
		const source = info.MediaSources?.[0];
		if (
			!source ||
			(!source.SupportsDirectPlay &&
				!source.TranscodingUrl &&
				!source.SupportsTranscoding)
		)
			throw new PluginError("cannot-play", "Can't play this here");
		// The instance's or user's preferred audio language picks the track when none was chosen.
		if (o.audioTrack === undefined && prefs.audioLanguage) {
			const match = source.MediaStreams?.find(
				(s) => s.Type === "Audio" && s.Language === prefs.audioLanguage,
			);
			if (match && match.Index !== source.DefaultAudioStreamIndex && !o.live)
				return this.decide(itemId, { ...o, audioTrack: match.Index! });
		}
		return { info, source };
	}

	private open(
		itemId: string,
		info: JPlaybackInfo,
		source: JMediaSource,
		direct: boolean,
		live: boolean,
		options: { audioTrack?: number; subtitle?: number },
	): PlaySession {
		const key = itemId;
		const previous = this.sessions.get(key);
		// A new stream for the same item (a seek or a track change) keeps reporting as one session,
		// but the old stream's refs and live stream go.
		if (previous) {
			for (const r of previous.refs) this.targets.delete(r);
			if (
				previous.liveStreamId &&
				previous.liveStreamId !== source.LiveStreamId
			)
				void this.closeLive(previous.liveStreamId);
		}
		const session: PlaySession = {
			key,
			itemId,
			...(source.Id ? { mediaSourceId: source.Id } : {}),
			...(info.PlaySessionId ? { playSessionId: info.PlaySessionId } : {}),
			...(live && source.LiveStreamId
				? { liveStreamId: source.LiveStreamId }
				: {}),
			method: direct ? "DirectPlay" : "Transcode",
			...(options.audioTrack !== undefined
				? { audioStreamIndex: options.audioTrack }
				: source.DefaultAudioStreamIndex !== undefined
					? { audioStreamIndex: source.DefaultAudioStreamIndex }
					: {}),
			...(options.subtitle !== undefined
				? { subtitleStreamIndex: options.subtitle }
				: {}),
			canSeek: !live,
			started: previous?.started ?? false,
			positionSec: previous?.positionSec ?? 0,
			refs: new Set(),
		};
		this.sessions.set(key, session);
		return session;
	}

	private directQuery(
		source: JMediaSource,
		info: JPlaybackInfo,
	): Record<string, string> {
		return {
			static: "true",
			...(source.Id ? { mediaSourceId: source.Id } : {}),
			deviceId: this.deviceId,
			...(info.PlaySessionId ? { playSessionId: info.PlaySessionId } : {}),
			...(source.ETag ? { tag: source.ETag } : {}),
		};
	}

	/** The server's transcoding URL (progressive, HTTP), started at `startTicks`. */
	private transcodeTarget(
		itemId: string,
		source: JMediaSource,
		info: JPlaybackInfo,
		startTicks: number,
		audio: boolean,
	): Omit<StreamTarget, "key"> {
		if (source.TranscodingUrl && source.TranscodingSubProtocol !== "hls") {
			const u = new URL(source.TranscodingUrl, "http://jellyfin.invalid");
			const query: Record<string, string> = {};
			for (const [k, v] of u.searchParams) {
				// Credentials travel in the header only; the start is ours.
				if (/^(api_?key|starttimeticks)$/i.test(k)) continue;
				query[k] = v;
			}
			if (startTicks > 0) query.StartTimeTicks = String(startTicks);
			return {
				path: u.pathname,
				query,
				unbounded: true,
				audio,
				container: audio ? "mp3" : "mp4",
			};
		}
		// No URL from the server (or only HLS): ask for a progressive transcode directly.
		const settings = this.settings();
		return {
			path: audio
				? `/Audio/${itemId}/stream.mp3`
				: `/Videos/${itemId}/stream.mp4`,
			query: {
				...(source.Id ? { mediaSourceId: source.Id } : {}),
				deviceId: this.deviceId,
				...(info.PlaySessionId ? { playSessionId: info.PlaySessionId } : {}),
				...(audio
					? { audioCodec: "mp3", audioBitRate: "192000", maxAudioChannels: "2" }
					: {
							videoCodec: "h264",
							audioCodec: "aac",
							maxHeight: String(settings.maxHeight),
							videoBitRate: String(settings.maxBitrate - 192_000),
							audioBitRate: "192000",
							maxAudioChannels: "2",
						}),
				...(source.LiveStreamId ? { liveStreamId: source.LiveStreamId } : {}),
				...(startTicks > 0 ? { startTimeTicks: String(startTicks) } : {}),
			},
			unbounded: true,
			audio,
			container: audio ? "mp3" : "mp4",
		};
	}

	/** Report the core's progress for one item or channel to Jellyfin (D10). */
	async progress(
		key: string,
		state: "playing" | "paused" | "stopped" | "ended",
		positionSec: number,
	): Promise<void> {
		const s = this.sessions.get(key);
		const api = this.api();
		if (!s || !api) return;
		s.positionSec = Math.max(0, positionSec);
		const body = {
			ItemId: s.itemId,
			...(s.mediaSourceId ? { MediaSourceId: s.mediaSourceId } : {}),
			...(s.playSessionId ? { PlaySessionId: s.playSessionId } : {}),
			...(s.liveStreamId ? { LiveStreamId: s.liveStreamId } : {}),
			PositionTicks: toTicks(Math.max(0, positionSec)),
		};
		try {
			if (state === "stopped" || state === "ended") {
				this.sessions.delete(key);
				for (const r of s.refs) this.targets.delete(r);
				if (s.started) await api.send("/Sessions/Playing/Stopped", body);
				if (s.liveStreamId) await this.closeLive(s.liveStreamId);
				return;
			}
			const full = {
				...body,
				IsPaused: state === "paused",
				CanSeek: s.canSeek,
				PlayMethod: s.method,
				...(s.audioStreamIndex !== undefined
					? { AudioStreamIndex: s.audioStreamIndex }
					: {}),
				...(s.subtitleStreamIndex !== undefined
					? { SubtitleStreamIndex: s.subtitleStreamIndex }
					: {}),
			};
			if (!s.started) {
				await api.send("/Sessions/Playing", full);
				s.started = true;
			} else await api.send("/Sessions/Playing/Progress", full);
		} catch (error) {
			// A lost report only affects Jellyfin's resume point; the next one carries the position.
			this.log("Reporting progress failed", failureFields(error));
		}
	}

	private async closeLive(liveStreamId: string): Promise<void> {
		try {
			await this.api()?.send("/LiveStreams/Close", undefined, { liveStreamId });
		} catch (error) {
			this.log("Closing a live stream failed", failureFields(error));
		}
	}

	/** Stop every session (the plugin is stopping): report them stopped, free the tuners. */
	async stopAll(): Promise<void> {
		await Promise.all(
			[...this.sessions.values()].map((s) =>
				this.progress(s.key, "stopped", s.positionSec),
			),
		);
	}
}
