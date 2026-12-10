/**
 * The cast session (design 4.6, DLNA plugin document): what a `cast-target` plugin sends becomes
 * the hub's media session at `media.cast`.
 *
 * - Media arrives as refs the plugin serves through the media path (ADR-019); the renderer gets
 *   only media URLs.
 * - On play, a video or picture opens the Media widget (`cast`) by the D2 rule: the adult zone
 *   (never replacing a widget that holds the view), else the shared zone, and wakes the display.
 *   Audio plays in the renderer's background player and shows in Now playing.
 * - The renderer reports progress with the UI-only `cast.report`; the core sends `cast.status` to
 *   the plugin, which turns it into its protocol's state.
 * - `media.play`, `media.pause`, `media.stop` and `media.seek` without a player act on the cast
 *   (from the UI and MQTT, as for the hub's own session).
 * - The cast has no volume of its own (ADR-036): the sender's volume control reads and sets the
 *   hub's Media volume, which a sender may set no higher than the cast cap. Mute stays the
 *   cast's own.
 * - An interrupt (the doorbell) pauses the cast; when the last interrupt ends, it resumes.
 * - Closing the Media widget stops the cast.
 *
 * - Questions for the person at the panel are at `media.castPrompt`, one at a time, answered with
 *   the UI-only `cast.answer`: whether a new sender may play (D1), where a video goes when the
 *   plugin's setting says to ask, and whether it may take over when both zones are busy. Only a
 *   person's answer ever replaces a widget that is in use.
 */
import { onMediaInterrupts } from "./media-interrupts";
import {
	parseCastAuthorise,
	parseCastLoad,
	parseCastTransport,
	parseCastVolume,
	type CastAuthoriseAnswer,
	type CastLoad,
	type CastMediaClass,
	type CastStatus,
} from "@skyhold/sdk";
import type { Clock } from "../clock";
import {
	CommandError,
	type CallContext,
	type CommandRegistry,
} from "../commands/registry";
import type { EventBus } from "../events";
import type { Logger } from "../log";
import type { MediaService } from "../plugins/media";
import type { StateTree } from "../state";
import type { OpenableZone } from "../layout/types";
import type { WidgetService } from "../widgets/service";

export interface CastSession {
	instanceId: string;
	/** Changes with each new item; reports for an older item are ignored. */
	generation: number;
	mediaClass: CastMediaClass;
	url: string;
	artworkUrl?: string;
	title?: string;
	artists?: string[];
	album?: string;
	durationSec?: number;
	sender: string;
	/** What the renderer should do. */
	desired: "playing" | "paused" | "stopped";
	/** A seek request: the renderer seeks when `seq` changes. */
	seek?: { seconds: number; seq: number };
	/** The sender's mute; the level is the hub's Media volume (ADR-036). */
	muted: boolean;
	pauseReason?: CastStatus["pauseReason"];
	/** As the renderer last reported it. */
	reported: {
		state: CastStatus["state"];
		positionSec: number;
		durationSec?: number;
	};
	error?: string;
	hasNext: boolean;
	/** The most a sender may set the Media volume to (D3, ADR-036). */
	maxVolume: number;
	/** A video playing as sound only, in the background player. */
	soundOnly?: boolean;
	/** The Media widget showing it, for video and pictures. */
	widgetId?: string;
}

/** A question for the person at the panel (`media.castPrompt`). */
export interface CastPrompt {
	id: string;
	/** May this sender play; where should it play; may it take a place that is in use. */
	kind: "authorise" | "where" | "busy";
	sender: string;
	/** `authorise`: shown beside the name, which the sender chooses itself. */
	address?: string;
	mediaClass?: CastMediaClass;
	/** `busy`: the zones whose places may be chosen. */
	zones?: OpenableZone[];
	until: number;
}

export type CastAnswer =
	| { answer: "once" | "always" | "block" }
	| { answer: "full" | "adult" | "shared" | "sound" | "refuse" }
	| { answer: "target"; targetId: string };

export const CAST_ASK_MS = 30_000;
/** As for placement targets: then the default rule applies. */
export const CAST_WHERE_MS = 10_000;
const BOTH_ZONES: OpenableZone[] = ["adult", "shared"];

