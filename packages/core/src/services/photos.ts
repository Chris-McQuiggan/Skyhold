/**
 * The photo slideshow (docs/plugins/immich.md, "Ambient slideshow" and "Commands"). The core owns
 * each Photos element's deck, order, position, pairing, pause and temporary override, so that
 * `photos.*` commands from the UI or MQTT act on authoritative state and a provider restart does
 * not reset the cycle. Photos themselves come from the `photos` capability (ADR-020); nothing
 * here knows which provider that is.
 *
 * An opened Photos widget can also play a slideshow of what it is browsing (its snapshot's
 * `view: "slideshow"` with a `filter`), keyed by the widget id. It uses the default settings,
 * never changes an element, and is not chosen by commands that name no element.
 *
 * State: `widgets.slideshows.<elementId>` with the slide on screen (assets with media URLs and an
 * arrangement), pause and override flags and the element's settings. It is not mirrored to MQTT,
 * which may learn only that a slideshow is playing, paused or overridden.
 */
import type {
	DeckItem,
	PhotoDetail,
	PhotoFilter,
	PhotoSource,
	PhotoSourceKind,
	PhotosState,
	SourceSelector,
} from "@skyhold/sdk";
import type { Clock } from "../clock";
import {
	CommandError,
	type CallContext,
	type CommandRegistry,
} from "../commands/registry";
import type { Logger } from "../log";
import type { CapabilityStore } from "../plugins/capability-store";
import type { QueryService } from "../plugins/queries";
import type { JsonSchema } from "../schema";
import type { StateTree } from "../state";
import type { WidgetService } from "../widgets/service";

export interface SlideshowSettings {
	sources: SourceSelector[];
	order: "shuffle" | "newest" | "oldest";
	intervalSec: number;
	pair: boolean;
	caption: boolean;
	motion: boolean;
	videos: boolean;
	pauseWhenDimmed: boolean;
}

export const DEFAULT_SLIDESHOW: SlideshowSettings = {
	sources: [{ kind: "favourites" }],
	order: "shuffle",
	intervalSec: 30,
	pair: true,
	caption: true,
	motion: true,
	videos: false,
	pauseWhenDimmed: true,
};

export interface Slide {
	/** One photo, or two side by side (`row`) or stacked (`column`). */
	arrangement: "single" | "row" | "column";
	items: PhotoDetail[];
	/** When the slide appeared (epoch ms). */
	shownAt: number;
}

export interface SlideshowState {
	slide: Slide | null;
	paused: boolean;
	/** Why it is paused: a person (`user`), or the display dimming (`dimmed`). */
	pausedBy?: "user" | "dimmed";
	override?: { label: string; until: number };
	deckSize: number;
	truncated: boolean;
	/** Set when the deck could not be loaded or is empty. */
	problem?: "no-provider" | "unavailable" | "empty";
	settings: SlideshowSettings;
}

export interface PhotosDocument {
	settings: Record<string, SlideshowSettings>;
}

const DECK_REFRESH_MS = 60 * 60_000;
const OVERRIDE_DEFAULT_MIN = 60;
const OVERRIDE_MAX_MIN = 24 * 60;
const MAX_VIDEO_MS = 60_000;
const PAIR_LOOKAHEAD = 20;
const DAY_MS = 24 * 60 * 60_000;
const HISTORY = 50;
/** Photos lately shown, which the provider keeps cached, to carry on with while it is away. */
const SHOWN = 100;

interface Runtime {
	deck: DeckItem[];
	position: number;
	/** Positions where earlier slides started, for `photos.previous`. */
	history: number[];
	/**
	 * Ids of photos lately shown, newest last. While the provider cannot be reached the slideshow
	 * goes round these, which the provider has cached (docs/plugins/immich.md, Errors).
	 */
	shown: string[];
	/** The next of `shown` to go back to, while going round them. */
	replay: number;
	/** Going round `shown` because the deck cannot be read. */
	replaying: boolean;
	timer: unknown;
	loadedAt: number;
	override: { filter: PhotoFilter; label: string; until: number } | null;
	generation: number;
	/** The element is in the layout on screen. */
	active: boolean;
	/** Set for an opened widget's slideshow: what it shows, and that filter as a key. */
	widget?: { filter: PhotoFilter; key: string };
	state: SlideshowState;
}

