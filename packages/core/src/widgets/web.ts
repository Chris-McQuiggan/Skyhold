/**
 * T3 web widgets in the core (design 4.2, ADR-010, ADR-022, ADR-033). The core decides what web
 * views should exist and where; the shell makes them and reports back. Nothing here knows about
 * Electron.
 *
 * - Plugin instances declare web widgets in `hello` (`webWidgets`); each becomes a launchable
 *   widget type `web-<instanceId>-<key>` that opens like any app. A declarative plugin's instance
 *   (ADR-033) declares them the same way, with no process behind it.
 * - `widgets.web` holds one entry per live web view: every open web widget, and a kept (minimised
 *   or replaced) one while its media plays in the background (ADR-033). Each has its
 *   partition (`persist:<instanceId>`), the URL to load (the resume snapshot's page, else the
 *   start URL), its scope, and the frame the renderer reports with the UI-only `web.frame` (null
 *   while covered, off screen or in the background). A background view stays while it is
 *   audible (or was within the last 30 s, between videos), and for 10 minutes after the core or
 *   the glance paused it; Close, Stop, or the time running out ends it, keeping the page.
 * - The shell reports each view's page, title, audibility and problems (`report`), published at
 *   `widgets.webStatus`. The page becomes the resume snapshot, with the playback position when
 *   the declaration names a `position` parameter; a view holds while its media plays (with sound
 *   or muted), or while open when its declaration says so.
 * - One audible source (ADR-022): a web widget that becomes audible pauses the hub's other
 *   sources and other web widgets; they pause it with `pauseFor`; the doorbell pauses and resumes
 *   it. Pausing is a `control` action the shell runs through its media bridge, or mutes the view.
 *   `media.*` commands without a player reach an audible web widget, else one whose media
 *   plays as the media bridge sees it (quiet for a moment, or muted after it was heard; never a muted autoplay preview) while nothing else on the
 *   hub plays, else a paused one. `media.seek` moves a page's media through the media bridge.
 *   The Now playing element controls one by id with the UI-only `web.media`, and reads
 *   `media.web`.
 * - Going on to the next item (`skip`) presses the page's own key for it, where its declaration
 *   names one; the previous one is the item the page has just come from (ADR-050). A mute is the
 *   hub's own, whatever the page does, until something else starts or this one stops.
 * - A page whose site can be searched lists what is found, for someone to choose from by voice
 *   (`web-search.ts`, ADR-050). What they choose plays once the page shows it (`start`): their asking
 *   counts as pressing play, for that item only. Until it plays it already counts as what plays, so
 *   that "stop" is about it.
 * - The frame's on-screen keyboard types into a page with the UI-only `web.type` (design 4.2). What
 *   is typed may be a password: it goes straight to the shell and is never kept in state, events
 *   or logs. The shell reports only that a field wants text (`typing`).
 */
import { onMediaInterrupts } from "../services/media-interrupts";
import type { WebWidgetDecl } from "@skyhold/sdk";
import type { Clock } from "../clock";
import { message, type HealthMessage } from "../services/health-text";
import type { CommandRegistry } from "../commands/registry";
import { CommandError } from "../commands/registry";
import type { EventBus } from "../events";
import type { Logger } from "../log";
import type { StateTree } from "../state";
import { webTypeId, webWidgetType, type WidgetType } from "./catalog";
import type { ConfiguredWidgets } from "./configured";
import type { WidgetInstance } from "./model";
import type { WidgetService } from "./service";
import {
	itemAt,
	listsAt,
	WebSearch,
	type WebItem,
	type WebItemPages,
	type WebLink,
} from "./web-search";

/** Where a web view goes, in window content pixels (CSS px of the UI view). */
export interface WebFrame {
	x: number;
	y: number;
	width: number;
	height: number;
	/** The canvas scale, applied to the page as its zoom factor. */
	zoom: number;
}

export interface WebView {
	widgetId: string;
	type: string;
	instanceId: string;
	partition: string;
	/** The page to load when the view is made or reloaded. */
	url: string;
	/** Changes when the view must load `url` again (Start over, Try again). */
	generation: number;
	scope: WebWidgetDecl["scope"];
	media: boolean;
	/** The declaration's zoom, applied on top of the frame's canvas scale. */
	zoom: number;
	/** The highest video resolution offered to the page, when the declaration caps it. */
	maxVideoHeight?: number;
	/** The narrowest the page's layout goes (CSS px): the shell zooms out to fit it. */
	minWidth?: number;
	/** Tell the page it is on a phone, for its mobile site (ADR-033). */
	mobile?: boolean;
	frame: WebFrame | null;
	/** Its sound is turned off (`media.mute`), whatever it plays. */
	muted?: boolean;
	/** A media action for the shell to run in the page; it runs each `seq` once. */
	control?: WebControl;
	/** Back or forward in the page's own history; it runs each `seq` once. */
	nav?: { seq: number; action: "back" | "forward" | "reload" };
	/** The page lists links to such items: read them (`read`) for as long as this is here. */
	list?: WebItemPages;
	/** Play what the page shows, for as long as this is here. Another number is another item. */
	start?: number;
}

/**
 * A media action for the shell to run in a page. A seek goes to `seconds`, or moves by
 * `relative` seconds from where it is. `next` presses `key`, the page's own for it; `previous`
 * goes back to the item the page has just come from.
 */