export const CAST_WIDGET_TYPE = "cast";
const MEDIA_COMMANDS = new Set([
	"media.play",
	"media.pause",
	"media.stop",
	"media.seek",
	"media.next",
]);

export class CastService {
	private session: CastSession | null = null;
	private next: CastLoad["next"] | null = null;
	private load: CastLoad | null = null;
	private generation = 0;
	private seekSeq = 0;
	private lastStatusAt = 0;
	private lastStatusState: string | null = null;
	private prompt: CastPrompt | null = null;
	private promptTimer: unknown = null;
	private promptSeq = 0;
	/** What an answer, or none, does. */
	private onAnswer: ((answer: CastAnswer | null) => void) | null = null;
	private instanceOfPrompt = "";
	/** Sends `cast.status` to a cast target instance; set by the plugin host. */
	sendStatus: (instanceId: string, status: CastStatus) => void = () => {};
	/** The cast target instances that are running; set by the core. */
	castTargets: () => string[] = () => [];
	/** Wakes the display (video and pictures). */
	wake: () => void = () => {};
	/** Called when the cast starts playing, so other hub sources pause (ADR-022). */
	onPlaying: () => void = () => {};
	/** The hub's cast volume cap (`audioProcessing.castMaxVolume`); set by the core. */
	castCap: () => number = () => 100;
	/** The hub's Media volume and setting it (ADR-036); set by the core. */
	mediaVolume: () => number = () => 100;
	setMediaVolume: (level: number) => void = () => {};

	/** A cast that is loaded and not stopped: the hub's session. */
	active(): boolean {
		return !!this.session && this.session.desired !== "stopped";
	}

	/** A cast playing or meant to: not paused or stopped. */
	playing(): boolean {
		return this.session?.desired === "playing";
	}

	/** The hub's cap, or a target's own lower one. */
	private capFor(load: CastLoad): number {
		return Math.min(load.maxVolume ?? 100, this.castCap());
	}

	/** The admin changed the cap: what a sender may set from now on (ADR-036). */
	capChanged(): void {
		const s = this.session;
		if (!s || !this.load) return;
		const cap = this.capFor(this.load);
		if (cap === s.maxVolume) return;
		s.maxVolume = cap;
		this.changed(true);
	}

	/** The Media volume changed: the sender hears of it, and so do idle cast targets. */
	mediaVolumeChanged(): void {
		if (this.session) this.changed(true);
		for (const id of this.castTargets()) this.greet(id);
	}

	/**
	 * Tells a cast target with no session of its own that nothing plays, at the hub's Media
	 * volume, so a sender that connects sees the real level: when the target starts and when the
	 * volume changes. The session's own target hears through its status instead.
	 */
	greet(instanceId: string): void {
		if (this.session?.instanceId === instanceId) return;
		this.sendStatus(instanceId, {
			state: "stopped",
			positionSec: 0,
			volume: this.mediaVolume(),
			muted: false,
			hasNext: false,
		});
	}

	/** Pause for another hub source that started (ADR-022). */
	pauseFor(reason: CastStatus["pauseReason"]): void {
		const s = this.session;
		if (!s || s.desired !== "playing") return;
		s.desired = "paused";
		s.pauseReason = reason;
		this.changed(true);
	}

	constructor(
		private readonly state: StateTree,
		private readonly events: EventBus,
		private readonly clock: Clock,
		private readonly media: MediaService,
		private readonly widgets: WidgetService,
		private readonly log: Logger,
	) {
		this.publish();
		onMediaInterrupts(this.events, {
			pause: () => {
				const s = this.session;
				if (s?.desired !== "playing") return;
				s.desired = "paused";
				s.pauseReason = "doorbell";
				this.changed(true);
			},
			resume: () => {
				const s = this.session;
				if (s?.pauseReason !== "doorbell") return;
				s.desired = "playing";
				delete s.pauseReason;
				this.changed(true);
			},
		});
		for (const type of ["widget.closed", "widget.minimised"])
			this.events.on(type, (e) => {
				const d = e.data as { widgetId: string };
				const s = this.session;
				if (s && s.widgetId === d.widgetId) {
					delete s.widgetId;
					this.stop(false);
				}
			});
	}

	current(): CastSession | null {
		return this.session;
	}