const elementArg: JsonSchema = {
	type: "object",
	additionalProperties: false,
	properties: { element: { type: "string", minLength: 1, maxLength: 128 } },
};

/** Lower-case without accents, for matching names (docs/plugins/immich.md, Commands). */
export const fold = (s: string) =>
	s
		.normalize("NFD")
		.replace(/\p{Diacritic}/gu, "")
		.toLocaleLowerCase()
		.trim();

function shuffle<T>(list: T[], random: () => number): T[] {
	const a = [...list];
	for (let i = a.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		[a[i], a[j]] = [a[j]!, a[i]!];
	}
	return a;
}

export class PhotosService {
	private readonly runtimes = new Map<string, Runtime>();
	private settings: Record<string, SlideshowSettings> = {};
	private onChange: ((doc: PhotosDocument) => void) | null = null;
	private random: () => number = Math.random;

	constructor(
		private readonly state: StateTree,
		private readonly clock: Clock,
		private readonly widgets: WidgetService,
		private readonly capabilities: CapabilityStore,
		private readonly queries: QueryService,
		private readonly log: Logger,
	) {
		for (const path of ["widgets.instances", "plugins.providers"])
			this.state.subscribe(path, () => this.sync(), { immediate: false });
		this.state.subscribe("presence.idle", () => this.followDimming(), {
			immediate: false,
		});
	}

	setRandom(random: () => number): void {
		this.random = random;
	}

	setPersistence(onChange: (doc: PhotosDocument) => void): void {
		this.onChange = onChange;
	}

	restore(doc: PhotosDocument): void {
		for (const [id, s] of Object.entries(doc.settings ?? {}))
			this.settings[id] = { ...DEFAULT_SLIDESHOW, ...s };
	}

	start(): void {
		this.sync();
	}

	dispose(): void {
		for (const r of this.runtimes.values()) this.clock.clearTimeout(r.timer);
		this.runtimes.clear();
	}

	/**
	 * Start slideshows for Photos elements in the layout, and for opened Photos widgets showing
	 * one, and stop the others.
	 */
	private sync(): void {
		const instances = this.state.get("widgets.instances") ?? {};
		const providers = this.state.get("plugins.providers") ?? {};
		const provided = (providers.photos?.length ?? 0) > 0;
		const elements = Object.values(instances).filter(
			(w) => w.type === "photos" && w.element,
		);
		const shows = new Map<string, PhotoFilter>();
		for (const w of Object.values(instances)) {
			const snap = w.snapshot as
				{ view?: string; filter?: PhotoFilter } | undefined;
			if (
				w.type === "photos" &&
				!w.element &&
				w.status === "open" &&
				snap?.view === "slideshow"
			)
				shows.set(w.id, snap.filter ?? {});
		}
		const exists = new Set([...elements.map((w) => w.id), ...shows.keys()]);
		const open = new Set([
			...elements
				.filter((w) => w.status === "open" && !this.widgets.covered(w.id))
				.map((w) => w.id),
			...shows.keys(),
		]);
		for (const [id, r] of this.runtimes) {
			if (!exists.has(id)) {
				// The element was removed from its layout, or the widget stopped its slideshow.
				this.clock.clearTimeout(r.timer);
				this.runtimes.delete(id);
				this.state.set(`widgets.slideshows.${id}`, undefined);
			} else if (!open.has(id) && r.active) {
				// Its layout is not showing, or an app covers it: stop, keeping the deck and position.
				r.active = false;
				this.schedule(id, null);
			}
		}
		for (const id of open) {
			const r = this.runtimes.get(id);
			const filter = shows.get(id);
			const widget = filter
				? { filter, key: JSON.stringify(filter) }
				: undefined;
			if (!r) {
				this.runtimes.set(id, {
					deck: [],
					position: 0,
					history: [],
					shown: [],
					replay: 0,
					replaying: false,
					timer: null,
					loadedAt: 0,
					override: null,
					generation: 0,
					active: true,
					...(widget ? { widget } : {}),
					state: {
						slide: null,
						paused: false,
						deckSize: 0,
						truncated: false,
						settings: this.settingsOf(id),
					},
				});
				void this.reload(id);
			} else if (widget && widget.key !== r.widget?.key) {
				// The widget now shows something else.
				r.widget = widget;
				r.state.slide = null;
				void this.reload(id);
			} else if (!r.active) {
				// Back in view (the return to the ambient view): a person's pause ends here.
				r.active = true;
				if (r.state.pausedBy === "user")
					this.patch(id, { paused: false, pausedBy: undefined });
				if (r.deck.length) void this.show(id);
				else void this.reload(id);
			} else if (provided && r.state.problem === "no-provider")
				void this.reload(id);
		}
	}

