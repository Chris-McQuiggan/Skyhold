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
 * - Closing or minimising its widget stops it; the widget's snapshot keeps the item and position
 *   for resuming, never a stream URL.
 * - The item's provider receives `media.progress` (ADR-030) on start, every 10 s while playing,
 *   on pause and on stop, so its resume points and watched state follow (Jellyfin D10).
 */
import { onMediaInterrupts } from "./media-interrupts";
import type {
	PhotoDetail,
	VideoAudioTrack,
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
import type { PluginHost } from "../plugins/host";
import { splitId, type QueryService } from "../plugins/queries";
import type { StateTree } from "../state";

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
}

interface PlayArgs {
	widgetId: string;
	id: string;
	live?: boolean;
	photo?: boolean;
	startSec?: number;
	audioTrack?: number;
	subtitle?: number;
	title: string;
	detail?: string;
	artworkUrl?: string;
}

const MEDIA_COMMANDS = new Set([
	"media.play",
	"media.pause",
	"media.stop",
	"media.seek",
]);

export class VideoService {
	private s: VideoSession | null = null;
	private generation = 0;
	private seekSeq = 0;
	private lastProgressAt = 0;
	/** Called when video starts playing, so other hub sources pause (ADR-022). */
	onPlaying: () => void = () => {};

	constructor(
		private readonly state: StateTree,
		private readonly events: EventBus,
		private readonly clock: Clock,
		private readonly queries: QueryService,
		private readonly plugins: PluginHost,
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
		if (!MEDIA_COMMANDS.has(commandId) || !this.s) return false;
		switch (commandId) {
			case "media.play":
				await this.resume();
				break;
			case "media.pause":
				this.pause("hub");
				break;
			case "media.stop":
				this.stop();
				break;
			case "media.seek":
				await this.seekTo(Number(args.seconds));
				break;
		}
		return true;
	}

	// ---- Playback -------------------------------------------------------------------------

	private async play(a: PlayArgs): Promise<void> {
		if (!splitId(a.id))
			throw new CommandError("unknown-item", "That item is not from this hub");
		const previous = this.s;
		if (previous && previous.desired !== "stopped") this.progress("stopped");
		this.s = {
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
		};
		this.onPlaying();
		await this.load(a.startSec ?? 0, a.audioTrack, a.subtitle);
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
		if (!s || s.desired === "stopped") return;
		this.progress("stopped");
		s.desired = "stopped";
		s.state = "stopped";
		s.src = null;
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