	/** A notification from a cast target instance (the host checks the kind). */
	receive(instanceId: string, method: string, params: unknown): void {
		if (method === "cast.load") {
			const load = parseCastLoad(params);
			if (!load) {
				this.log.warn("Ignored an invalid cast", { instanceId });
				return;
			}
			this.start(instanceId, load);
			return;
		}
		const s = this.session;
		if (!s || s.instanceId !== instanceId) return;
		if (method === "cast.transport") {
			const t = parseCastTransport(params);
			if (!t) return;
			this.transport(
				t.action,
				t.action === "seek" ? t.seconds : undefined,
				"sender",
			);
		} else if (method === "cast.volume") {
			const v = parseCastVolume(params);
			if (!v) return;
			if (v.muted !== undefined) s.muted = v.muted;
			// The Media volume tells the sender through `mediaVolumeChanged`, unless unchanged.
			if (v.level !== undefined)
				this.setMediaVolume(Math.min(v.level, s.maxVolume));
			this.changed(true);
		}
	}

	private start(instanceId: string, load: CastLoad): void {
		const previous = this.session;
		const url = this.media.url(instanceId, load.ref);
		if (!url) return;
		this.cancelPlacement();
		this.load = load;
		const maxVolume = this.capFor(load);
		this.next = load.next ?? null;
		const session: CastSession = {
			instanceId,
			generation: ++this.generation,
			mediaClass: load.mediaClass,
			url,
			sender: load.sender,
			desired: "stopped",
			maxVolume,
			muted: previous?.instanceId === instanceId ? previous.muted : false,
			reported: { state: "stopped", positionSec: 0 },
			hasNext: !!load.next,
		};
		if (load.artworkRef) {
			const art = this.media.url(instanceId, load.artworkRef);
			if (art) session.artworkUrl = art;
		}
		for (const k of ["title", "album", "durationSec", "artists"] as const)
			if (load[k] !== undefined)
				(session as unknown as Record<string, unknown>)[k] = load[k];
		// A person's "sound only" lasts for what the same sender plays next, until it is stopped.
		if (
			load.mediaClass === "video" &&
			(load.videoCasts === "sound" ||
				(previous?.soundOnly &&
					previous.instanceId === instanceId &&
					previous.sender === load.sender))
		)
			session.soundOnly = true;
		// A widget already showing a cast shows the new item.
		if (previous?.widgetId && load.mediaClass !== "audio" && !session.soundOnly)
			session.widgetId = previous.widgetId;
		else if (previous?.widgetId) this.closeWidget(previous.widgetId);
		this.session = session;
		this.log.info("Cast loaded", {
			instanceId,
			mediaClass: load.mediaClass,
			sender: load.sender,
		});
		this.changed(true);
	}

	/** Play, pause, stop, seek or next, from the sender or from the hub. */
	transport(
		action: "play" | "pause" | "stop" | "seek" | "next",
		seconds: number | undefined,
		from: "sender" | "hub",
	): void {
		const s = this.session;
		if (!s)
			throw new CommandError(
				"nothing-playing",
				"Nothing is playing on the hub",
			);
		switch (action) {
			case "play":
				if (
					s.mediaClass !== "audio" &&
					!s.soundOnly &&
					!s.widgetId &&
					!this.place(s)
				)
					return;
				s.desired = "playing";
				delete s.pauseReason;
				delete s.error;
				this.onPlaying();
				break;
			case "pause":
				if (this.cancelPlacement()) return this.refuse(s);
				s.desired = "paused";
				// The sender's own pause wins over a doorbell's, so the doorbell does not resume it.
				if (from === "hub") s.pauseReason = "hub";
				else delete s.pauseReason;
				break;
			case "stop":
				return this.stop(true);
			case "seek":
				s.seek = { seconds: seconds ?? 0, seq: ++this.seekSeq };
				break;
			case "next": {
				const n = this.next;
				if (!n) throw new CommandError("no-next", "Nothing is queued next");
				const wasPlaying = s.desired === "playing";
				this.start(s.instanceId, {
					ref: n.ref,
					mediaClass: n.mediaClass,
					...(n.title ? { title: n.title } : {}),
					sender: s.sender,
					...(this.load?.maxVolume !== undefined
						? { maxVolume: this.load.maxVolume }
						: {}),
					...(this.load?.videoCasts
						? { videoCasts: this.load.videoCasts }
						: {}),
				});
				if (wasPlaying) this.transport("play", undefined, from);
				return;
			}
		}
		this.changed(true);
	}