	private settingsOf(id: string): SlideshowSettings {
		return this.settings[id] ?? DEFAULT_SLIDESHOW;
	}

	private publish(id: string): void {
		const r = this.runtimes.get(id);
		if (r) this.state.set(`widgets.slideshows.${id}`, r.state);
	}

	private patch(id: string, patch: Partial<SlideshowState>): void {
		const r = this.runtimes.get(id);
		if (!r) return;
		r.state = { ...r.state, ...patch };
		for (const k of Object.keys(patch) as Array<keyof SlideshowState>)
			if (patch[k] === undefined) delete r.state[k];
		this.publish(id);
	}

	// ---- Deck -------------------------------------------------------------------------------

	private filterFor(id: string, r: Runtime): PhotoFilter {
		if (r.override) return r.override.filter;
		const s = this.settingsOf(id);
		if (r.widget)
			return { ...r.widget.filter, ...(s.videos ? {} : { kinds: ["image"] }) };
		return {
			sources: s.sources.length ? s.sources : DEFAULT_SLIDESHOW.sources,
			...(s.videos ? {} : { kinds: ["image" as const] }),
		};
	}

	/** Load the deck again, keeping the position where the same photos remain. */
	private async reload(id: string): Promise<void> {
		const r = this.runtimes.get(id);
		if (!r) return;
		const generation = ++r.generation;
		const outcome = await this.queries.query("photos", "photos.deck", {
			filter: this.filterFor(id, r),
		});
		if (this.runtimes.get(id) !== r || r.generation !== generation) return;
		if (!outcome.ok) {
			const problem =
				outcome.error.code === "no-provider" ? "no-provider" : "unavailable";
			this.patch(id, { problem });
			// Keep showing what is there; try again later.
			this.schedule(id, problem === "no-provider" ? null : 60_000, true);
			return;
		}
		const { items, truncated } = outcome.result as {
			items: DeckItem[];
			truncated: boolean;
		};
		const settings = this.settingsOf(id);
		const usable = items.filter((i) => settings.videos || i.kind === "image");
		const current = r.deck[r.position]?.id;
		let keep: number;
		if (settings.order === "shuffle" && r.deck.length) {
			this.carryOn(r, usable);
			keep = current
				? r.deck.findIndex((d, i) => i >= r.position && d.id === current)
				: -1;
		} else {
			r.deck = this.order(usable, settings.order);
			keep = current ? r.deck.findIndex((d) => d.id === current) : -1;
			r.position = keep >= 0 ? keep : 0;
		}
		r.loadedAt = this.clock.now();
		r.history = [];
		if (r.deck.length === 0) {
			this.patch(id, {
				deckSize: 0,
				truncated,
				problem: "empty",
				slide: null,
			});
			this.schedule(id, 5 * 60_000, true);
			return;
		}
		this.patch(id, { deckSize: r.deck.length, truncated, problem: undefined });
		if (!r.state.slide || keep < 0) await this.show(id);
		else this.schedule(id);
	}

	/**
	 * Take a reloaded shuffled deck into the cycle under way, so that no photo repeats until the
	 * whole deck has been shown: photos gone from the deck leave it, the order of the rest is kept,
	 * and new photos go at random places among those not shown yet.
	 */
	private carryOn(r: Runtime, items: DeckItem[]): void {
		const latest = new Map(items.map((d) => [d.id, d]));
		const known = new Set(r.deck.map((d) => d.id));
		const still = (list: DeckItem[]) =>
			list.flatMap((d) => {
				const now = latest.get(d.id);
				return now ? [now] : [];
			});
		const shown = still(r.deck.slice(0, r.position));
		const ahead = still(r.deck.slice(r.position));
		for (const d of items) {
			if (known.has(d.id)) continue;
			ahead.splice(Math.floor(this.random() * (ahead.length + 1)), 0, d);
		}
		r.deck = [...shown, ...ahead];
		r.position = shown.length;
	}

