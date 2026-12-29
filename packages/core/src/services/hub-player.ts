/**
 * The hub player (ADR-030): one queue the hub plays itself, from `media.library`
 * providers that answer `media.playback`. State at `media.hubPlayer`; the renderer's one
 * `<audio>` element follows it and reports with the UI-only `media.report`.
 *
 * - `media.enqueue`, `media.next`, `media.previous`, `media.shuffle`, `media.repeat` and the
 *   new `media.rate` act on it with `player: "hub"` (UI only). `media.play`, `pause`, `stop`,
 *   `seek` without a player reach it when it is the hub's session (MQTT too). Its loudness is
 *   the hub's Media volume and the item owner's level adjustment, applied by the renderer
 *   (ADR-036); `media.volume` with `player: "hub"` sets only its mute.
 * - `media.next` and `media.previous` without a player go to the chapter or item beside the present
 *   one (`skip`): never to its own start, and with none left it plays on.
 * - Containers are expanded with `media.tracks`. Streams come from `media.playback`, asked for
 *   again on a restart-seek. A failing stream is retried once, then skipped; three in a row stop.
 * - Spoken items : a rate per item, chapters for next and previous, and 5 s earlier
 *   after a pause of more than a minute.
 * - The doorbell pauses it and resumes it; it pauses a cast when it starts, and a cast pauses it
 *   (ADR-022).
 * - The queue, index and position persist; after a restart it is paused and never starts itself.
 * - Providers that ask for it receive `media.progress`.
 * - `spoken.library` items (ADR-030, docs/plugins/audiobookshelf.md): `spoken.item` describes
 *   them, `spoken.play` opens a listening session whose tracks play as one item in book time
 *   (the element is told each track's offset), and `spoken.progress` takes the place of
 *   `media.progress`, every 15 s while playing and at once on a pause, which ends the provider's
 *   session. Playing on, after a pause or the doorbell, asks `spoken.resume` first, in case it
 *   was listened to elsewhere. Replacing the queue syncs the old item first.
 */
import { onMediaInterrupts } from "./media-interrupts";
import {
	SPOKEN_KINDS,
	type MediaChapter,
	type MediaItem,
	type MediaKind,
	type PlayingKind,
	type SpokenItem,
	type SpokenQueries,
} from "@skyhold/sdk";
import type { Clock } from "../clock";
import { CommandError, type CommandRegistry } from "../commands/registry";
import type { EventBus } from "../events";
import type { Logger } from "../log";
import type { PluginHost } from "../plugins/host";
import type { MediaService } from "../plugins/media";
import { splitId, type QueryService } from "../plugins/queries";
import type { StateTree } from "../state";

export const HUB_PLAYER_ID = "hub";
const RATE_MIN = 0.75;
const RATE_MAX = 2;
const REWIND_AFTER_MS = 60_000;
const REWIND_SEC = 5;
const PROGRESS_EVERY_MS = 30_000;
/** Listening position syncs more often (docs/plugins/audiobookshelf.md, D5). */
const SPOKEN_PROGRESS_EVERY_MS = 15_000;
/** How long Play waits to hear whether an item was listened to elsewhere. */
const RESUME_CHECK_MS = 5_000;
/** A skip or seek while paused waits less: it does not stop for long when nothing answers. */
const ACTION_CHECK_MS = 2_000;
/** The hub's place is known to be right for this long after it was checked, or paused here. */
const CHECK_TRUST_MS = 15_000;
/** A provider that did not answer is not asked again for this long. */
const CHECK_RETRY_MS = 30_000;
/** A skip or seek is dropped only when the place shown is further out than this. */
const ACTION_SAME_SEC = 5;
/** A doorbell shorter than this resumes at once, without asking. */
const INTERRUPT_MAX_MS = 10 * 60_000;
const MAX_QUEUE = 2000;
/** The next item's stream is asked for this long before the current one ends (ADR-030). */
const PRELOAD_SEC = 30;
/** A stream asked for longer ago than this, after a pause, is asked for again. */
const PRELOAD_MAX_AGE_MS = 2 * 60_000;

export interface HubItem {
	/** Instance-prefixed item id. */
	id: string;
	title: string;
	artists?: string[];
	album?: string;
	artworkUrl?: string;
	durationSec?: number;
	/** What someone would call it: "carry on with my book". */
	kind: PlayingKind;
	spoken: boolean;
	chapters?: MediaChapter[];
	rate: number;
	/** The rate was set for this item (`media.rate`), so a provider's default does not apply. */
	rateChosen?: boolean;
	unplayable?: boolean;
	/** From `spoken.library` : played with `spoken.play`. */
	source?: "spoken";
	/** Whose library it is ("Sam"), for Now playing. */
	owner?: string;
	/** The position its provider last took from the hub, or gave it. */
	syncedSec?: number;
	/** When the hub last played or moved it. */
	heardAt?: number;
}

export interface HubPlayerState {
	queue: HubItem[];
	index: number;
	state: "playing" | "paused" | "idle" | "loading" | "error";
	reason?: string;
	/** What the renderer should do. */
	desired: "playing" | "paused";
	positionSec: number;
	measuredAt: number;
	/** Until the sound is turned on again, the volume is changed or something else is played. */
	muted: boolean;
	repeat: "off" | "one" | "all";
	/** The stream for the current item, when loaded. Never persisted. */
	src: {
		url: string;
		generation: number;
		seek: "range" | "restart";
		startSec: number;
		/** Where this stream starts in the item: a track of a multi-file book. */
		offsetSec?: number;
	} | null;
	/** A seek within a ranged stream: the element seeks when `seq` changes. */
	seek?: { seconds: number; seq: number };
	pauseReason?: "doorbell" | "hub" | "other-source";
	/**
	 * It was listened to elsewhere, and moved there: by Play, which carried on from it, or instead
	 * of a skip or seek, which is to be tapped again. The renderer says so when `seq` changes.
	 */
	caughtUp?: { seq: number; positionSec: number; by: "play" | "action" };
}