	private stop(closeWidget: boolean): void {
		const s = this.session;
		if (!s) return;
		this.cancelPlacement();
		delete s.soundOnly;
		s.desired = "stopped";
		s.reported = { state: "stopped", positionSec: 0 };
		if (closeWidget && s.widgetId) this.closeWidget(s.widgetId);
		delete s.widgetId;
		this.changed(true);
	}

	private closeWidget(widgetId: string): void {
		try {
			this.widgets.close(widgetId, { channel: "ui", source: "core:cast" });
		} catch {
			// Already gone.
		}
	}

	/**
	 * D2: the adult zone, else the shared zone, never replacing a widget that holds the view; when
	 * both are busy, or the setting says so, someone at the panel is asked. True when it has a place.
	 */
	private place(s: CastSession): boolean {
		// Asked already: another Play changes nothing.
		if (this.prompt && this.prompt.kind !== "authorise") return false;
		delete s.error;
		if (this.load?.videoCasts === "ask") {
			this.ask(s, "where");
			return false;
		}
		if (this.openIn(s, BOTH_ZONES)) return true;
		this.ask(s, "busy", BOTH_ZONES);
		return false;
	}

	private openIn(s: CastSession, zones: OpenableZone[]): boolean {
		for (const zone of zones) {
			try {
				const r = this.widgets.open(
					{ type: CAST_WIDGET_TYPE, target: { zone }, fresh: true },
					{ channel: "mqtt", source: `cast:${s.instanceId}` },
					{ internal: true },
				);
				s.widgetId = r.widgetId;
				this.wake();
				return true;
			} catch {
				// Busy: try the next zone.
			}
		}
		return false;
	}

	/** Ask where this cast plays; it stays unplayed, "in transition" for its sender, until then. */
	private ask(
		s: CastSession,
		kind: "where" | "busy",
		zones?: OpenableZone[],
		full = false,
	): void {
		const asked = this.showPrompt(
			s.instanceId,
			{
				kind,
				sender: s.sender,
				mediaClass: s.mediaClass,
				...(zones ? { zones } : {}),
			},
			kind === "where" ? CAST_WHERE_MS : CAST_ASK_MS,
			(answer) => {
				// Replaced by another item meanwhile.
				if (this.session !== s) return;
				this.placed(s, kind, answer, full);
			},
		);
		if (!asked) return this.refuse(s);
		this.wake();
		this.changed(true);
	}

	private placed(
		s: CastSession,
		kind: "where" | "busy",
		answer: CastAnswer | null,
		full: boolean,
	): void {
		// No answer: the default rule when asked where, a refusal when asked to take over.
		const choice: CastAnswer | { answer: "default" } = answer ?? {
			answer: kind === "where" ? "default" : "refuse",
		};
		switch (choice.answer) {
			case "sound":
				s.soundOnly = true;
				break;
			case "target":
				try {
					const r = this.widgets.open(
						{
							type: CAST_WIDGET_TYPE,
							target: { targetId: choice.targetId },
							fresh: true,
						},
						// The person at the panel chose it, so it may replace a widget in use.
						{ channel: "ui", source: "core:cast" },
						{ internal: true },
					);
					s.widgetId = r.widgetId;
					this.wake();
				} catch {
					return this.refuse(s);
				}
				break;
			case "adult":
			case "shared":
			case "full":
			case "default": {
				const zones: OpenableZone[] =
					choice.answer === "adult" || choice.answer === "shared"
						? [choice.answer]
						: BOTH_ZONES;
				full = choice.answer === "full";
				if (!this.openIn(s, zones)) return this.ask(s, "busy", zones, full);
				break;
			}
			default:
				return this.refuse(s);
		}
		if (full && s.widgetId) {
			try {
				this.widgets.expand(s.widgetId, true);
			} catch {
				// It plays in its place instead.
			}
		}
		this.transport("play", undefined, "sender");
	}