export type WebControl =
	| { seq: number; action: "pause" | "play" | "previous" }
	| { seq: number; action: "next"; key: string }
	| { seq: number; action: "seek"; seconds?: number; relative?: number };

/** One press of the on-screen keyboard, for the page's focused field. */
export type WebTyping = { text: string } | { key: "Backspace" | "Enter" };

export interface WebStatus {
	/** The page shown, always inside the scope. */
	url?: string;
	title?: string;
	/** Playing with sound (Electron's `audio-state-changed`). */
	audible: boolean;
	/** The media bridge's view of the page's media: playing, paused, or none found. */
	media?: "playing" | "paused" | "none";
	/** Seconds played of the page's current media, from the media bridge. */
	position?: number;
	/** The page's current media is a video with a picture (not audio only). */
	video?: boolean;
	loading?: boolean;
	/** The last navigation outside the scope, with when. */
	blocked?: { host: string; at: number };
	crashed?: boolean;
	/** Its page could not be loaded, for example without a network; it is tried again by itself. */
	failed?: boolean;
	/**
	 * A text field in the page has focus, so the frame opens its keyboard; changes each time a
	 * person asks for it again. Null when none has. Never what is typed.
	 */
	typing?: number | null;
	/** Why the core paused it, so the doorbell can resume it. */
	pausedBy?: "doorbell" | "other-source" | "hub";
	/** When the core paused it; a background view stays 10 minutes after. */
	pausedAt?: number;
	/** When it was last audible; a background view stays 30 s after, between videos. */
	audibleAt?: number;
	/** The page's Media Session artist (for YouTube, the channel). */
	artist?: string;
	/** Whether the page's own history has somewhere to go, for the frame's Back and Forward. */
	canGoBack?: boolean;
	canGoForward?: boolean;
	/** It shows an item, and has just come from another one, to which it can go back. */
	previousItem?: boolean;
	/** Kept (minimised or replaced) and still playing, or paused, in a hidden view. */
	background?: boolean;
	/**
	 * How the volume bridge holds its sound to the Media volume (ADR-036): `level` through its own
	 * gain, with the level adjustment; `element` by the media element's volume, so the page's own
	 * slider is overridden and a level above 100 is not applied; `muted` when no media element
	 * could be reached.
	 */
	soundControl?: "level" | "element" | "muted";
}

/** What the shell reports about a web view. */
export type WebReport = Partial<Omit<WebStatus, "previousItem">> & {
	/** The address the page came from, in its own history; null when there is none in its scope. */
	cameFrom?: string | null;
};

/** Per instance, how the volume bridge last held a page's sound, when not fully (ADR-036). */
export type WebSoundControl = Record<string, "element" | "muted">;

/** What the Now playing element shows for a web widget (`media.web`). */
export interface WebNowPlaying {
	widgetId: string;
	/** Its configured widget, to open it again from Now playing (ADR-029). */
	configured: string;
	/** The app's name and icon. */
	name: string;
	icon: string;
	title: string;
	artist?: string;
	state: "playing" | "paused";
	pausedBy?: WebStatus["pausedBy"];
	background: boolean;
	/** Its sound is turned off on the hub. */
	muted?: boolean;
	/** It can go on to what the page plays next, and back to the item it has just come from. */
	next?: boolean;
	previous?: boolean;
}

/** How long a background view stays after it was last audible: the gap between two videos. */
export const BACKGROUND_SILENCE_MS = 30_000;
/** How long a background view paused by the core or Now playing stays, so it can play again. */
export const BACKGROUND_PAUSED_MS = 10 * 60_000;

/** A page that could not be loaded is tried again this often. */
export const RETRY_MS = 30_000;

/** An item that someone chose has this long to begin to play. */
export const START_MS = 20_000;

/** Live web views at once (design 4.2, 10), unless the host sets another number. */
export const DEFAULT_WEB_VIEW_CAP = 3;

type Reason = NonNullable<WebStatus["pausedBy"]>;

const MEDIA_ACTIONS = ["play", "pause", "stop", "next", "previous"] as const;
type WebMediaAction = (typeof MEDIA_ACTIONS)[number];
/** Each of a union's members without its `seq`. */
type Unnumbered<T> = T extends unknown ? Omit<T, "seq"> : never;

const FRAME_MAX = 100_000;
const num = {
	type: "number",
	minimum: -FRAME_MAX,
	maximum: FRAME_MAX,
} as const;