export interface HubPlayerDocument {
	queue: HubItem[];
	index: number;
	positionSec: number;
	repeat: HubPlayerState["repeat"];
}

/** What an item of `media.library` is called; the rest is music. */
const CALLED: Partial<Record<MediaKind, PlayingKind>> = {
	audiobook: "book",
	podcast: "podcast",
	episode: "podcast",
	radio: "radio",
};

const isSpoken = (kind: string | undefined) =>
	!!kind && SPOKEN_KINDS.includes(kind);

export class HubPlayerService {
	private s: HubPlayerState = {
		queue: [],
		index: 0,
		state: "idle",
		desired: "paused",
		positionSec: 0,
		measuredAt: 0,
		muted: false,
		repeat: "off",
		src: null,
	};
	private generation = 0;
	private seekSeq = 0;
	private failures = 0;
	private retried = false;
	private pausedAt: number | null = null;
	/** Asking where to resume; what ends it changes the number. */
	private check = 0;
	private checking = false;
	private checkDone: Promise<boolean> | null = null;
	/** A check for a skip or seek, shared by every tap made while it runs. */
	private catching: Promise<boolean> | null = null;
	/** The item whose place was last known to be right, and when. */
	private known: { item: HubItem; at: number } | null = null;
	/** When each provider instance last failed to answer a check. */
	private silent = new Map<string, number>();
	private caughtUpSeq = 0;
	/** An ask was cut short, so the next Play asks whatever paused it. */
	private unchecked = false;
	/** Paused; the element has not yet said exactly where. */
	private awaitingPause = false;
	private lastProgressAt = 0;
	/** The listening session of the current spoken item: its tracks in book time. */
	private session: {
		item: HubItem;
		tracks: SpokenQueries["spoken.play"]["result"]["tracks"];
	} | null = null;
	/** The next music item's stream, asked for ahead of time. */
	private ahead: {
		item: HubItem;
		at: number;
		reply: ReturnType<QueryService["query"]>;
	} | null = null;
	private onChange: ((doc: HubPlayerDocument) => void) | null = null;
	/** Called when the hub player starts playing, so other hub sources pause (ADR-022). */
	onPlaying: () => void = () => {};

	constructor(
		private readonly state: StateTree,
		private readonly events: EventBus,
		private readonly clock: Clock,
		private readonly queries: QueryService,
		private readonly plugins: PluginHost,
		private readonly log: Logger,
		/** Issues saved artwork URLs again after a restart; absent in tests that do not need it. */
		private readonly media?: Pick<MediaService, "reissue">,
	) {
		this.publish();
		onMediaInterrupts(this.events, {
			pause: () => {
				if (this.s.desired === "playing" || this.checking)
					this.pause("doorbell");
			},
			resume: () => {
				if (this.s.pauseReason !== "doorbell") return;
				const short =
					this.pausedAt !== null &&
					this.clock.now() - this.pausedAt < INTERRUPT_MAX_MS;
				// A book asks where to play on even after a short interruption (D5).
				void this.play(!short || this.unchecked || !!this.current()?.spoken);
			},
		});
	}

	setPersistence(onChange: (doc: HubPlayerDocument) => void): void {
		this.onChange = onChange;
	}

	restore(doc: HubPlayerDocument): void {
		if (!Array.isArray(doc?.queue)) return;
		this.s.queue = doc.queue.slice(0, MAX_QUEUE).map((item) => {
			// The media service forgot the refs it issued before the restart (ADR-019).
			if (!item?.artworkUrl || !this.media) return item;
			const { artworkUrl, ...rest } = item;
			const url = this.media.reissue(artworkUrl);
			return url ? { ...rest, artworkUrl: url } : rest;
		});
		this.s.index = Math.min(
			Math.max(0, doc.index | 0),
			Math.max(0, this.s.queue.length - 1),
		);
		this.s.positionSec = Math.max(0, Number(doc.positionSec) || 0);
		this.s.repeat = doc.repeat ?? "off";
		this.s.state = this.s.queue.length ? "paused" : "idle";
		this.publish(false);
	}

	/** Is the hub player the hub's session now (it has something to play or resume)? */
	active(): boolean {
		return this.s.queue.length > 0 && this.s.state !== "idle";
	}

	playing(): boolean {
		return this.s.desired === "playing";
	}

	current(): HubItem | undefined {
		return this.s.queue[this.s.index];
	}

	muted(): boolean {
		return this.s.muted;
	}

	/** Mute what plays, or turn its sound on again (`media.mute`). */
	setMuted(muted: boolean): void {
		if (this.s.muted === muted) return;
		this.s.muted = muted;
		this.publish(false);
	}

	/**
	 * Cleared from Now playing, or its Listen widget closed: the item's provider gets its place
	 * (a spoken item's session closes), and the hub forgets the queue (ADR-021 D4).
	 */
	async end(): Promise<void> {
		const item = this.current();
		if (!item) return;
		this.endCheck();
		this.awaitingPause = false;
		if (this.s.src || item.source === "spoken") await this.progress("stopped");
		if (this.current() !== item) return;
		this.session = null;
		this.s.queue = [];
		this.s.index = 0;
		this.s.positionSec = 0;
		this.s.src = null;
		this.s.desired = "paused";
		this.s.state = "idle";
		this.s.muted = false;
		delete this.s.pauseReason;
		this.pausedAt = null;
		this.publish();
	}

	/** The hub is shutting down: what plays sends its place, as a pause would (ADR-030). */
	async finalReport(): Promise<void> {
		if (this.s.desired === "playing" && this.s.src)
			await this.progress("paused");
	}