	private refuse(s: CastSession): void {
		s.error = "The screen is busy: there was nowhere for this to play";
		s.desired = "stopped";
		this.log.warn("A cast was not given a place", { instanceId: s.instanceId });
		this.changed(true);
	}

	// ---- Questions for the person at the panel ------------------------------------------------

	/** Whether a new sender may play (D1). `none` when nobody answers, or another question shows. */
	authorise(instanceId: string, params: unknown): Promise<CastAuthoriseAnswer> {
		const request = parseCastAuthorise(params);
		if (!request) return Promise.resolve("none");
		return new Promise((resolve) => {
			const asked = this.showPrompt(
				instanceId,
				{ kind: "authorise", ...request },
				CAST_ASK_MS,
				(a) =>
					resolve(
						a?.answer === "once" ||
							a?.answer === "always" ||
							a?.answer === "block"
							? a.answer
							: "none",
					),
			);
			if (!asked) resolve("none");
		});
	}

	private showPrompt(
		instanceId: string,
		prompt: Omit<CastPrompt, "id" | "until">,
		ms: number,
		onAnswer: (answer: CastAnswer | null) => void,
	): boolean {
		if (this.prompt) return false;
		this.prompt = {
			...prompt,
			id: `cast-${++this.promptSeq}`,
			until: this.clock.now() + ms,
		};
		this.instanceOfPrompt = instanceId;
		this.onAnswer = onAnswer;
		this.promptTimer = this.clock.setTimeout(() => this.endPrompt(null), ms);
		this.publish();
		return true;
	}

	private endPrompt(answer: CastAnswer | null, call = true): void {
		this.clock.clearTimeout(this.promptTimer);
		const done = this.onAnswer;
		this.prompt = null;
		this.onAnswer = null;
		this.publish();
		if (call) done?.(answer);
	}

	/** A question about where a cast goes no longer applies. True when there was one. */
	private cancelPlacement(): boolean {
		if (!this.prompt || this.prompt.kind === "authorise") return false;
		this.endPrompt(null, false);
		return true;
	}

	/** Only the answers this question offers count. */
	private answer(id: string, a: CastAnswer): void {
		const p = this.prompt;
		if (!p || p.id !== id)
			throw new CommandError("not-asked", "That question is no longer open");
		const video = p.mediaClass === "video";
		const offered: string[] =
			p.kind === "authorise"
				? ["once", "always", "block", "refuse"]
				: p.kind === "where"
					? ["full", "adult", "shared", "refuse", ...(video ? ["sound"] : [])]
					: ["target", "refuse", ...(video ? ["sound"] : [])];
		if (!offered.includes(a.answer))
			throw new CommandError("invalid-args", "That is not one of the answers");
		this.endPrompt(a);
	}

	/** The renderer's report of what it is doing (UI-only `cast.report`). */
	report(r: {
		generation: number;
		state: CastStatus["state"];
		positionSec: number;
		durationSec?: number;
		error?: string;
	}): void {
		const s = this.session;
		if (!s || r.generation !== s.generation) return;
		s.reported = {
			state: r.state,
			positionSec: Math.max(0, r.positionSec),
			...(r.durationSec !== undefined ? { durationSec: r.durationSec } : {}),
		};
		if (r.error) {
			s.error = r.error.slice(0, 200);
			s.desired = "stopped";
			this.log.warn("A cast could not be played", {
				instanceId: s.instanceId,
				sender: s.sender,
				reason: s.error,
				format: formatOf(s.url),
			});
		}
		// Ended by itself: play the queued next item, if any.
		if (r.state === "stopped" && s.desired === "playing" && !r.error) {
			if (this.next) return this.transport("next", undefined, "sender");
			s.desired = "stopped";
		}
		this.changed(false);
	}

	/** Route a media command without a player to the cast. False when there is no cast. */
	handleMediaCommand(
		commandId: string,
		args: Record<string, unknown>,
	): boolean {
		if (!MEDIA_COMMANDS.has(commandId) || !this.session) return false;
		switch (commandId) {
			case "media.play":
				this.transport("play", undefined, "hub");
				break;
			case "media.pause":
				this.transport("pause", undefined, "hub");
				break;
			case "media.stop":
				this.transport("stop", undefined, "hub");
				break;
			case "media.seek":
				this.transport("seek", Number(args.seconds), "hub");
				break;
			case "media.next":
				this.transport("next", undefined, "hub");
				break;
		}
		return true;
	}