	private order(
		items: DeckItem[],
		order: SlideshowSettings["order"],
	): DeckItem[] {
		if (order === "shuffle") return shuffle(items, this.random);
		const sorted = [...items].sort((a, b) =>
			a.takenAt.localeCompare(b.takenAt),
		);
		return order === "newest" ? sorted.reverse() : sorted;
	}

	// ---- Slides -----------------------------------------------------------------------------

	private shape(id: string): "landscape" | "portrait" | "square" {
		const layout = this.state.get("layout.resolved");
		for (const band of layout?.bands ?? [])
			for (const slot of band.slots)
				if (slot.widgetId === id) {
					// Elements' shapes come from their band geometry (design 8).
					const w = slot.width * (layout?.canvasWidthPx ?? 1080);
					const h = band.heightPx;
					return w > h * 1.15
						? "landscape"
						: h > w * 1.15
							? "portrait"
							: "square";
				}
		return "landscape";
	}

	/** The pair partner for the item at `position`, moved next to it in the deck. */
	private partner(
		r: Runtime,
		position: number,
		want: "portrait" | "landscape",
	): number | null {
		const first = r.deck[position]!;
		const matches = (d: DeckItem) =>
			d.kind === "image" &&
			(want === "portrait"
				? d.height > d.width * 1.1
				: d.width > d.height * 1.1);
		const end = Math.min(r.deck.length, position + 1 + PAIR_LOOKAHEAD);
		const t0 = Date.parse(first.takenAt);
		let candidate: number | null = null;
		for (let i = position + 1; i < end; i++) {
			const d = r.deck[i]!;
			if (!matches(d)) continue;
			const sameEvent =
				Number.isFinite(t0) && Math.abs(Date.parse(d.takenAt) - t0) <= DAY_MS;
			if (sameEvent) return this.bring(r, i, position + 1);
			candidate ??= i;
		}
		return candidate === null ? null : this.bring(r, candidate, position + 1);
	}

	private bring(r: Runtime, from: number, to: number): number {
		if (from !== to) {
			const [item] = r.deck.splice(from, 1);
			r.deck.splice(to, 0, item!);
		}
		return to;
	}

	/** Show the slide starting at the current position. */
	private async show(
		id: string,
		attempts = 0,
		runStart?: number,
	): Promise<void> {
		const r = this.runtimes.get(id);
		if (!r || r.deck.length === 0) return;
		runStart ??= r.position;
		if (r.position >= r.deck.length) {
			// The whole deck has been shown: reshuffle for the next cycle.
			r.position = 0;
			const s = this.settingsOf(id);
			if (s.order === "shuffle") r.deck = shuffle(r.deck, this.random);
		}
		const generation = r.generation;
		const settings = this.settingsOf(id);
		const first = r.deck[r.position]!;
		const shape = this.shape(id);
		let arrangement: Slide["arrangement"] = "single";
		let second: number | null = null;
		if (settings.pair && first.kind === "image") {
			const portrait = first.height > first.width * 1.1;
			const landscape = first.width > first.height * 1.1;
			if (shape === "landscape" && portrait) {
				second = this.partner(r, r.position, "portrait");
				if (second !== null) arrangement = "row";
			} else if (shape === "portrait" && landscape) {
				second = this.partner(r, r.position, "landscape");
				if (second !== null) arrangement = "column";
			}
		}
		const ids = [first.id, ...(second !== null ? [r.deck[second]!.id] : [])];
		// Claim the slide's place before waiting, so quick taps step through in order.
		const start = r.position;
		r.position += ids.length;
		const details = await Promise.all(
			ids.map((assetId) =>
				this.queries.query("photos", "photos.get", { id: assetId }),
			),
		);
		if (this.runtimes.get(id) !== r || r.generation !== generation) return;
		const items = details
			.filter((d) => d.ok)
			.map((d) => (d as { result: PhotoDetail }).result)
			.filter((d) => d.kind === "image" || (d.durationMs ?? 0) <= MAX_VIDEO_MS);
		if (items.length === 0) {
			// Skip what cannot be shown. While going round shown photos, try the deck once a step.
			if (attempts < (r.replaying ? 0 : 5))
				return this.show(id, attempts + 1, runStart);
			// The deck cannot be read: carry on with photos already shown, which the provider has
			// cached, and pick the deck up where it stopped once it can be read again.
			r.position = runStart;
			if (await this.replayShown(id, r, generation)) return;
			if (this.runtimes.get(id) !== r || r.generation !== generation) return;
			this.patch(id, { problem: "unavailable" });
			this.schedule(id, 60_000, true);
			return;
		}
		r.replaying = false;
		r.shown = [
			...r.shown.filter((s) => !ids.includes(s)),
			...items.map((i) => i.id),
		].slice(-SHOWN);
		r.history = [...r.history, start].slice(-HISTORY);
		this.patch(id, {
			slide: {
				arrangement: items.length === 2 ? arrangement : "single",
				items,
				shownAt: this.clock.now(),
			},
			problem: undefined,
		});
		// Warm the next photo's detail and image ahead of time (the provider caches it).
		const next = r.deck[r.position];
		if (next) void this.queries.query("photos", "photos.get", { id: next.id });
		this.schedule(id);
	}