	// ---- Commands -------------------------------------------------------------------------

	/**
	 * A command from the screen. While a spoken item is paused, skips, chapters and the seek bar
	 * count from the place shown, so that is checked first: listened to elsewhere since, the hub
	 * moves there and does nothing else (ADR-030, taps while paused). `exact` names a place of its own.
	 */
	async userCommand(
		commandId: string,
		args: Record<string, unknown>,
	): Promise<void> {
		const item = this.current();
		const counts =
			commandId === "media.next" ||
			commandId === "media.previous" ||
			(commandId === "media.seek" && args.exact !== true);
		if (
			!counts ||
			item?.source !== "spoken" ||
			this.s.desired === "playing" ||
			this.isKnown(item)
		)
			return this.command(commandId, args);
		if (await this.catchUp(item)) return;
		// Replaced while it waited: the tap was for the other one.
		if (this.current() !== item) return;
		// Several skips made while waiting each count, from where the one before left it.
		if (commandId === "media.seek" && typeof args.relative === "number")
			return this.seekTo(this.s.positionSec + args.relative);
		return this.command(commandId, args);
	}

	/** Was the place shown checked, or left here, a moment ago? Or can it not be checked? */
	private isKnown(item: HubItem): boolean {
		return (
			(this.known?.item === item &&
				this.clock.now() - this.known.at < CHECK_TRUST_MS) ||
			this.isSilent(item)
		);
	}

	/** Only once the hub is at the place: an answer that was not acted on proves nothing. */
	private trust(item: HubItem): void {
		this.known = { item, at: this.clock.now() };
	}

	private isSilent(item: HubItem): boolean {
		const at = this.silent.get(splitId(item.id)?.instanceId ?? "");
		return at !== undefined && this.clock.now() - at < CHECK_RETRY_MS;
	}

	/** Check the place for a tap, and go there if it is elsewhere: true when it was. */
	private catchUp(item: HubItem): Promise<boolean> {
		// Play is asking already.
		if (this.checking && this.checkDone) return this.checkDone;
		this.catching ??= (async () => {
			const answer = await this.placeElsewhere(item, ACTION_CHECK_MS);
			if (!answer || this.current() !== item) return false;
			const out = Math.abs(answer.positionSec - this.s.positionSec);
			if (out < ACTION_SAME_SEC) {
				this.trust(item);
				return false;
			}
			// Play was pressed meanwhile: it asks for itself.
			if (!this.playing() && !this.checking) {
				this.moveThere(item, answer);
				this.trust(item);
				this.tellCaughtUp("action");
			}
			return true;
		})().finally(() => {
			this.catching = null;
		});
		return this.catching;
	}

	/**
	 * Keep the place of a paused item right, without saying so: while someone looks at it
	 * (`media.catch-up`), and before a skip that counts from it.
	 */
	private async refreshPlace(waitMs = RESUME_CHECK_MS): Promise<void> {
		const item = this.current();
		if (
			item?.source !== "spoken" ||
			this.s.desired === "playing" ||
			this.checking ||
			this.catching ||
			this.isKnown(item)
		)
			return;
		const answer = await this.placeElsewhere(item, waitMs);
		if (
			answer &&
			this.current() === item &&
			!this.playing() &&
			!this.checking
		) {
			if (Math.abs(answer.positionSec - this.s.positionSec) >= 0.5)
				this.moveThere(item, answer);
			this.trust(item);
		}
	}

	/** Move a paused item to where it was listened to elsewhere, without playing it. */
	private moveThere(
		item: HubItem,
		to: SpokenQueries["spoken.resume"]["result"],
	): void {
		if (to.syncedSec !== undefined) item.syncedSec = to.syncedSec;
		// Not a pause made here, so Play does not go back 5 seconds from it.
		this.pausedAt = null;
		this.awaitingPause = false;
		if (this.s.src) this.moveTo(to.positionSec);
		else {
			this.s.positionSec = to.positionSec;
			this.publish();
		}
	}

	private tellCaughtUp(by: "play" | "action"): void {
		this.s.caughtUp = {
			seq: ++this.caughtUpSeq,
			positionSec: this.s.positionSec,
			by,
		};
		this.publish();
	}

	/** A media command for `player: "hub"`, or for the session without a player. */
	async command(
		commandId: string,
		args: Record<string, unknown>,
	): Promise<void> {
		switch (commandId) {
			case "media.play":
				return this.play();
			case "media.pause":
				return this.pause("hub");
			case "media.stop":
				return this.stop();
			case "media.seek":
				return this.seekTo(Number(args.seconds));
			case "media.volume":
				// Its level is the hub's Media volume, set with `audio.volume` (ADR-036).
				if (typeof args.level === "number")
					throw new CommandError(
						"not-supported",
						"Set the hub's Media volume instead",
					);
				if (typeof args.muted === "boolean") this.setMuted(args.muted);
				return;
			case "media.next":
				return this.next(true);
			case "media.previous":
				return this.previous();
			case "media.enqueue":
				return this.enqueue(
					String(args.item),
					(args.mode as "play" | "next" | "add" | undefined) ?? "play",
					args.startItem as string | undefined,
					typeof args.startSec === "number" ? args.startSec : undefined,
				);
			case "media.shuffle":
				if (args.on === true) this.shuffle();
				return this.publish();
			case "media.repeat":
				this.s.repeat = args.mode as HubPlayerState["repeat"];
				return this.publish();
			case "media.queue-play":
				return this.playEntry(String(args.entry));
			case "media.queue-remove":
				return this.removeEntry(String(args.entry));
			case "media.rate":
				return this.setRate(Number(args.rate));
		}
		throw new CommandError("not-supported", "The hub player cannot do that");
	}