	registerCommands(registry: CommandRegistry): void {
		registry.register<{ id: string; answer: string; targetId?: string }, void>({
			commandId: "cast.answer",
			// Only the person at the panel answers; UI-only.
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["id", "answer"],
				properties: {
					id: { type: "string", minLength: 1, maxLength: 64 },
					answer: {
						type: "string",
						enum: [
							"once",
							"always",
							"block",
							"full",
							"adult",
							"shared",
							"sound",
							"target",
							"refuse",
						],
					},
					targetId: { type: "string", minLength: 1, maxLength: 100 },
				},
			},
			handler: ({ id, answer, targetId }) => {
				if ((answer === "target") !== (targetId !== undefined))
					throw new CommandError("invalid-args", "A place needs a target");
				this.answer(id, {
					answer,
					...(targetId ? { targetId } : {}),
				} as CastAnswer);
			},
		});
		registry.register<
			{
				generation: number;
				state: CastStatus["state"];
				positionSec: number;
				durationSec?: number;
				error?: string;
			},
			void
		>({
			commandId: "cast.report",
			// The renderer's player reports progress; UI-only.
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["generation", "state", "positionSec"],
				properties: {
					generation: { type: "integer", minimum: 0 },
					state: {
						type: "string",
						enum: ["playing", "paused", "stopped", "transitioning"],
					},
					positionSec: { type: "number", minimum: 0, maximum: 7 * 86_400 },
					durationSec: { type: "number", minimum: 0, maximum: 7 * 86_400 },
					error: { type: "string", maxLength: 200 },
				},
			},
			handler: (args, _ctx: CallContext) => this.report(args),
		});
	}

	status(): CastStatus | null {
		const s = this.session;
		if (!s) return null;
		const state: CastStatus["state"] =
			this.prompt && this.prompt.kind !== "authorise"
				? "transitioning"
				: s.desired === "stopped"
					? "stopped"
					: s.desired === "paused"
						? "paused"
						: s.reported.state === "playing"
							? "playing"
							: "transitioning";
		return {
			state,
			positionSec: s.reported.positionSec,
			...((s.reported.durationSec ?? s.durationSec) !== undefined
				? { durationSec: s.reported.durationSec ?? s.durationSec }
				: {}),
			volume: this.mediaVolume(),
			muted: s.muted,
			...(s.pauseReason ? { pauseReason: s.pauseReason } : {}),
			...(s.error ? { error: s.error } : {}),
			hasNext: s.hasNext,
		};
	}

	private changed(important: boolean): void {
		this.publish();
		const s = this.session;
		const status = this.status();
		if (!s || !status) return;
		// Progress goes to the plugin at most once a second; state changes at once.
		const at = this.clock.now();
		if (
			!important &&
			status.state === this.lastStatusState &&
			at - this.lastStatusAt < 1000
		)
			return;
		this.lastStatusAt = at;
		this.lastStatusState = status.state;
		this.sendStatus(s.instanceId, status);
	}

	private publish(): void {
		const s = this.session;
		this.state.batch(() => {
			this.state.set("media.cast", s ? structuredClone(s) : null);
			this.state.set(
				"media.castPrompt",
				this.prompt ? structuredClone(this.prompt) : null,
			);
		});
	}

	/** The instance went away: its cast ends. */
	forget(instanceId: string): void {
		if (this.prompt && this.instanceOfPrompt === instanceId)
			this.endPrompt(null, this.prompt.kind === "authorise");
		if (this.session?.instanceId !== instanceId) return;
		if (this.session.widgetId) this.closeWidget(this.session.widgetId);
		this.session = null;
		this.load = null;
		this.next = null;
		this.publish();
	}
}

/** A stream's file extension, for the log: never its host, path or query, which may hold tokens. */
export function formatOf(url: string): string {
	try {
		const last = new URL(url).pathname.split("/").pop() ?? "";
		const ext = /\.([a-z0-9]{1,5})$/i.exec(last)?.[1];
		return ext ? ext.toLowerCase() : "none";
	} catch {
		return "unknown";
	}
}