	/** Show the next photo already shown, for a provider that cannot be reached. */
	private async replayShown(
		id: string,
		r: Runtime,
		generation: number,
	): Promise<boolean> {
		for (let tries = 0; tries < Math.min(r.shown.length, 5); tries++) {
			r.replay = (r.replay + 1) % r.shown.length;
			const assetId = r.shown[r.replay]!;
			const d = await this.queries.query("photos", "photos.get", {
				id: assetId,
			});
			if (this.runtimes.get(id) !== r || r.generation !== generation)
				return true;
			if (!d.ok) continue;
			const item = (d as { result: PhotoDetail }).result;
			if (item.kind !== "image") continue;
			r.replaying = true;
			this.patch(id, {
				slide: {
					arrangement: "single",
					items: [item],
					shownAt: this.clock.now(),
				},
				problem: undefined,
			});
			this.schedule(id);
			return true;
		}
		return false;
	}

	/** Arm the next step. `retry` reloads the deck instead of advancing. */
	private schedule(id: string, delayMs?: number | null, retry = false): void {
		const r = this.runtimes.get(id);
		if (!r) return;
		this.clock.clearTimeout(r.timer);
		r.timer = null;
		if (delayMs === null || !r.active) return;
		if (r.state.paused && !retry) return;
		const delay = delayMs ?? this.settingsOf(id).intervalSec * 1000;
		r.timer = this.clock.setTimeout(() => {
			r.timer = null;
			if (r.override && r.override.until <= this.clock.now()) {
				r.override = null;
				this.patch(id, { override: undefined });
				void this.reload(id);
				return;
			}
			if (retry || this.clock.now() - r.loadedAt > DECK_REFRESH_MS)
				void this.reload(id);
			else void this.show(id);
		}, delay);
	}

	private followDimming(): void {
		const idle = this.state.get("presence.idle");
		const dim = !!idle?.dimmed || !!idle?.asleep;
		for (const [id, r] of this.runtimes) {
			if (!this.settingsOf(id).pauseWhenDimmed) continue;
			if (dim && !r.state.paused) {
				this.patch(id, { paused: true, pausedBy: "dimmed" });
				this.schedule(id, null);
			} else if (!dim && r.state.pausedBy === "dimmed") {
				this.patch(id, { paused: false, pausedBy: undefined });
				this.schedule(id);
			}
		}
	}

	// ---- Commands ---------------------------------------------------------------------------

	private element(args: { element?: string }): string {
		if (args.element) {
			if (!this.runtimes.has(args.element))
				throw new CommandError("unknown-element", "No such Photos element");
			return args.element;
		}
		const [first] = this.orderedElements();
		if (!first)
			throw new CommandError("no-slideshow", "No Photos element is showing");
		return first;
	}

	/** Photos elements in layout order (top first). */
	private orderedElements(): string[] {
		const layout = this.state.get("layout.resolved");
		const ids: string[] = [];
		const isElement = (id: string) => {
			const r = this.runtimes.get(id);
			return !!r && !r.widget;
		};
		for (const band of layout?.bands ?? [])
			for (const slot of band.slots)
				if (slot.widgetId && isElement(slot.widgetId)) ids.push(slot.widgetId);
		for (const id of this.runtimes.keys())
			if (isElement(id) && !ids.includes(id)) ids.push(id);
		return ids;
	}

	next(element?: string): void {
		const id = this.element({ element });
		void this.show(id);
	}

	previous(element?: string): void {
		const id = this.element({ element });
		const r = this.runtimes.get(id)!;
		// The slide on screen started at the last history entry; go to the one before it.
		r.history.pop();
		const back = r.history.pop();
		r.position = back ?? Math.max(0, r.position - 2);
		void this.show(id);
	}

