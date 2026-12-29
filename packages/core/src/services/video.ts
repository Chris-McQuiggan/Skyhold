/**
 * The hub's native video session (design 4.6, docs/plugins/jellyfin.md "Watch widget: playing"):
 * a video or live channel from a `video.library` or `tv.live` provider, played inside the widget
 * that started it. State at `media.video`; the widget's `<video>` element follows it and reports
 * with the UI-only `video.report`.
 *
 * - `video.play` (UI only) asks the provider for a stream through the widget's source mapping
 *   (ADR-029): `video.playback` for an item, `tv.playback` for a channel. Only media URLs reach
 *   the renderer (ADR-019).
 * - A ranged stream seeks in the element; a restart stream is asked for again at the new
 *   position; a live stream cannot seek, and pausing it stops the stream so the tuner is freed.
 * - It is a hub source (ADR-022): starting it pauses the hub player and a cast, and they pause it;
 *   the doorbell pauses it and resumes it; `media.play`, `pause`, `stop` and `seek` without a
 *   player reach it (MQTT too). Its loudness is the hub's Media volume and its library
 *   instance's level adjustment, applied by the renderer (ADR-036).
 * - `media.next` and `media.previous` go to the channel or episode beside it (video-beside.ts),
 *   an episode from where it was left; with none left it plays on. The session says what they are.
 * - The buttons for a video on the panel use the UI-only `video.media`, which names its widget, so
 *   they never reach something else that plays.
 * - Closing or minimising its widget stops it; the widget's snapshot keeps the item and position
 *   for resuming, never a stream URL.
 * - The item's provider receives `media.progress` (ADR-030) on start, every 10 s while playing,
 *   on pause and on stop, so its resume points and watched state follow (Jellyfin D10).
 */
import { onMediaInterrupts } from "./media-interrupts";
import type {
	PhotoDetail,
	TvLiveState,
	VideoAudioTrack,
	VideoQueries,
	VideoStream,
	VideoTextTrack,
} from "@skyhold/sdk";
import type { Clock } from "../clock";
import {
	CommandError,
	type CallContext,
	type CommandRegistry,
} from "../commands/registry";
import type { EventBus } from "../events";
import type { Logger } from "../log";
import type { CapabilityStore } from "../plugins/capability-store";
import type { PluginHost } from "../plugins/host";
import { splitId, type QueryService } from "../plugins/queries";
import type { StateTree } from "../state";
import {
	ALONE,
	channelsBeside,
	episodesBeside,
	type Beside,
	type VideoChoice,
} from "./video-beside";

const PROGRESS_EVERY_MS = 10_000;
const MEDIA_URL =
	/^(\/_media\/|skyhold:\/\/ui\/_media\/)[A-Za-z0-9._~:%/-]{1,400}$/;

export interface VideoSession {
	widgetId: string;
	/** Instance-prefixed item id, or channel id when `live`. */
	id: string;
	live: boolean;
	/** A video among someone's photos (`photos`), which keeps no place and reports no progress. */
	photo?: boolean;
	title: string;
	/** A second line: the series and episode, or the programme on a channel. */
	detail?: string;
	artworkUrl?: string;
	/** Changes with each stream; reports for an older one are ignored. */
	generation: number;
	src: {
		url: string;
		seek: VideoStream["seek"];
		/** Where the stream starts in the item (a restart stream). */
		startSec: number;
		audioTracks: VideoAudioTrack[];
		audioTrack?: number;
		textTracks: VideoTextTrack[];
		/** The text track drawn into the stream. */
		subtitle?: number;
	} | null;
	/** What the element should do. */
	desired: "playing" | "paused" | "stopped";
	state: "loading" | "playing" | "paused" | "stopped" | "ended" | "error";
	/** Why it stopped: a short code the widget explains. */
	error?:
		"unavailable" | "tuners-busy" | "cannot-play" | "failed" | "not-allowed";
	positionSec: number;
	measuredAt: number;
	durationSec?: number;
	/** A seek within a ranged stream: the element seeks when `seq` changes. */
	seek?: { seconds: number; seq: number };
	pauseReason?: "doorbell" | "hub" | "other-source";
	/** Until the sound is turned on again, the volume is changed or something else is played. */
	muted: boolean;
	/** What `media.next` and `media.previous` would play; absent while unknown, or when none. */
	next?: { title: string };
	previous?: { title: string };
}