	registerCommands(registry: CommandRegistry): void {
		registry.register<Record<string, never>, void>({
			commandId: "media.catch-up",
			// A widget showing a paused item keeps its place right; not a user action.
			exposure: ["ui"],
			args: { type: "object", additionalProperties: false, properties: {} },
			handler: () => this.refreshPlace(),
		});
		registry.register<{ player: string; rate: number }, void>({
			commandId: "media.rate",
			// Spoken word (ADR-030); UI-only like the other queue commands.
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["player", "rate"],
				properties: {
					player: { type: "string", enum: [HUB_PLAYER_ID] },
					rate: { type: "number", minimum: RATE_MIN, maximum: RATE_MAX },
				},
			},
			handler: ({ rate }) => this.setRate(rate),
		});
		registry.register<
			{ generation: number; event: string; positionSec: number; code?: string },
			void
		>({
			commandId: "media.report",
			// The renderer's audio element reports what it does; not a user action.
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["generation", "event", "positionSec"],
				properties: {
					generation: { type: "integer", minimum: 0 },
					event: {
						type: "string",
						enum: ["loaded", "playing", "paused", "ended", "error", "position"],
					},
					positionSec: { type: "number", minimum: 0, maximum: 7 * 86_400 },
					code: { type: "string", maxLength: 40 },
				},
			},
			handler: (r) => this.report(r),
		});
	}

	/** An entry's place: both must still match, as the queue may have moved on since it was shown. */
	private entryIndex(entry: string): number {
		const m = /^hub\/(\d+)\/(.+)$/s.exec(entry);
		const i = m ? Number(m[1]) : -1;
		if (!m || this.s.queue[i]?.id !== m[2])
			throw new CommandError("unknown-item", "That is no longer in the queue");
		return i;
	}

	private async playEntry(entry: string): Promise<void> {
		const i = this.entryIndex(entry);
		// Chosen to be heard.
		this.s.muted = false;
		await this.playAt(i);
	}

	/** Play the queue's item `i` from its start, or a spoken one from its provider's place. */
	private async playAt(i: number): Promise<void> {
		void this.progress("stopped");
		this.s.index = i;
		this.s.positionSec = 0;
		this.s.desired = "playing";
		delete this.s.pauseReason;
		this.pausedAt = null;
		this.retried = false;
		this.onPlaying();
		await this.load(0, true);
	}

	/** Take an entry out; the one playing stays. */
	private removeEntry(entry: string): void {
		const i = this.entryIndex(entry);
		if (i === this.s.index)
			throw new CommandError("in-use", "That is playing now");
		this.s.queue = this.s.queue.filter((_, n) => n !== i);
		if (i < this.s.index) this.s.index--;
		this.publish();
	}

	// ---- Queue ----------------------------------------------------------------------------

	private toItem(i: MediaItem & { chapters?: MediaChapter[] }): HubItem {
		const item: HubItem = {
			id: i.id,
			title: i.name,
			kind: CALLED[i.kind] ?? "music",
			spoken: isSpoken(i.kind),
			rate: 1,
		};
		if (i.artists?.length) item.artists = i.artists;
		if (i.album) item.album = i.album;
		if (i.durationSec) item.durationSec = i.durationSec;
		if (i.artwork?.screen) item.artworkUrl = i.artwork.screen;
		if (item.spoken && i.chapters?.length) item.chapters = i.chapters;
		return item;
	}

	private fromSpoken(i: SpokenItem, owner?: string): HubItem {
		const item: HubItem = {
			id: i.id,
			title: i.title,
			kind: i.kind === "episode" ? "podcast" : "book",
			spoken: true,
			source: "spoken",
			rate: 1,
		};
		const by =
			i.kind === "episode" && i.podcast ? [i.podcast.title] : i.authors;
		if (by?.length) item.artists = by;
		const series = i.series?.[0];
		if (series) item.album = series.name;
		if (i.durationSec) item.durationSec = i.durationSec;
		if (i.cover?.screen) item.artworkUrl = i.cover.screen;
		if (owner) item.owner = owner;
		return item;
	}

	/** Does the item's provider instance offer `spoken.library` ? */
	private isSpokenSource(id: string): boolean {
		const parts = splitId(id);
		return (
			!!parts &&
			!!this.plugins
				.status(parts.instanceId)
				?.provides.includes("spoken.library")
		);
	}

	/** A book or episode, or the playable books or episodes of a series, author or podcast. */
	private async resolveSpoken(id: string): Promise<HubItem[]> {
		const r = await this.queries.query("spoken.library", "spoken.item", {
			id,
		});
		if (!r.ok)
			throw new CommandError("unknown-item", "That item could not be found");
		const found = r.result as SpokenQueries["spoken.item"]["result"];
		const { item, children, owner } = found;
		if (item.kind === "audiobook" || item.kind === "episode") {
			if (!item.playable) return [];
			const out = this.fromSpoken(item, owner);
			if (item.chapters?.length) out.chapters = item.chapters;
			return [out];
		}
		const playable = children.filter((c) => c.playable);
		// A show plays its newest episode; a series or author its books in order.
		return (item.kind === "podcast" ? playable.slice(0, 1) : playable)
			.slice(0, MAX_QUEUE)
			.map((c) => this.fromSpoken(c, owner));
	}

	/** The playable items for an id: a container's tracks, or the item itself. */
	private async resolve(id: string): Promise<HubItem[]> {
		if (this.isSpokenSource(id)) return this.resolveSpoken(id);
		const info = await this.queries.query("media.library", "media.item", {
			id,
		});
		if (!info.ok)
			throw new CommandError("unknown-item", "That item could not be found");
		const item = (info.result as { item: MediaItem }).item;
		if (["track", "episode"].includes(item.kind) && item.playable)
			return [this.toItem(item)];
		const out: HubItem[] = [];
		let cursor: string | undefined;
		do {
			const r = await this.queries.query("media.library", "media.tracks", {
				id,
				...(cursor ? { cursor } : {}),
			});
			if (!r.ok) {
				if (item.playable && !out.length) return [this.toItem(item)];
				throw new CommandError("unavailable", "Its tracks could not be listed");
			}
			const page = r.result as {
				items: Array<MediaItem & { chapters?: MediaChapter[] }>;
				next?: string;
			};
			out.push(
				...page.items.filter((i) => i.playable).map((i) => this.toItem(i)),
			);
			cursor = page.next;
		} while (cursor && out.length < MAX_QUEUE);
		// The parts of a book or a podcast are called by it, even when its provider gives tracks.
		const called = CALLED[item.kind];
		if (called)
			for (const i of out) {
				i.kind = called;
				if (called === "book") i.spoken = true;
			}
		return out;
	}

	private async enqueue(
		id: string,
		mode: "play" | "next" | "add",
		startItem?: string,
		startSec?: number,
	): Promise<void> {
		const items = await this.resolve(id);
		if (!items.length)
			throw new CommandError(
				"nothing-playable",
				"There is nothing to play there",
			);
		if (mode === "play") {
			// The item playing now keeps its place: synced before it is replaced (D5).
			if (this.current() && this.s.src) await this.progress("stopped");
			this.session = null;
			this.s.queue = items.slice(0, MAX_QUEUE);
			const start = startItem ? items.findIndex((i) => i.id === startItem) : 0;
			this.s.index = Math.max(0, start);
			this.s.positionSec = startSec ?? 0;
			this.failures = 0;
			this.retried = false;
			this.pausedAt = null;
			this.s.muted = false;
			// Without a start, a spoken item starts where its provider says.
			await this.load(startSec ?? 0, startSec === undefined);
			const item = this.current();
			if (item?.unplayable)
				throw new CommandError(
					this.s.reason === "cannot-play" ? "cannot-play" : "unavailable",
					"That cannot be played here",
				);
			if (!this.s.src) return;
			await this.begin(this.s.positionSec);
			return;
		}
		const at = mode === "next" ? this.s.index + 1 : this.s.queue.length;
		this.s.queue.splice(at, 0, ...items);
		this.s.queue = this.s.queue.slice(0, MAX_QUEUE);
		if (this.s.state === "idle") this.s.state = "paused";
		this.publish();
	}

	private shuffle(): void {
		const rest = this.s.queue.slice(this.s.index + 1);
		for (let i = rest.length - 1; i > 0; i--) {
			const j = Math.floor(Math.random() * (i + 1));
			[rest[i], rest[j]] = [rest[j]!, rest[i]!];
		}
		this.s.queue = [...this.s.queue.slice(0, this.s.index + 1), ...rest];
	}

	private setRate(rate: number): void {
		const item = this.current();
		if (!item)
			throw new CommandError(
				"nothing-playing",
				"Nothing is playing on the hub",
			);
		if (!item.spoken)
			throw new CommandError(
				"not-spoken",
				"Music always plays at normal speed",
			);
		item.rate = Math.min(
			RATE_MAX,
			Math.max(RATE_MIN, Math.round(rate * 20) / 20),
		);
		item.rateChosen = true;
		this.publish();
	}

	// ---- Playback -------------------------------------------------------------------------

	/**
	 * Load the current item's stream at `startSec`. `fromProvider`: a spoken item starts where its
	 * provider says instead (a new item, not a place the hub already had).
	 */
	private async load(startSec: number, fromProvider = false): Promise<void> {
		this.endCheck();
		this.unchecked = false;
		const item = this.current();
		if (!item) return;
		if (item.source === "spoken")
			return this.loadSpoken(item, startSec, fromProvider);
		this.s.state = "loading";
		this.s.src = null;
		this.publish(false);
		const r =
			(await this.takeAhead(item, startSec)) ??
			(await this.queries.query("media.library", "media.playback", {
				id: item.id,
				...(startSec > 0 ? { startSec } : {}),
			}));
		if (this.current() !== item) return;
		if (!r.ok) {
			if (r.error.code === "unavailable" || r.error.code === "no-provider")
				return this.providerAway(item);
			return this.failed();
		}
		const p = r.result as {
			ref: string;
			seek: "range" | "restart";
			durationSec?: number;
			startSec?: number;
		};
		if (p.durationSec && !item.durationSec) item.durationSec = p.durationSec;
		// The provider may start elsewhere: a spoken item from its own resume point.
		const from = p.startSec ?? startSec;
		this.s.src = {
			url: p.ref,
			generation: ++this.generation,
			seek: p.seek,
			startSec: from,
		};
		this.s.positionSec = from;
		this.s.measuredAt = this.clock.now();
		this.s.state = this.s.desired === "playing" ? "playing" : "paused";
		delete this.s.reason;
		this.publish();
	}

	/**
	 * Near the end of an item, ask for the next one's stream, so playback moves on without waiting
	 * for the provider. Music only: opening a spoken item starts a listening session.
	 */
	private preload(): void {
		const item = this.current();
		if (
			!item?.durationSec ||
			this.s.desired !== "playing" ||
			item.durationSec - this.s.positionSec > PRELOAD_SEC
		)
			return;
		const i = this.s.repeat === "one" ? -1 : this.following();
		const next = i >= 0 ? this.s.queue[i] : undefined;
		if (!next || next.spoken || next === item) return;
		if (this.ahead?.item === next) return;
		this.ahead = {
			item: next,
			at: this.clock.now(),
			reply: this.queries.query("media.library", "media.playback", {
				id: next.id,
			}),
		};
	}

	/** The reply asked for ahead, if it is this item's, fresh and good. */
	private async takeAhead(item: HubItem, startSec: number) {
		const a = this.ahead;
		this.ahead = null;
		if (
			!a ||
			a.item !== item ||
			startSec > 0 ||
			this.clock.now() - a.at > PRELOAD_MAX_AGE_MS
		)
			return null;
		const r = await a.reply;
		return r.ok ? r : null;
	}

	/** The queue index after the current one, or -1 at the end. */
	private following(): number {
		let i = this.s.index + 1;
		while (i < this.s.queue.length && this.s.queue[i]!.unplayable) i++;
		if (i < this.s.queue.length) return i;
		return this.s.repeat === "all" && this.s.queue.length ? 0 : -1;
	}

	/** The queue index before the current one, or -1 at the start. */
	private preceding(): number {
		const before = (from: number, down: number) => {
			let i = from;
			while (i > down && this.s.queue[i]!.unplayable) i--;
			return i > down ? i : -1;
		};
		const i = before(this.s.index - 1, -1);
		return i < 0 && this.s.repeat === "all"
			? before(this.s.queue.length - 1, this.s.index)
			: i;
	}

	private async loadSpoken(
		item: HubItem,
		startSec: number,
		fromProvider: boolean,
	): Promise<void> {
		if (this.session?.item === item) return this.loadTrack(startSec);
		this.session = null;
		this.s.state = "loading";
		this.s.src = null;
		this.publish(false);
		const r = await this.queries.query("spoken.library", "spoken.play", {
			id: item.id,
			...(fromProvider ? {} : { startSec }),
		});
		if (this.current() !== item) return;
		if (!r.ok) {
			if (r.error.code === "unavailable" || r.error.code === "no-provider")
				return this.providerAway(item);
			if (r.error.reason === "cannot-play") {
				// Only a transcode was offered (D8): nothing to retry.
				item.unplayable = true;
				this.s.state = "paused";
				this.s.desired = "paused";
				this.s.reason = "cannot-play";
				return this.publish();
			}
			return this.failed();
		}
		const p = r.result as SpokenQueries["spoken.play"]["result"];
		this.session = { item, tracks: p.tracks };
		if (p.durationSec) item.durationSec = p.durationSec;
		if (p.chapters?.length) item.chapters = p.chapters;
		if (p.rate && !item.rateChosen) item.rate = p.rate;
		item.syncedSec = p.serverPositionSec ?? p.startSec;
		this.loadTrack(p.startSec);
	}

	/** The session's track that holds `at` (book time). */
	private trackAt(at: number) {
		const tracks = this.session?.tracks ?? [];
		let found = tracks[0];
		for (const t of tracks) if (t.startSec <= at) found = t;
		return found;
	}

	/** Play the current spoken item from `at` (book time), on the track that holds it. */
	private loadTrack(at: number): void {
		const item = this.current();
		const track = this.trackAt(at);
		if (!item || !track) return;
		const to = Math.min(Math.max(0, at), item.durationSec ?? at);
		this.s.src = {
			url: track.ref,
			generation: ++this.generation,
			seek: "range",
			startSec: to,
			offsetSec: track.startSec,
		};
		this.s.positionSec = to;
		this.s.measuredAt = this.clock.now();
		this.s.state = this.s.desired === "playing" ? "playing" : "paused";
		delete this.s.reason;
		this.publish();
	}

	/** Move within a ranged stream, or to another track of a spoken item. */
	private moveTo(seconds: number): void {
		if (
			this.session &&
			this.s.src &&
			this.trackAt(seconds)?.startSec !== (this.s.src.offsetSec ?? 0)
		)
			this.loadTrack(seconds);
		else this.seekRange(seconds);
	}

	/** The item's provider is not there now: pause, saying so, until it is played again. */
	private providerAway(item: HubItem): void {
		this.s.state = "paused";
		this.s.desired = "paused";
		this.s.reason = `${splitId(item.id)?.instanceId ?? ""} is not available`;
		this.publish();
	}

	private async failed(): Promise<void> {
		if (!this.retried) {
			this.retried = true;
			// A spoken item asks for a new session: its refs may have gone with the old one.
			this.session = null;
			return this.load(this.s.positionSec);
		}
		this.retried = false;
		const item = this.current();
		if (item) item.unplayable = true;
		this.failures++;
		this.log.warn("The hub player could not play an item", { item: item?.id });
		if (this.failures >= 3) {
			this.s.state = "error";
			this.s.desired = "paused";
			this.s.reason = "Three items in a row could not be played";
			return this.publish();
		}
		return this.next(false);
	}

	/**
	 * Play, or play on. A spoken item its provider keeps the place of is checked first: listened to
	 * elsewhere since, it plays on from there (ADR-030, the most recent listening wins).
	 */
	async play(check = true): Promise<void> {
		const item = this.current();
		if (!item)
			throw new CommandError("nothing-playing", "Nothing is queued on the hub");
		if (this.checking) return;
		if (check && item.source === "spoken" && this.s.desired !== "playing") {
			const turn = ++this.check;
			this.checking = true;
			let done: (moved: boolean) => void = () => {};
			this.checkDone = new Promise((resolve) => (done = resolve));
			const before = this.s.state;
			this.s.state = "loading";
			this.publish(false);
			const asked = this.s.positionSec;
			const elsewhere = await this.placeElsewhere(item, RESUME_CHECK_MS);
			done(
				!!elsewhere &&
					Math.abs(elsewhere.positionSec - asked) >= ACTION_SAME_SEC,
			);
			// Paused, moved or replaced meanwhile: that decides instead.
			if (turn !== this.check) return;
			this.checking = false;
			this.unchecked = false;
			if (this.current() !== item) {
				if (this.s.state === "loading") this.s.state = before;
				return this.publish(false);
			}
			if (elsewhere) {
				if (elsewhere.syncedSec !== undefined)
					item.syncedSec = elsewhere.syncedSec;
				const out = Math.abs(elsewhere.positionSec - this.s.positionSec);
				if (out >= 0.5) {
					await this.begin(elsewhere.positionSec);
					if (out >= ACTION_SAME_SEC && this.current() === item)
						this.tellCaughtUp("play");
					return;
				}
			}
		}
		let start = this.s.positionSec;
		// Picking up the thread : 5 s earlier after a long pause.
		if (
			item.spoken &&
			this.pausedAt !== null &&
			this.clock.now() - this.pausedAt > REWIND_AFTER_MS
		)
			start = Math.max(0, start - REWIND_SEC);
		return this.begin(start);
	}

	/** Where the item's provider says to play on from; null when it could not be asked. */
	private async placeElsewhere(
		item: HubItem,
		waitMs: number,
	): Promise<SpokenQueries["spoken.resume"]["result"] | null> {
		// It did not answer a moment ago: not held up again for every tap.
		if (this.isSilent(item)) return null;
		const instanceId = splitId(item.id)?.instanceId ?? "";
		let timer: unknown;
		const asking = this.queries.query("spoken.library", "spoken.resume", {
			id: item.id,
			positionSec: this.s.positionSec,
			...(item.syncedSec !== undefined ? { syncedSec: item.syncedSec } : {}),
			...(item.heardAt !== undefined ? { heardAt: item.heardAt } : {}),
		});
		const r = await Promise.race([
			asking,
			new Promise<null>((done) => {
				timer = this.clock.setTimeout(() => done(null), waitMs);
			}),
		]);
		this.clock.clearTimeout(timer);
		if (!r?.ok) {
			this.log.info("Could not check where to resume", { item: item.id });
			this.silent.set(instanceId, this.clock.now());
			// Slow rather than gone: it answers after all, so it can be asked again.
			if (!r)
				void asking.then((late) => {
					if (late.ok) this.silent.delete(instanceId);
				});
			return null;
		}
		this.silent.delete(instanceId);
		return r.result as SpokenQueries["spoken.resume"]["result"];
	}

	/** Something other than the answer decides what happens: stop waiting for it. */
	private endCheck(): boolean {
		if (!this.checking) return false;
		this.check++;
		this.checking = false;
		this.unchecked = true;
		return true;
	}

	/** Play the current item from `start`. */
	private async begin(start: number): Promise<void> {
		const item = this.current();
		if (!item) return;
		this.awaitingPause = false;
		this.pausedAt = null;
		this.s.desired = "playing";
		delete this.s.pauseReason;
		this.onPlaying();
		if (!this.s.src || start !== this.s.positionSec) {
			if (this.s.src?.seek === "range") this.moveTo(start);
			else await this.load(start);
		} else {
			this.s.state = "playing";
			this.publish();
		}
		void this.progress("playing");
	}

	/** Pause for another hub source that started (ADR-022). */
	pauseFor(reason: "other-source"): void {
		this.pause(reason);
	}

	private pause(reason: HubPlayerState["pauseReason"] = "hub"): void {
		if (this.endCheck()) {
			this.s.state = this.s.queue.length ? "paused" : "idle";
			if (reason === "doorbell") this.s.pauseReason = reason;
			return this.publish();
		}
		if (this.s.desired !== "playing") return;
		this.awaitingPause = true;
		const item = this.current();
		if (item) this.trust(item);
		this.s.desired = "paused";
		this.s.pauseReason = reason;
		this.s.state = this.s.queue.length ? "paused" : "idle";
		this.pausedAt = this.clock.now();
		this.publish();
		void this.progress("paused");
	}

	private stop(): void {
		this.endCheck();
		this.awaitingPause = false;
		void this.progress("stopped");
		this.s.desired = "paused";
		this.s.src = null;
		this.s.state = this.s.queue.length ? "paused" : "idle";
		// Its provider keeps a spoken item's place, and so does the hub.
		if (this.current()?.source !== "spoken") this.s.positionSec = 0;
		this.s.muted = false;
		this.pausedAt = null;
		this.publish();
	}

	private seekRange(seconds: number): void {
		this.s.seek = { seconds, seq: ++this.seekSeq };
		this.s.positionSec = seconds;
		this.s.measuredAt = this.clock.now();
		this.publish();
	}

	private async seekTo(seconds: number): Promise<void> {
		const item = this.current();
		if (!item)
			throw new CommandError(
				"nothing-playing",
				"Nothing is playing on the hub",
			);
		const max = item.durationSec ?? seconds;
		const to = Math.min(Math.max(0, seconds), max);
		// A place chosen here, after which Play need not wait for an answer about another.
		if (this.endCheck()) this.s.state = "paused";
		this.unchecked = false;
		item.heardAt = this.clock.now();
		if (this.s.src?.seek === "range") this.moveTo(to);
		else {
			this.s.positionSec = to;
			if (this.s.src) await this.load(to);
		}
		void this.progress(this.s.desired === "playing" ? "playing" : "paused");
	}

	private chapterAt(item: HubItem, at: number): number {
		return (item.chapters ?? []).findIndex(
			(c) => at >= c.startSec && at < c.endSec,
		);
	}

	/**
	 * Go to the chapter or item after the present one (1) or before it (-1), and play it: for
	 * someone who asks for the next or the previous one without looking at the panel. "Previous" is
	 * never the start of the present one, and with none left nothing changes. A paused book counts
	 * from where it was last listened to, on whatever device (ADR-030).
	 */
	async skip(step: 1 | -1): Promise<void> {
		const item = this.current();
		if (!item)
			throw new CommandError(
				"nothing-playing",
				"Nothing is playing on the hub",
			);
		await this.refreshPlace(ACTION_CHECK_MS);
		// Replaced while it waited: the skip was for the other one.
		if (this.current() !== item) return;
		const c = item.spoken ? this.chapterAt(item, this.s.positionSec) : -1;
		const chapter = c >= 0 ? item.chapters?.[c + step] : undefined;
		if (chapter) {
			await this.seekTo(chapter.startSec);
			if (this.s.desired !== "playing") await this.begin(this.s.positionSec);
			return;
		}
		const i = step > 0 ? this.following() : this.preceding();
		if (i < 0)
			throw step > 0
				? new CommandError("no-next", "Nothing comes after this")
				: new CommandError("no-previous", "Nothing came before this");
		await this.playAt(i);
		if (!this.s.src)
			throw new CommandError("unavailable", "That cannot be played now");
	}

	private async next(user: boolean): Promise<void> {
		const item = this.current();
		if (user && item?.spoken && item.chapters?.length) {
			const c = this.chapterAt(item, this.s.positionSec);
			const nextChapter = item.chapters[c + 1];
			if (c >= 0 && nextChapter) return this.seekTo(nextChapter.startSec);
		}
		if (item) void this.progress("ended");
		const i = this.following();
		if (i < 0) {
			this.s.desired = "paused";
			this.s.src = null;
			this.s.state = "paused";
			this.s.positionSec = 0;
			this.s.muted = false;
			return this.publish();
		}
		this.s.index = i;
		this.s.positionSec = 0;
		this.retried = false;
		await this.load(0, true);
	}

	private async previous(): Promise<void> {
		const item = this.current();
		const at = this.s.positionSec;
		if (item?.spoken && item.chapters?.length) {
			const c = this.chapterAt(item, at);
			const chapter = item.chapters[c];
			if (chapter && at - chapter.startSec > 3)
				return this.seekTo(chapter.startSec);
			const before = item.chapters[c - 1];
			if (before) return this.seekTo(before.startSec);
		}
		if (at > 3 || this.s.index === 0) return this.seekTo(0);
		if (item) void this.progress("stopped");
		this.s.index--;
		this.s.positionSec = 0;
		await this.load(0, true);
	}

	/** The renderer's report (UI-only `media.report`). */
	private async report(r: {
		generation: number;
		event: string;
		positionSec: number;
		code?: string;
	}): Promise<void> {
		if (!this.s.src || r.generation !== this.s.src.generation) return;
		const moved = Math.abs(r.positionSec - this.s.positionSec) > 0.5;
		this.s.positionSec = r.positionSec;
		this.s.measuredAt = this.clock.now();
		const heard = this.current();
		if (heard?.source === "spoken" && this.s.desired === "playing")
			heard.heardAt = this.clock.now();
		switch (r.event) {
			case "playing":
				this.failures = 0;
				this.retried = false;
				this.s.state = "playing";
				break;
			case "paused":
				if (this.s.desired === "paused" && !this.checking)
					this.s.state = "paused";
				// Exactly where it paused, so a phone carries on from there.
				if (this.awaitingPause) {
					this.awaitingPause = false;
					if (moved) void this.progress("paused");
				}
				break;
			case "ended": {
				// The next track of a multi-file book carries on in the same session.
				const tracks = this.session?.tracks ?? [];
				const at = tracks.findIndex(
					(t) => t.startSec === (this.s.src?.offsetSec ?? 0),
				);
				const following = at >= 0 ? tracks[at + 1] : undefined;
				if (this.session && following) {
					this.loadTrack(following.startSec);
					return;
				}
				if (this.s.repeat === "one") {
					this.s.positionSec = 0;
					await this.load(0);
					return;
				}
				return this.next(false);
			}
			case "error":
				return this.failed();
		}
		this.publish();
		this.preload();
		const every =
			this.current()?.source === "spoken"
				? SPOKEN_PROGRESS_EVERY_MS
				: PROGRESS_EVERY_MS;
		if (this.clock.now() - this.lastProgressAt >= every)
			void this.progress(this.s.desired === "playing" ? "playing" : "paused");
	}

	/**
	 * `media.progress` to the item's provider, when it asked for it (ADR-030); `spoken.progress`
	 * for a spoken item , which ends its session on `stopped` or `ended`.
	 */
	private async progress(
		state: "playing" | "paused" | "stopped" | "ended",
	): Promise<void> {
		const item = this.current();
		const parts = item ? splitId(item.id) : null;
		if (!item || !parts) return;
		this.lastProgressAt = this.clock.now();
		const position = {
			state,
			positionSec: this.s.positionSec,
			...(item.durationSec ? { durationSec: item.durationSec } : {}),
		};
		if (item.source === "spoken") {
			if (state === "stopped" || state === "ended") this.session = null;
			const r = await this.queries.query("spoken.library", "spoken.progress", {
				id: item.id,
				...position,
			});
			// Not retried: the next report carries the position (ADR-030, Failure).
			if (!r.ok)
				this.log.warn("Spoken progress was not taken", {
					item: item.id,
					code: r.error.code,
				});
			const synced = r.ok
				? (r.result as SpokenQueries["spoken.progress"]["result"]).syncedSec
				: undefined;
			if (synced !== undefined && synced !== item.syncedSec) {
				item.syncedSec = synced;
				this.publish();
			}
			return;
		}
		if (!this.plugins.status(parts.instanceId)?.progress) return;
		this.plugins.notify(parts.instanceId, "media.progress", {
			id: parts.id,
			...position,
		});
	}

	private publish(persist = true): void {
		this.state.set("media.hubPlayer", structuredClone(this.s));
		if (persist)
			this.onChange?.({
				queue: this.s.queue,
				index: this.s.index,
				positionSec: this.s.positionSec,
				repeat: this.s.repeat,
			});
	}
}