export class WebWidgetService {
	private frames = new Map<string, WebFrame | null>();
	private status = new Map<string, WebStatus>();
	/** Per instance, the last fallback the volume bridge reported (ADR-036). */
	private soundControl = new Map<string, "element" | "muted">();
	private retries = new Map<string, number>();
	private controls = new Map<string, WebControl>();
	private navs = new Map<
		string,
		{ seq: number; action: "back" | "forward" | "reload" }
	>();
	private seq = 0;
	/** Stopped from Now playing: its background view ends. */
	private stopped = new Set<string>();
	/** Those whose sound is off, until something else starts or they stop. */
	private readonly silenced = new Set<string>();
	/** What someone chose, until it plays. */
	private readonly starts = new Map<
		string,
		{ seq: number; item: WebItem; timer: unknown }
	>();
	/** Searching an app's site, and what its page then lists. */
	readonly search: WebSearch;
	/** Whether anyone can use what a page lists, such as a voice assistant; set by the core. */
	listsAreUsed: () => boolean = () => false;
	private recheck: unknown = null;
	private retryTimer: unknown = null;
	/** Instances whose health was last reported as not well. */
	private unwell = new Set<string>();
	/** What is wrong with an instance's web app, or null when nothing is; set by the core. */
	onHealth: (instanceId: string, problem: HealthMessage | null) => void =
		() => {};
	/** Called when a web widget becomes audible, so other hub sources pause (ADR-022). */
	onPlaying: () => void = () => {};
	/** The shell's: put a press of the on-screen keyboard into a web view. */
	/** The page of an instance's web widget showing one of its items; set by the core. */
	pageOf: (
		instanceId: string,
		id: string,
	) => Promise<{ key: string; url: string } | null> = () =>
		Promise.resolve(null);
	onType: (widgetId: string, typed: WebTyping) => void = () => {};

	constructor(
		private readonly state: StateTree,
		private readonly events: EventBus,
		private readonly widgets: WidgetService,
		private readonly configured: ConfiguredWidgets,
		private readonly log: Logger,
		private readonly clock: Clock,
		private readonly cap: number = DEFAULT_WEB_VIEW_CAP,
	) {
		this.search = new WebSearch(this.clock, {
			declOf: (id) =>
				this.widgets.widgetType(this.configured.get(id)?.type ?? "")?.web?.decl,
			openOf: (id) =>
				this.widgets.openApps().find((w) => this.widgets.configuredOf(w) === id)
					?.id,
			play: (widgetId, item) => {
				this.state.batch(() => {
					this.widgets.reset(widgetId);
					this.widgets.setSnapshot(widgetId, { url: item.url });
				});
				this.start(widgetId, item);
			},
			start: (widgetId, item) => this.start(widgetId, item),
		});
		this.state.subscribe("plugins.instances", () => this.refreshTypes(), {
			immediate: false,
		});
		this.state.subscribe("widgets.instances", () => this.publish(), {
			immediate: false,
		});
		onMediaInterrupts(this.events, {
			pause: () => this.pauseAudible("doorbell"),
			resume: () => {
				for (const [id, s] of this.status)
					if (s.pausedBy === "doorbell") this.control(id, { action: "play" });
			},
		});
		this.refreshTypes();
		this.publish();
	}

	// ---- Types --------------------------------------------------------------------------------

	private refreshTypes(): void {
		const instances = this.state.get("plugins.instances") ?? {};
		const types: WidgetType[] = [];
		for (const [instanceId, info] of Object.entries(instances))
			for (const decl of info.webWidgets ?? []) {
				const t = webWidgetType(instanceId, decl);
				if (t) {
					types.push(t);
					this.widgets.setOpenResolver(
						t.type,
						decl.search ? this.search : undefined,
					);
				} else
					this.log.warn("Ignored a web widget with too long an id", {
						instanceId,
						key: decl.key,
					});
			}
		if (this.widgets.setPluginTypes(types)) this.configured.refresh();
		// Also for whether a page's list is used now.
		this.publish();
	}

	private webOf(w: WidgetInstance): WidgetType["web"] | undefined {
		return this.widgets.widgetType(w.type)?.web;
	}

	// ---- Commands -----------------------------------------------------------------------------