interface PlayArgs extends VideoChoice {
	widgetId: string;
	photo?: boolean;
	startSec?: number;
	audioTrack?: number;
	subtitle?: number;
}

const ACTIONS = ["play", "pause", "stop", "seek", "next", "previous"] as const;
type VideoAction = (typeof ACTIONS)[number];

export class VideoService {
	private s: VideoSession | null = null;
	private generation = 0;
	private seekSeq = 0;
	private lastProgressAt = 0;
	/** What comes after and before what plays, once its provider has said. */
	private beside: Beside | null = null;
	/** Called when video starts playing, so other hub sources pause (ADR-022). */
	onPlaying: () => void = () => {};

	constructor(
		private readonly state: StateTree,
		private readonly events: EventBus,
		private readonly clock: Clock,
		private readonly queries: QueryService,
		private readonly plugins: PluginHost,
		private readonly capabilities: Pick<CapabilityStore, "entry">,
		private readonly log: Logger,
	) {
		this.publish();
		onMediaInterrupts(this.events, {
			pause: () => {
				if (this.s?.desired === "playing") this.pause("doorbell");
			},
			resume: () => {
				if (this.s?.pauseReason === "doorbell") void this.resume();
			},
		});
		for (const type of ["widget.closed", "widget.minimised"])
			this.events.on(type, (e) => {
				const d = e.data as { widgetId: string };
				if (this.s?.widgetId === d.widgetId) this.stop();
			});
	}

	current(): VideoSession | null {
		return this.s;
	}

	/** Video that is loaded and not stopped: the hub's session. */
	active(): boolean {
		return !!this.s && this.s.desired !== "stopped" && this.s.state !== "ended";
	}

	/** Playing or meant to: not paused, stopped or ended. */
	playing(): boolean {
		return this.active() && this.s!.desired === "playing";
	}

	/** On screen, even once it has ended or failed: with what follows it, or why it failed. */
	onScreen(): boolean {
		return !!this.s && this.s.state !== "stopped";
	}

	muted(): boolean {
		return this.s?.muted === true;
	}

	/** Mute what plays, or turn its sound on again (`media.mute`). */
	setMuted(muted: boolean): void {
		if (!this.s || this.s.muted === muted) return;
		this.s.muted = muted;
		this.publish();
	}

	/** The Watch widget playing a video, for the idle rules (design 4.7); null otherwise. */
	watching(): string | null {
		const s = this.s;
		return s &&
			s.desired === "playing" &&
			(s.state === "playing" || s.state === "loading")
			? s.widgetId
			: null;
	}

	/** Pause for another hub source that started (ADR-022). */
	pauseFor(reason: "other-source"): void {
		if (this.s?.desired === "playing") this.pause(reason);
	}

	// ---- Commands -----------------------------------------------------------------------------