	pause(element?: string): void {
		const id = this.element({ element });
		this.patch(id, { paused: true, pausedBy: "user" });
		this.schedule(id, null);
	}

	resume(element?: string): void {
		const id = this.element({ element });
		this.patch(id, { paused: false, pausedBy: undefined });
		this.schedule(id);
	}

	private sources(): PhotoSource[] {
		const id = this.capabilities.selectedProvider("photos");
		const data = id
			? (this.capabilities.entry("photos", id)?.data as PhotosState | undefined)
			: undefined;
		return data?.sources ?? [];
	}

	/** A source by name, accent- and case-insensitively; fails listing candidates. */
	private findSource(kind: PhotoSourceKind, name: string): PhotoSource {
		const wanted = fold(name);
		const all = this.sources().filter((s) => s.kind === kind);
		const exact = all.filter((s) => fold(s.name) === wanted);
		if (exact.length === 1) return exact[0]!;
		const partial = exact.length
			? exact
			: all.filter((s) => fold(s.name).includes(wanted));
		if (partial.length === 1) return partial[0]!;
		if (partial.length === 0)
			throw new CommandError("not-found", `No ${kind} called "${name}"`);
		throw new CommandError(
			"ambiguous",
			`Several match: ${partial
				.slice(0, 5)
				.map((s) => s.name)
				.join(", ")}`,
		);
	}

	async showSource(
		args: ShowArgs,
		ctx: CallContext,
	): Promise<{ widgetId?: string; element?: string }> {
		const { filter, label, source } = await this.resolveShow(args);
		if (args.target === "widget") {
			const opened = this.widgets.open({ type: "photos", fresh: true }, ctx);
			this.widgets.setSnapshot(opened.widgetId, {
				view: "list",
				filter,
				title: label,
				...(source ? { source } : {}),
			});
			return { widgetId: opened.widgetId };
		}
		const id = this.element({ element: args.element });
		const minutes = Math.min(
			args.minutes ?? OVERRIDE_DEFAULT_MIN,
			OVERRIDE_MAX_MIN,
		);
		const r = this.runtimes.get(id)!;
		const until = this.clock.now() + minutes * 60_000;
		r.override = { filter, label, until };
		this.patch(id, { override: { label, until } });
		r.state.slide = null;
		await this.reload(id);
		return { element: id };
	}

	private async resolveShow(
		args: ShowArgs,
	): Promise<{ filter: PhotoFilter; label: string; source?: SourceSelector }> {
		const kinds: Array<[keyof ShowArgs, PhotoSourceKind]> = [
			["person", "person"],
			["album", "album"],
			["tag", "tag"],
		];
		const given = (
			["person", "album", "tag", "place", "source"] as const
		).filter((k) => args[k] !== undefined);
		if (given.length !== 1)
			throw new CommandError(
				"invalid-args",
				"Give one of person, album, tag, place or source",
			);
		for (const [key, kind] of kinds)
			if (typeof args[key] === "string") {
				const s = this.findSource(kind, args[key]);
				const source: SourceSelector = { kind, id: s.id };
				return { filter: { sources: [source] }, label: s.name, source };
			}
		if (args.source) {
			const { kind, id } = args.source;
			const known = this.sources().find(
				(s) => s.kind === kind && (id === undefined || s.id === id),
			);
			if (!known && kind !== "favourites" && kind !== "memories")
				throw new CommandError("not-found", "No such source");
			const source: SourceSelector = { kind, ...(id ? { id } : {}) };
			return {
				filter: { sources: [source] },
				label: known?.name ?? kind,
				source,
			};
		}
		// A place: matched against the provider's place list.
		const outcome = await this.queries.query("photos", "photos.places", {});
		if (!outcome.ok)
			throw new CommandError("unavailable", "Places cannot be read right now");
		const places = (
			outcome.result as {
				places: Array<{ country: string; region?: string; city?: string }>;
			}
		).places;
		const wanted = fold(args.place!);
		const names = (p: (typeof places)[number]) =>
			[p.city, p.region, p.country].filter((x): x is string => !!x);
		const hits = places.filter((p) => names(p).some((n) => fold(n) === wanted));
		if (hits.length === 0)
			throw new CommandError("not-found", `No place called "${args.place}"`);
		const p = hits[0]!;
		const level =
			p.city && fold(p.city) === wanted
				? { city: p.city, country: p.country }
				: p.region && fold(p.region) === wanted
					? { region: p.region, country: p.country }
					: { country: p.country };
		return { filter: { place: level }, label: args.place! };
	}