	registerCommands(registry: CommandRegistry): void {
		const widgetId = { type: "string", minLength: 1, maxLength: 100 } as const;
		registry.register<{ widgetId: string; frame: WebFrame | null }, void>({
			commandId: "web.frame",
			// The renderer reports where a web widget's frame is; not a user action.
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["widgetId", "frame"],
				properties: {
					widgetId,
					frame: {
						oneOf: [
							{ type: "null" },
							{
								type: "object",
								additionalProperties: false,
								required: ["x", "y", "width", "height", "zoom"],
								properties: {
									x: num,
									y: num,
									width: { type: "number", minimum: 0, maximum: FRAME_MAX },
									height: { type: "number", minimum: 0, maximum: FRAME_MAX },
									zoom: { type: "number", minimum: 0.1, maximum: 5 },
								},
							},
						],
					},
				},
			},
			handler: ({ widgetId: id, frame }) => this.setFrame(id, frame),
		});
		registry.register<{ widgetId: string }, void>({
			commandId: "web.reload",
			// Try again after a crash, or go back to the page it should show. UI-only.
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["widgetId"],
				properties: { widgetId },
			},
			handler: ({ widgetId: id }) => this.reload(id),
		});
		registry.register<
			{ widgetId: string; action: "back" | "forward" | "reload" },
			void
		>({
			commandId: "web.navigate",
			// The frame's Back and Forward, within the page's own history (never out of scope,
			// since a blocked navigation never enters it), and Reload page, which loads the page
			// again as it is, keeping its sign-in and history (unlike Start over). UI-only.
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["widgetId", "action"],
				properties: {
					widgetId,
					action: { type: "string", enum: ["back", "forward", "reload"] },
				},
			},
			handler: ({ widgetId: id, action }) => {
				const w = this.widgets.instance(id);
				if (!w || w.status !== "open" || !this.webOf(w))
					throw new CommandError("unknown-widget", "No such web widget");
				this.navs.set(id, { seq: ++this.seq, action });
				this.publish();
			},
		});
		registry.register<{ id: string; from: string }, { widgetId: string }>({
			commandId: "web.open-item",
			// Shows a native widget's item in its provider's own web app (Mealie "Open in Mealie").
			// The page goes from the plugin to the view; the widget never has it. UI-only.
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["id", "from"],
				properties: {
					id: { type: "string", minLength: 3, maxLength: 300 },
					from: widgetId,
				},
			},
			handler: ({ id, from }) => this.openItem(id, from),
		});
		registry.register<{ widgetId: string } & WebTyping, void>({
			commandId: "web.type",
			// The frame's keyboard, into the page's focused field. UI-only; never logged or kept.
			exposure: ["ui"],
			args: {
				oneOf: [
					{
						type: "object",
						additionalProperties: false,
						required: ["widgetId", "text"],
						properties: {
							widgetId,
							text: { type: "string", minLength: 1, maxLength: 32 },
						},
					},
					{
						type: "object",
						additionalProperties: false,
						required: ["widgetId", "key"],
						properties: {
							widgetId,
							key: { type: "string", enum: ["Backspace", "Enter"] },
						},
					},
				],
			},
			handler: ({ widgetId: id, ...typed }) => {
				const w = this.widgets.instance(id);
				// Only into a page that has been on screen. One its keyboard left no height reports
				// no frame and is hidden, but its field keeps focus and takes what is typed; the
				// keyboard sending this is in that frame.
				if (!w || w.status !== "open" || !this.webOf(w) || !this.frames.has(id))
					throw new CommandError("unknown-widget", "No such web widget");
				this.onType(id, typed);
			},
		});
		registry.register<{ widgetId: string; action: WebMediaAction }, void>({
			commandId: "web.media",
			// Now playing's controls for one web widget, open or in the background. UI-only.
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["widgetId", "action"],
				properties: {
					widgetId,
					action: { type: "string", enum: [...MEDIA_ACTIONS] },
				},
			},
			handler: ({ widgetId: id, action }) => {
				if (!this.status.has(id))
					throw new CommandError("unknown-widget", "No such web widget");
				this.media(id, action);
			},
		});
	}

	/** Try pages that could not be loaded again, until they can or are closed. */
	private retryLater(): void {
		if (this.retryTimer !== null) return;
		this.retryTimer = this.clock.setTimeout(() => {
			this.retryTimer = null;
			let again = false;
			for (const [id, s] of this.status)
				if (s.failed && this.widgets.instance(id)?.status === "open") {
					again = true;
					this.retries.set(id, (this.retries.get(id) ?? 0) + 1);
				}
			if (!again) return;
			this.publish();
			this.retryLater();
		}, RETRY_MS);
	}

	/** An instance is as well as its web apps: one with none open has nothing wrong. */
	private reportHealth(views: Record<string, WebView>): void {
		const problems = new Map<string, HealthMessage>();
		for (const [id, v] of Object.entries(views)) {
			const s = this.status.get(id);
			const name = this.widgets.widgetType(v.type)?.name ?? v.type;
			if (s?.crashed)
				problems.set(v.instanceId, message("problems.web.crashed", { name }));
			else if (s?.failed && !problems.has(v.instanceId))
				problems.set(v.instanceId, message("problems.web.failed", { name }));
		}
		for (const [id, problem] of problems) this.onHealth(id, problem);
		for (const id of this.unwell)
			if (!problems.has(id)) this.onHealth(id, null);
		this.unwell = new Set(problems.keys());
	}

	/** Open a web app on one page, in one step, so the start page never loads first. */
	private openAt(
		configured: string,
		url: string,
		zone: "adult" | "shared",
	): { widgetId: string } {
		return this.state.batch(() => {
			const opened = this.widgets.open(
				{ configured, target: { zone }, fresh: true },
				{ channel: "ui", source: "core:web" },
			);
			// One already open is made again, on this page.
			this.widgets.reset(opened.widgetId);
			this.widgets.setSnapshot(opened.widgetId, { url });
			return { widgetId: opened.widgetId };
		});
	}

	private async openItem(
		id: string,
		from: string,
	): Promise<{ widgetId: string }> {
		const at = id.indexOf("/");
		const instanceId = id.slice(0, Math.max(0, at));
		const page = await this.pageOf(instanceId, id.slice(at + 1));
		const type = page && webTypeId(instanceId, page.key);
		if (!page || !type)
			throw new CommandError("no-page", "That cannot be shown in its web app");
		// Beside the widget it was opened from where that is possible, else in its place.
		const own = this.widgets.zoneOf(from);
		const other = own === "shared" ? "adult" : "shared";
		try {
			return this.openAt(type, page.url, other);
		} catch (error) {
			if (!own || !(error instanceof CommandError)) throw error;
			if (error.code !== "zone-busy") throw error;
			return this.openAt(type, page.url, own);
		}
	}

	private setFrame(widgetId: string, frame: WebFrame | null): void {
		const w = this.widgets.instance(widgetId);
		if (!w || !this.webOf(w))
			throw new CommandError("unknown-widget", "No such web widget");
		const before = this.frames.get(widgetId) ?? null;
		if (JSON.stringify(before) === JSON.stringify(frame)) return;
		this.frames.set(widgetId, frame);
		this.publish();
	}

	private reload(widgetId: string): void {
		const w = this.widgets.instance(widgetId);
		if (!w || !this.webOf(w))
			throw new CommandError("unknown-widget", "No such web widget");
		this.retries.set(widgetId, (this.retries.get(widgetId) ?? 0) + 1);
		const s = this.status.get(widgetId);
		if (s) {
			delete s.crashed;
			delete s.blocked;
			delete s.failed;
		}
		this.publish();
	}

	/**
	 * After an instance's site data is cleared (ADR-014, Sign out and clear site data): its open
	 * web widgets start over at their start page, and kept ones forget the page they were on, so
	 * nothing resumes a page of the account that was signed out. Returns how many it changed.
	 */
	startOver(instanceId: string): number {
		const instances = this.state.get("widgets.instances") ?? {};
		let n = 0;
		for (const w of Object.values(instances)) {
			if (this.webOf(w)?.instanceId !== instanceId) continue;
			n++;
			this.status.delete(w.id);
			if (w.status === "open") this.widgets.reset(w.id);
			else if (w.snapshot !== undefined)
				this.widgets.setSnapshot(w.id, undefined);
		}
		this.publish();
		return n;
	}

	// ---- The shell's reports ------------------------------------------------------------------

	/** What the shell sees in a web view. Only the fields given change. */
	report(widgetId: string, { cameFrom, ...patch }: WebReport): void {
		const w = this.widgets.instance(widgetId);
		const web = w ? this.webOf(w) : undefined;
		if (!w || !web) return;
		const before = this.status.get(widgetId) ?? { audible: false };
		const next: WebStatus = { ...before, ...patch };
		this.search.seen(widgetId, web.decl, patch, before);
		this.endStartOnce(widgetId, web.decl, patch, next);
		if (cameFrom !== undefined) {
			const from = itemOf(web.decl, cameFrom);
			const now = itemOf(web.decl, next.url);
			next.previousItem = !!from && !!now && from !== now;
		}
		if (next.audible) next.audibleAt = this.clock.now();
		if (patch.crashed === false) delete next.crashed;
		if (patch.failed === false) delete next.failed;
		if (patch.failed) this.retryLater();
		// Another page: the position played belongs to the one before until the bridge reads again.
		if (patch.url && patch.url !== before.url && patch.position === undefined)
			delete next.position;
		this.status.set(widgetId, next);
		if (patch.soundControl)
			this.noteSoundControl(web.instanceId, patch.soundControl);
		// Kept and playing in the background too, so a resume picks up where it got to.
		this.keepSnapshot(w, web.decl, before, next);
		// Sound again: whatever paused it is over.
		if (patch.audible === true) {
			delete next.pausedBy;
			delete next.pausedAt;
			this.stopped.delete(widgetId);
		}
		if (next.audible && !before.audible) this.takeOver(widgetId);
		this.updateHold(w, web.decl, next);
		this.publish();
	}

	/** What the shell reads of the page that lists what a search found, from the top. */
	read(widgetId: string, page: string, links: WebLink[]): void {
		const w = this.widgets.instance(widgetId);
		const web = w?.status === "open" ? this.webOf(w) : undefined;
		// It has gone on to another page meanwhile.
		if (!web || this.status.get(widgetId)?.url !== page) return;
		if (listsAt(web.decl, page)) this.search.read(widgetId, web.decl, links);
	}

	/** Play an item that someone chose, as soon as the page shows it. */
	private start(widgetId: string, item: WebItem): void {
		this.endStart(widgetId);
		this.stopped.delete(widgetId);
		// Whoever asks for it wants to hear it.
		this.silenced.delete(widgetId);
		const timer = this.clock.setTimeout(() => {
			this.endStart(widgetId);
			this.publish();
		}, START_MS);
		this.starts.set(widgetId, { seq: ++this.seq, item, timer });
		const s: WebStatus = this.status.get(widgetId) ?? { audible: false };
		delete s.pausedBy;
		delete s.pausedAt;
		this.status.set(widgetId, s);
		this.publish();
	}

	private endStart(widgetId: string): void {
		this.clock.clearTimeout(this.starts.get(widgetId)?.timer);
		this.starts.delete(widgetId);
	}

	/** A chosen item is started once it plays, or once someone has gone on to another one. */
	private endStartOnce(
		widgetId: string,
		decl: WebWidgetDecl,
		{ media }: WebReport,
		{ url }: WebStatus,
	): void {
		const start = this.starts.get(widgetId);
		const shown = start && itemAt(decl, url);
		if (shown && (shown !== start.item.about || media === "playing"))
			this.endStart(widgetId);
	}

	/** The admin remote's instance page says when a page's level is not fully applied. */
	private noteSoundControl(
		instanceId: string,
		mode: NonNullable<WebStatus["soundControl"]>,
	): void {
		const before = this.soundControl.get(instanceId);
		if (mode === "level") this.soundControl.delete(instanceId);
		else this.soundControl.set(instanceId, mode);
		if (before === this.soundControl.get(instanceId)) return;
		this.state.set("widgets.webSound", Object.fromEntries(this.soundControl));
	}

	/**
	 * The page becomes the resume snapshot. With a `position` declaration, the URL carries the
	 * seconds played, rewritten only when they move by 10 s or more, so a playing video does not
	 * write the snapshot every few seconds.
	 */
	private keepSnapshot(
		w: WidgetInstance,
		decl: WebWidgetDecl,
		before: WebStatus,
		next: WebStatus,
	): void {
		if (!next.url) return;
		const snap = (w.snapshot as { url?: string } | undefined)?.url;
		let url = next.url;
		const pos = decl.position;
		if (pos && positionUrl(url, pos, 0, true)) {
			const item = positionUrl(url, pos, 0, true);
			const sameItem = !!snap && positionUrl(snap, pos, 0, true) === item;
			if (next.position === undefined || next.position < 1) {
				// Not playing yet, or the page dropped the parameter: keep the position kept.
				if (sameItem) return;
			} else {
				const kept = sameItem ? paramOf(snap, pos.param) : NaN;
				if (Math.abs(kept - Math.floor(next.position)) < 10) return;
				url = positionUrl(url, pos, next.position)!;
			}
		} else if (next.url === before.url) return;
		if (snap === url) return;
		try {
			this.widgets.setSnapshot(w.id, { url });
		} catch {
			// Too long a URL to keep: resume starts at the start page.
		}
	}

	private updateHold(
		w: WidgetInstance,
		decl: WebWidgetDecl,
		s: WebStatus,
	): void {
		if (w.status !== "open") return;
		// Hold while playing (design 4.2), with sound or muted; a paused page does not hold.
		const holds =
			decl.holdWhileOpen === true || s.audible || s.media === "playing";
		if (w.holds === holds) return;
		try {
			this.widgets.hold(w.id, holds);
		} catch {
			// Closed meanwhile.
		}
	}

	// ---- One audible source (ADR-022) --------------------------------------------------------

	/** Pause audible web widgets for another hub source that started. */
	pauseFor(reason: Reason): void {
		this.pauseAudible(reason);
	}

	/** Newest wins: the hub's other sources and other web widgets pause, and their mutes end. */
	private takeOver(widgetId: string): void {
		this.onPlaying();
		this.pauseAudible("other-source", widgetId);
		for (const id of this.silenced)
			if (id !== widgetId) this.silenced.delete(id);
	}

	muted(): boolean {
		return this.silenced.size > 0;
	}

	/** Mute the web widget that has the session, or give every one its sound back (`media.mute`). */
	setMuted(muted: boolean): void {
		if (muted) {
			const id = this.current();
			if (id) this.silenced.add(id);
		} else this.silenced.clear();
		this.publish();
	}

	/**
	 * Pause every web widget whose media plays: audible, or playing as the media bridge sees it,
	 * because Electron does not always report a playing page, such as one in the background, as
	 * audible.
	 */
	private pauseAudible(reason: Reason, except?: string): void {
		for (const [id, s] of this.status)
			if (id !== except && this.engaged(id, s)) {
				s.pausedBy = reason;
				s.pausedAt = this.clock.now();
				this.endStart(id);
				this.control(id, { action: "pause" });
			}
	}

	private control(widgetId: string, control: Unnumbered<WebControl>): void {
		// A play keeps `pausedBy` until the page is audible again, so a background view waiting to
		// play is kept, and Now playing says paused until the sound is back.
		this.controls.set(widgetId, { ...control, seq: ++this.seq });
		this.publish();
	}

	/** Playing as far as the hub can tell: audible, or silent only between two videos. */
	private playing(s: WebStatus): boolean {
		return (
			s.audible ||
			(s.media === "playing" &&
				s.audibleAt !== undefined &&
				this.clock.now() - s.audibleAt < BACKGROUND_SILENCE_MS)
		);
	}

	/**
	 * Playing as the media bridge sees it: as above, or its media plays without sound, muted or
	 * quiet for a moment. Electron's audibility alone misses those, and a paused hub source must
	 * not take the media commands from a video playing in front of people. Or about to play.
	 */
	private engaged(id: string, s: WebStatus): boolean {
		return this.playing(s) || s.media === "playing" || this.starts.has(id);
	}

	/**
	 * The web widget media commands without a player reach, and Now playing shows: playing,
	 * else playing as the media bridge sees it, else paused by the core or Now playing. One that
	 * the core paused may be audible for a moment more, and no longer counts as playing.
	 */
	current(): string | undefined {
		let engaged: string | undefined;
		let paused: string | undefined;
		for (const [id, s] of this.status) {
			if (!this.widgets.instance(id) || this.stopped.has(id)) continue;
			if (this.playing(s) && !s.pausedBy) return id;
			if (s.media === "playing" || this.starts.has(id)) engaged ??= id;
			else if (s.pausedBy) paused ??= id;
		}
		return engaged ?? paused;
	}

	/** A web widget plays with sound: it takes the media commands before any other source. */
	active(): boolean {
		const id = this.current();
		const s = id ? this.status.get(id) : undefined;
		return s?.audible === true && !s.pausedBy;
	}

	/**
	 * A web widget plays, with sound or not: it takes the media commands before a paused hub
	 * source.
	 */
	engagedNow(): boolean {
		const id = this.current();
		return id !== undefined && this.engaged(id, this.status.get(id)!);
	}

	/**
	 * An open web widget playing a video, with sound or muted, for the idle rules (design 4.7):
	 * it never goes away and the display stays on while it plays. Null otherwise.
	 */
	watching(): string | null {
		for (const [id, s] of this.status)
			if (
				s.video === true &&
				s.media === "playing" &&
				this.widgets.instance(id)?.status === "open"
			)
				return id;
		return null;
	}

	/** The web widget Now playing and `media.session` show. */
	nowPlaying(): WebNowPlaying | null {
		const id = this.current();
		const w = id ? this.widgets.instance(id) : undefined;
		if (!id || !w) return null;
		const s = this.status.get(id)!;
		const type = this.widgets.widgetType(w.type);
		const name = type?.name ?? w.type;
		const chosen = this.starts.get(id)?.item;
		const { title, artist } = chosen
			? { title: chosen.name, artist: undefined }
			: s;
		return {
			widgetId: id,
			configured: w.configured ?? w.type,
			name,
			icon: type?.icon ?? "apps",
			title: title || name,
			...(artist ? { artist } : {}),
			state: this.engaged(id, s) ? "playing" : "paused",
			...(s.pausedBy ? { pausedBy: s.pausedBy } : {}),
			background: w.status !== "open",
			...(this.silenced.has(id) ? { muted: true } : {}),
			...(this.nextKey(id)
				? { next: true, ...(s.previousItem ? { previous: true } : {}) }
				: {}),
		};
	}

	private nextKey(widgetId: string): string | undefined {
		const w = this.widgets.instance(widgetId);
		return w ? this.webOf(w)?.decl.nextKey : undefined;
	}

	/** What the media commands reach is a video, or sound only; undefined with neither. */
	playingKind(): "music" | "video" | undefined {
		const id = this.current();
		if (!id) return undefined;
		return this.status.get(id)?.video === false ? "music" : "video";
	}

	/** Stop one web widget's media: cleared from Now playing. */
	stopMedia(widgetId: string): void {
		this.media(widgetId, "stop");
	}

	/**
	 * The media commands without a player, when a web widget is the session. A seek needs the
	 * media bridge; a page without it cannot seek.
	 */
	handleMediaCommand(
		commandId: string,
		args: Record<string, unknown> = {},
	): boolean {
		const id = this.current();
		if (!id) return false;
		if (commandId === "media.seek") {
			const w = this.widgets.instance(id);
			if (!w || this.webOf(w)?.decl.media !== true)
				throw new CommandError("not-supported", "This app cannot seek");
			const relative =
				typeof args.relative === "number" ? args.relative : undefined;
			const seconds =
				typeof args.seconds === "number" ? args.seconds : undefined;
			if (relative === undefined && seconds === undefined)
				throw new CommandError("invalid-args", "Say where to seek to");
			this.control(id, {
				action: "seek",
				...(relative !== undefined ? { relative } : { seconds }),
			});
			return true;
		}
		const action = MEDIA_ACTIONS.find((a) => commandId === `media.${a}`);
		if (!action) return false;
		this.media(id, action);
		return true;
	}

	/**
	 * Play, pause, stop or skip one web widget's media. Pausing keeps a background view for 10
	 * minutes; stopping ends it (an open widget just pauses).
	 */
	private media(id: string, action: WebMediaAction): void {
		if (action === "next" || action === "previous")
			return this.skip(id, action);
		const s = this.status.get(id);
		if (action === "play") {
			this.stopped.delete(id);
			this.takeOver(id);
			this.control(id, { action });
			return;
		}
		this.endStart(id);
		if (s) {
			s.pausedBy = "hub";
			s.pausedAt = this.clock.now();
		}
		if (action === "stop") {
			this.stopped.add(id);
			this.silenced.delete(id);
		}
		this.control(id, { action: "pause" });
	}

	/**
	 * Go on to what the page plays next, or back to the item it has just come from, and play it
	 * (ADR-050). Whether anything comes next is the page's to know.
	 */
	private skip(id: string, action: "next" | "previous"): void {
		const key = this.nextKey(id);
		if (!key)
			throw new CommandError(
				"cannot-skip",
				"This app can only be skipped on its own page",
			);
		if (action === "previous" && !this.status.get(id)?.previousItem)
			throw new CommandError("no-previous", "Nothing came before this");
		this.stopped.delete(id);
		this.takeOver(id);
		this.control(id, action === "next" ? { action, key } : { action });
	}

	/**
	 * Whether a kept web widget keeps its view: playing, or paused by the core or Now playing
	 * within the last 10 minutes, and not stopped.
	 */
	private inBackground(w: WidgetInstance): boolean {
		const s = this.status.get(w.id);
		if (!s || this.stopped.has(w.id) || s.crashed) return false;
		if (this.playing(s)) return true;
		return (
			!!s.pausedBy &&
			s.pausedAt !== undefined &&
			this.clock.now() - s.pausedAt < BACKGROUND_PAUSED_MS
		);
	}

	/**
	 * Which web widgets keep a view when more than the cap want one (design 4.2): those playing
	 * first, whatever the cap, then open ones by last use, then paused background ones. An open one
	 * left out is suspended: touching it uses it again, and its page loads from its snapshot.
	 */
	private choose(all: WidgetInstance[]): {
		live: Set<string>;
		suspended: string[];
	} {
		const rank = (w: WidgetInstance) => {
			const s = this.status.get(w.id);
			if (s && this.playing(s)) return 0;
			return w.status === "open" ? 1 : 2;
		};
		const wanting = all
			.filter(
				(w) => this.webOf(w) && (w.status === "open" || this.inBackground(w)),
			)
			.sort((a, b) => rank(a) - rank(b) || b.lastUsedAt - a.lastUsedAt);
		const live = wanting.filter((w, i) => rank(w) === 0 || i < this.cap);
		const ids = new Set(live.map((w) => w.id));
		return {
			live: ids,
			suspended: wanting
				.filter((w) => w.status === "open" && !ids.has(w.id))
				.map((w) => w.id),
		};
	}

	// ---- State --------------------------------------------------------------------------------

	private publish(): void {
		const views: Record<string, WebView> = {};
		const instances = this.state.get("widgets.instances") ?? {};
		let background = false;
		const { live, suspended } = this.choose(Object.values(instances));
		for (const w of Object.values(instances)) {
			const web = this.webOf(w);
			if (!web) continue;
			const open = w.status === "open";
			if (open) this.stopped.delete(w.id);
			else if (!this.inBackground(w)) continue;
			if (!live.has(w.id)) continue;
			const s = this.status.get(w.id);
			if (s) {
				if (open) delete s.background;
				else s.background = background = true;
			}
			const snap = w.snapshot as { url?: string } | undefined;
			const control = this.controls.get(w.id);
			const start = this.starts.get(w.id);
			// Hidden in the background; the renderer reports a frame again when it is open.
			const frame = open ? (this.frames.get(w.id) ?? null) : null;
			const { search } = web.decl;
			views[w.id] = {
				widgetId: w.id,
				type: w.type,
				instanceId: web.instanceId,
				partition: `persist:${web.instanceId}`,
				url: snap?.url ?? web.decl.startUrl,
				generation: (w.generation ?? 0) * 1000 + (this.retries.get(w.id) ?? 0),
				scope: web.decl.scope,
				media: web.decl.media === true,
				zoom: web.decl.zoom ?? 1,
				...(web.decl.maxVideoHeight
					? { maxVideoHeight: web.decl.maxVideoHeight }
					: {}),
				...(web.decl.minWidth ? { minWidth: web.decl.minWidth } : {}),
				...(web.decl.mobile ? { mobile: true } : {}),
				frame,
				...(this.silenced.has(w.id) ? { muted: true } : {}),
				...(control ? { control } : {}),
				...(this.navs.has(w.id) ? { nav: this.navs.get(w.id)! } : {}),
				...(search && frame && listsAt(web.decl, s?.url) && this.listsAreUsed()
					? { list: search }
					: {}),
				...(start && itemAt(web.decl, s?.url) === start.item.about
					? { start: start.seq }
					: {}),
			};
			if (!open) this.frames.delete(w.id);
		}
		// Forget widgets without a view; a kept one's view is gone, so it is no longer audible.
		for (const id of [...this.status.keys()])
			if (!views[id]) {
				this.status.delete(id);
				// A suspended one's frame is still on screen, so it comes back in place.
				if (!suspended.includes(id)) this.frames.delete(id);
				this.controls.delete(id);
				this.navs.delete(id);
				this.stopped.delete(id);
				this.silenced.delete(id);
			}
		for (const id of this.starts.keys()) if (!views[id]) this.endStart(id);
		this.search.keep((id) => !!views[id] && instances[id]?.status === "open");
		// A background view ends when its time runs out, without any report to say so.
		this.clock.clearTimeout(this.recheck);
		this.recheck = background
			? this.clock.setTimeout(() => this.publish(), 5_000)
			: null;
		this.reportHealth(views);
		const status = Object.fromEntries(
			[...this.status].map(([id, s]) => [id, structuredClone(s)]),
		);
		const playing = this.nowPlaying();
		// Only real changes: other services publish on every widget change, and so would this.
		const text = JSON.stringify([views, status, playing, suspended]);
		if (text === this.published) return;
		this.published = text;
		this.state.batch(() => {
			this.state.set("widgets.web", views);
			this.state.set("widgets.webStatus", status);
			this.state.set("widgets.webSuspended", suspended);
			this.state.set("media.web", playing);
		});
	}

	private published = "";
}

/**
 * `url` with the position parameter set to whole seconds, or null when the path is not one the
 * declaration lists. With `strip`, the URL without the parameter, to compare items.
 */
export function positionUrl(
	url: string,
	position: NonNullable<WebWidgetDecl["position"]>,
	seconds: number,
	strip = false,
): string | null {
	let u: URL;
	try {
		u = new URL(url);
	} catch {
		return null;
	}
	if (position.paths && !position.paths.includes(u.pathname)) return null;
	if (strip) u.searchParams.delete(position.param);
	else u.searchParams.set(position.param, String(Math.floor(seconds)));
	return u.toString();
}

/** The item a page shows, by its address without the position, or null when it shows none. */
function itemOf(
	decl: WebWidgetDecl,
	url: string | null | undefined,
): string | null {
	return url && decl.position ? positionUrl(url, decl.position, 0, true) : null;
}

function paramOf(url: string, name: string): number {
	try {
		const v = new URL(url).searchParams.get(name);
		return v === null ? NaN : Number(v.replace(/s$/, ""));
	} catch {
		return NaN;
	}
}