	registerCommands(registry: CommandRegistry): void {
		const ID = { type: "string", minLength: 3, maxLength: 500 } as const;
		registry.register<PlayArgs, void>({
			commandId: "video.play",
			// Started by a person in the Watch widget; UI-only (no exposure table change).
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["widgetId", "id", "title"],
				properties: {
					widgetId: { type: "string", minLength: 1, maxLength: 100 },
					id: ID,
					live: { type: "boolean" },
					photo: { type: "boolean" },
					startSec: { type: "number", minimum: 0, maximum: 7 * 86_400 },
					audioTrack: { type: "integer", minimum: 0, maximum: 10_000 },
					subtitle: { type: "integer", minimum: 0, maximum: 10_000 },
					title: { type: "string", maxLength: 200 },
					detail: { type: "string", maxLength: 200 },
					artworkUrl: { type: "string", maxLength: 500 },
				},
			},
			handler: (args) => this.play(args),
		});
		registry.register<
			{ widgetId: string; action: VideoAction; seconds?: number },
			void
		>({
			commandId: "video.media",
			// The buttons of the widget that plays a video, and Now playing's for it. UI-only.
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["widgetId", "action"],
				properties: {
					widgetId: { type: "string", minLength: 1, maxLength: 100 },
					action: { type: "string", enum: [...ACTIONS] },
					// For `seek`.
					seconds: { type: "number", minimum: 0, maximum: 7 * 86_400 },
				},
			},
			handler: ({ widgetId, action, seconds }) => {
				if (this.s?.widgetId !== widgetId)
					throw new CommandError(
						"nothing-playing",
						"No video plays in that widget",
					);
				if (action === "seek" && seconds === undefined)
					throw new CommandError("invalid-args", "Say where to seek to");
				return this.control(action, seconds);
			},
		});
		registry.register<
			{
				generation: number;
				event: string;
				positionSec: number;
				durationSec?: number;
			},
			void
		>({
			commandId: "video.report",
			// The widget's video element reports what it does; not a user action.
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["generation", "event", "positionSec"],
				properties: {
					generation: { type: "integer", minimum: 0 },
					event: {
						type: "string",
						enum: [
							"playing",
							"paused",
							"ended",
							"error",
							"position",
							"waiting",
						],
					},
					positionSec: { type: "number", minimum: 0, maximum: 7 * 86_400 },
					durationSec: { type: "number", minimum: 0, maximum: 7 * 86_400 },
				},
			},
			handler: (r, _ctx: CallContext) => this.report(r),
		});
	}

	/** A media command without a player, when video is the hub's session. */
	async handleMediaCommand(
		commandId: string,
		args: Record<string, unknown>,
	): Promise<boolean> {
		const action = ACTIONS.find((a) => commandId === `media.${a}`);
		if (!action || !this.s) return false;
		await this.control(action, Number(args.seconds));
		return true;
	}

	private async control(action: VideoAction, seconds?: number): Promise<void> {
		switch (action) {
			case "play":
				return this.resume();
			case "pause":
				return this.pause("hub");
			case "stop":
				return this.stop();
			case "seek":
				return this.seekTo(seconds ?? 0);
			case "next":
				return this.skip(1);
			case "previous":
				return this.skip(-1);
		}
	}

	// ---- Playback -------------------------------------------------------------------------

	/** `goesOn`: from what plays to the one beside it, rather than something chosen anew. */
	private async play(a: PlayArgs, goesOn = false): Promise<void> {
		if (!splitId(a.id))
			throw new CommandError("unknown-item", "That item is not from this hub");
		const previous = this.s;
		if (previous && previous.desired !== "stopped") this.progress("stopped");
		const s: VideoSession = {
			widgetId: a.widgetId,
			id: a.id,
			live: a.live === true && !a.photo,
			...(a.photo ? { photo: true } : {}),
			title: a.title,
			...(a.detail ? { detail: a.detail } : {}),
			...(a.artworkUrl && MEDIA_URL.test(a.artworkUrl)
				? { artworkUrl: a.artworkUrl }
				: {}),
			generation: this.generation,
			src: null,
			desired: "playing",
			state: "loading",
			positionSec: a.startSec ?? 0,
			measuredAt: this.clock.now(),
			// Started again, for example with another audio track, it is still the same one.
			muted: previous?.muted === true && (goesOn || previous.id === a.id),
		};
		this.s = s;
		this.beside = null;
		this.onPlaying();
		await this.load(a.startSec ?? 0, a.audioTrack, a.subtitle);
		if (this.s === s) void this.lookBeside(s);
	}

	/**
	 * Go to the channel or episode after this one (1) or before it (-1), and play it: a channel
	 * live, an episode from where it was left. With none left, nothing changes.
	 */
	async skip(step: 1 | -1): Promise<void> {
		const s = this.s;
		if (!s)
			throw new CommandError(
				"nothing-playing",
				"Nothing is playing on the hub",
			);
		if (s.photo)
			throw new CommandError("cannot-skip", "A video among the photos is one");
		// Something else was started, or this was stopped, while its provider was asked.
		const over = () => this.s !== s || s.state === "stopped";
		// The channels may have changed since it started.
		const found = (s.live ? null : this.beside) ?? (await this.lookBeside(s));
		if (over()) return;
		if (!found)
			throw new CommandError("unavailable", "Its library cannot be reached");
		const to = step > 0 ? found.next : found.previous;
		if (!to)
			throw step > 0
				? new CommandError("no-next", "Nothing comes after this")
				: new CommandError("no-previous", "Nothing came before this");
		// Its place is asked for now: it may have been left a moment ago, or on another screen.
		const startSec = to.live
			? undefined
			: (await this.readItem(s, to.id))?.item.resumeSec;
		if (over()) return;
		await this.play(
			{ widgetId: s.widgetId, ...to, ...(startSec ? { startSec } : {}) },
			true,
		);
		const now = this.s;
		if (now?.id === to.id && now.error)
			throw new CommandError(now.error, "That could not be started");
	}

	/** Ask what comes after and before `s`; null when its provider could not say. */
	private async lookBeside(s: VideoSession): Promise<Beside | null> {
		const instanceId = splitId(s.id)?.instanceId ?? "";
		const found = s.photo
			? ALONE
			: s.live
				? channelsBeside(
						s.id,
						this.capabilities.entry("tv.live", instanceId)?.data as
							TvLiveState | undefined,
					)
				: await episodesBeside(s.id, (id) => this.readItem(s, id));
		if (this.s !== s || !found) return found;
		this.beside = found;
		for (const side of ["next", "previous"] as const) {
			const choice = found[side];
			if (choice) s[side] = { title: choice.title };
			else delete s[side];
		}
		this.publish();
		return found;
	}

	private async readItem(
		s: VideoSession,
		id: string,
	): Promise<VideoQueries["video.item"]["result"] | null> {
		const r = await this.queries.query(
			"video.library",
			"video.item",
			{ id },
			undefined,
			s.widgetId,
		);
		return r.ok ? (r.result as VideoQueries["video.item"]["result"]) : null;
	}

	/** Ask the provider for a stream at `startSec`, for the current session. */
	private async load(
		startSec: number,
		audioTrack?: number,
		subtitle?: number,
	): Promise<void> {
		const s = this.s;
		if (!s) return;
		s.state = "loading";
		s.src = null;
		delete s.error;
		this.publish();
		const r = s.photo
			? await this.photoStream(s)
			: s.live
				? await this.queries.query(
						"tv.live",
						"tv.playback",
						{
							channel: s.id,
							...(audioTrack !== undefined ? { audioTrack } : {}),
						},
						undefined,
						s.widgetId,
					)
				: await this.queries.query(
						"video.library",
						"video.playback",
						{
							id: s.id,
							...(startSec > 0 ? { startSec } : {}),
							...(audioTrack !== undefined ? { audioTrack } : {}),
							...(subtitle !== undefined ? { subtitle } : {}),
						},
						undefined,
						s.widgetId,
					);
		// Another play or a stop while waiting wins.
		if (this.s !== s || s.desired === "stopped") return;
		if (!r.ok) {
			s.state = "error";
			s.desired = "stopped";
			const reason = r.error.reason;
			s.error =
				r.error.code === "unavailable" || r.error.code === "no-provider"
					? "unavailable"
					: r.error.code === "not-allowed" || reason === "not-allowed"
						? "not-allowed"
						: reason === "tuners-busy" || reason === "cannot-play"
							? reason
							: "failed";
			this.log.warn("Video could not start", {
				code: r.error.code,
				live: s.live,
			});
			return this.publish();
		}
		const p = r.result as VideoStream;
		s.generation = ++this.generation;
		s.src = {
			url: p.ref,
			seek: p.seek,
			startSec:
				p.seek === "range"
					? 0
					: p.seek === "none"
						? 0
						: (p.startSec ?? startSec),
			audioTracks: p.audioTracks,
			textTracks: p.textTracks,
			...(p.audioTrack !== undefined ? { audioTrack: p.audioTrack } : {}),
			...(p.subtitle !== undefined ? { subtitle: p.subtitle } : {}),
		};
		if (p.durationSec) s.durationSec = p.durationSec;
		s.positionSec = s.live ? 0 : startSec;
		s.measuredAt = this.clock.now();
		// A ranged stream starts at 0: the element seeks to the start position.
		if (p.seek === "range" && startSec > 0)
			s.seek = { seconds: startSec, seq: ++this.seekSeq };
		s.state = s.desired === "playing" ? "loading" : "paused";
		this.publish();
		this.progress(s.desired === "playing" ? "playing" : "paused");
	}

	/** A photo provider's video, as a stream that seeks by range. */
	private async photoStream(s: VideoSession) {
		const r = await this.queries.query(
			"photos",
			"photos.get",
			{ id: s.id },
			undefined,
			s.widgetId,
		);
		if (!r.ok) return r;
		const photo = r.result as PhotoDetail;
		if (!photo.video)
			return {
				ok: false as const,
				error: {
					code: "provider-error" as const,
					message: "Not a video",
					reason: "cannot-play",
				},
			};
		const stream: VideoStream = {
			ref: photo.video,
			seek: "range",
			audioTracks: [],
			textTracks: [],
			...(photo.durationMs ? { durationSec: photo.durationMs / 1000 } : {}),
		};
		return { ok: true as const, result: stream };
	}

	private async resume(): Promise<void> {
		const s = this.s;
		if (!s)
			throw new CommandError(
				"nothing-playing",
				"Nothing is playing on the hub",
			);
		s.desired = "playing";
		delete s.pauseReason;
		// It played to its end: from the start again.
		if (s.state === "ended") s.positionSec = 0;
		this.onPlaying();
		// A live channel rejoins live; a stopped or failed item asks for a stream again.
		if (!s.src) return this.load(s.positionSec, undefined, undefined);
		s.state = "playing";
		this.publish();
		this.progress("playing");
	}

	private pause(reason: NonNullable<VideoSession["pauseReason"]>): void {
		const s = this.s;
		if (!s || s.desired !== "playing") return;
		s.desired = "paused";
		s.pauseReason = reason;
		s.state = "paused";
		s.measuredAt = this.clock.now();
		if (s.live) {
			// Pausing live TV stops the stream so the tuner is freed; Play rejoins live.
			this.progress("stopped");
			s.src = null;
		} else this.progress("paused");
		this.publish();
	}

	private stop(): void {
		const s = this.s;
		if (!s || s.state === "stopped") return;
		// One that ended or failed is no longer playing, but still on screen.
		if (s.desired !== "stopped") this.progress("stopped");
		s.desired = "stopped";
		s.state = "stopped";
		s.src = null;
		s.muted = false;
		delete s.error;
		this.publish();
	}

	private async seekTo(seconds: number): Promise<void> {
		const s = this.s;
		if (!s)
			throw new CommandError(
				"nothing-playing",
				"Nothing is playing on the hub",
			);
		if (s.live) throw new CommandError("not-supported", "Live TV cannot seek");
		const max = s.durationSec ?? seconds;
		const to = Math.min(Math.max(0, seconds), max);
		if (s.src?.seek === "range") {
			s.seek = { seconds: to, seq: ++this.seekSeq };
			s.positionSec = to;
			s.measuredAt = this.clock.now();
			this.publish();
		} else {
			s.positionSec = to;
			if (s.src) await this.load(to, s.src.audioTrack, s.src.subtitle);
			else this.publish();
		}
		this.progress(s.desired === "playing" ? "playing" : "paused");
	}

	/** The widget's report (UI-only `video.report`). */
	private report(r: {
		generation: number;
		event: string;
		positionSec: number;
		durationSec?: number;
	}): void {
		const s = this.s;
		if (!s || !s.src || r.generation !== s.generation) return;
		// A restart stream's element counts from the stream's start.
		s.positionSec = s.live ? 0 : s.src.startSec + r.positionSec;
		s.measuredAt = this.clock.now();
		if (r.durationSec && !s.durationSec && s.src.seek === "range")
			s.durationSec = r.durationSec;
		switch (r.event) {
			case "playing":
				s.state = "playing";
				break;
			case "waiting":
				s.state = "loading";
				break;
			case "paused":
				if (s.desired === "paused") s.state = "paused";
				break;
			case "ended":
				this.progress("ended");
				s.state = "ended";
				s.desired = "stopped";
				s.src = null;
				return this.publish();
			case "error":
				this.progress("stopped");
				s.state = "error";
				s.error = "failed";
				s.desired = "stopped";
				s.src = null;
				this.log.warn("Video stopped with an error", { live: s.live });
				return this.publish();
		}
		this.publish();
		if (
			s.desired === "playing" &&
			this.clock.now() - this.lastProgressAt >= PROGRESS_EVERY_MS
		)
			this.progress("playing");
	}

	/** `media.progress` to the item's provider, when it asked for it (ADR-030). */
	private progress(state: "playing" | "paused" | "stopped" | "ended"): void {
		const s = this.s;
		const parts = s ? splitId(s.id) : null;
		if (!s || !parts || s.photo) return;
		if (!this.plugins.status(parts.instanceId)?.progress) return;
		this.lastProgressAt = this.clock.now();
		this.plugins.notify(parts.instanceId, "media.progress", {
			id: parts.id,
			state,
			positionSec: s.positionSec,
			...(s.durationSec ? { durationSec: s.durationSec } : {}),
		});
	}

	private publish(): void {
		this.state.set("media.video", this.s ? structuredClone(this.s) : null);
	}
}