	restoreOverride(element?: string): void {
		const id = this.element({ element });
		const r = this.runtimes.get(id)!;
		if (!r.override) return;
		r.override = null;
		this.patch(id, { override: undefined });
		void this.reload(id);
	}

	/** An element's settings, also while its layout is not showing (it applies when shown). */
	configure(element: string, patch: Partial<SlideshowSettings>): void {
		if (!this.widgets.elementIds("photos").includes(element))
			throw new CommandError("unknown-element", "No such Photos element");
		const next = { ...this.settingsOf(element), ...patch };
		next.intervalSec = Math.min(600, Math.max(10, next.intervalSec));
		this.settings[element] = next;
		this.onChange?.({ settings: this.settings });
		const r = this.runtimes.get(element);
		if (!r) return;
		this.patch(element, { settings: next });
		// Shown again when its layout returns; until then the deck reloads with the new sources.
		void this.reload(element);
	}

	registerCommands(registry: CommandRegistry): void {
		const simple: Array<[string, (element?: string) => void]> = [
			["photos.next", (e) => this.next(e)],
			["photos.previous", (e) => this.previous(e)],
			["photos.pause", (e) => this.pause(e)],
			["photos.resume", (e) => this.resume(e)],
			["photos.restore", (e) => this.restoreOverride(e)],
		];
		for (const [commandId, fn] of simple)
			registry.register<{ element?: string }, void>({
				commandId,
				exposure: ["ui", "mqtt"],
				args: elementArg,
				handler: ({ element }) => fn(element),
			});
		const name = { type: "string", minLength: 1, maxLength: 200 } as const;
		registry.register<ShowArgs, { widgetId?: string; element?: string }>({
			commandId: "photos.show",
			exposure: ["ui", "mqtt"],
			args: {
				type: "object",
				additionalProperties: false,
				properties: {
					person: name,
					album: name,
					tag: name,
					place: name,
					source: {
						type: "object",
						additionalProperties: false,
						required: ["kind"],
						properties: {
							kind: {
								type: "string",
								enum: [
									"album",
									"folder",
									"person",
									"tag",
									"favourites",
									"memories",
								],
							},
							id: { type: "string", minLength: 1, maxLength: 1000 },
						},
					},
					target: { type: "string", enum: ["slideshow", "widget"] },
					minutes: { type: "integer", minimum: 1, maximum: OVERRIDE_MAX_MIN },
					element: { type: "string", minLength: 1, maxLength: 128 },
				},
			},
			handler: (args, ctx) => this.showSource(args, ctx),
		});
		registry.register<
			{ element: string; settings: Partial<SlideshowSettings> },
			void
		>({
			commandId: "photos.configure",
			// Not in the v1 table: UI-only, like other settings.
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["element", "settings"],
				properties: {
					element: { type: "string", minLength: 1, maxLength: 128 },
					settings: {
						type: "object",
						additionalProperties: false,
						properties: {
							sources: {
								type: "array",
								maxItems: 50,
								items: {
									type: "object",
									additionalProperties: false,
									required: ["kind"],
									properties: {
										kind: {
											type: "string",
											enum: [
												"album",
												"folder",
												"person",
												"tag",
												"favourites",
												"memories",
											],
										},
										id: { type: "string", minLength: 1, maxLength: 1000 },
										recursive: { type: "boolean" },
									},
								},
							},
							order: { type: "string", enum: ["shuffle", "newest", "oldest"] },
							intervalSec: { type: "integer", minimum: 10, maximum: 600 },
							pair: { type: "boolean" },
							caption: { type: "boolean" },
							motion: { type: "boolean" },
							videos: { type: "boolean" },
							pauseWhenDimmed: { type: "boolean" },
						},
					},
				},
			},
			handler: ({ element, settings }) => this.configure(element, settings),
		});
	}
}

export interface ShowArgs {
	person?: string;
	album?: string;
	tag?: string;
	place?: string;
	source?: { kind: PhotoSourceKind; id?: string };
	target?: "slideshow" | "widget";
	minutes?: number;
	element?: string;
}
