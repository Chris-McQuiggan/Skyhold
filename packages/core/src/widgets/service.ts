/**
 * Widget and layout service: placement, open/close/replace, resume, hold, Expand and edit mode
 * (design 4.2, 8.1, 8.2, ADR-015). Owns the `layout` and `widgets` state roots.
 */

import type { Clock } from "../clock";
import {
	CommandError,
	type CallContext,
	type CommandRegistry,
} from "../commands/registry";
import type { EventBus } from "../events";
import { APP_STATUS_BAND, resolveLayout } from "../layout/resolve";
import {
	AMBIENT_TEMPLATE_ID,
	DEFAULT_TEMPLATES,
	elementId,
	elementIdsOf,
} from "../layout/templates";
import {
	OPENABLE_ZONES,
	ZONES,
	type BandTarget,
	type CurrentBand,
	type CurrentLayout,
	type CurrentSlot,
	type ElementOptions,
	type LayoutTemplate,
	type OpenableZone,
	type Target,
	type TemplateBand,
	type Zone,
	type ZoneSpans,
} from "../layout/types";
import {
	applySplits,
	canvasFor,
	type CanvasSize,
	customZones,
	effectiveZones,
	mountingFor,
	type RecordedMounting,
	SHARED_MIN_ABOVE_DOCK_PX,
	type Mounting,
	type ReachZones,
} from "../layout/zones";
import type { Logger } from "../log";
import type { StateTree } from "../state";
import {
	BUILTIN_WIDGET_TYPES,
	WEB_TYPE_PREFIX,
	invalidElementOption,
	commutePages,
	COMMUTE_PAGES,
	resolveElementOptions,
	type WidgetType,
} from "./catalog";
import { registerWidgetCommands } from "./commands";
import {
	typeCapabilities,
	type ConfiguredWidget,
	type ConfiguredWidgets,
} from "./configured";
import {
	layoutDefaultView,
	requireShipped,
	withBoundaries,
} from "./layout-defaults";
import {
	DEFAULT_LAYOUT_SETTINGS,
	MAX_SLOTS_PER_BAND,
	TYPE_ARGS,
	type EditState,
	type InsertArgs,
	type LayoutDefault,
	type LayoutDefaultView,
	type LayoutSettings,
	type OpenArgs,
	type Opening,
	type OpenResolver,
	type OpenResult,
	type SearchOffer,
	type ResumeSnapshot,
	type WidgetInstance,
	type WidgetsDocument,
} from "./model";
import { misfits, scrolls, slotInfo, type Misfit } from "./zone-fit";

const SWEEP_MS = 60_000;

/** The band of an app opened over an ambient layout (ADR-015). */
const appBandId = (zone: OpenableZone) => `app-${zone}`;

/** What moves with a slot's content when two slots swap. */
const pickContent = (slot: CurrentSlot) => ({
	widgetId: slot.widgetId,
	element: slot.element,
	scroll: slot.scroll,
	options: slot.options,
});

export class WidgetService {
	private types = new Map<string, WidgetType>();
	private templates = new Map<string, LayoutTemplate>();
	/** The administrator's defaults, by layout id; else Reset to default uses the shipped layout. */
	private defaults = new Map<string, LayoutDefault>();
	private current!: CurrentLayout;
	private instances = new Map<string, WidgetInstance>();
	private editing: EditState | null = null;
	/** What an automatic return to the ambient view replaced, for the Resume chip (design 4.7). */
	private resumeSnapshot: ResumeSnapshot | null = null;
	private editTimer: unknown = null;
	private sweepTimer: unknown = null;
	private settings: LayoutSettings;
	/** The logical canvas: from the display's shape once the renderer reports it (design 7.1). */
	private canvas: CanvasSize;
	/** The layout before the last removal or reset in edit mode, for undo (ADR-024). */
	private undoLayout: CurrentLayout | null = null;
	private counter = 0;
	private onChange: ((doc: WidgetsDocument) => void) | null = null;

	constructor(
		private readonly state: StateTree,
		private readonly events: EventBus,
		private readonly clock: Clock,
		private readonly log: Logger,
		settings: Partial<LayoutSettings> = {},
	) {
		this.settings = { ...DEFAULT_LAYOUT_SETTINGS, ...settings };
		this.canvas = {
			widthPx: this.settings.mounting.canvasWidthPx,
			heightPx: this.settings.mounting.canvasHeightPx,
		};
		for (const t of BUILTIN_WIDGET_TYPES) this.types.set(t.type, t);
		for (const t of DEFAULT_TEMPLATES)
			this.templates.set(t.id, structuredClone(t));
		this.current = this.instantiate(this.template(AMBIENT_TEMPLATE_ID));
		for (const path of [
			"plugins.providers",
			"presence.satellite",
			"plugins.instances",
			"timers.items",
			"media.session",
			"media.nowPlaying",
			"settings.core",
		])
			this.state.subscribe(path, () => this.publish(false), {
				immediate: false,
			});
		this.publish(false);
	}

	/** Restore a persisted document. Invalid references are dropped rather than trusted. */
	restore(doc: WidgetsDocument): void {
		for (const t of doc.templates) this.templates.set(t.id, structuredClone(t));
		this.defaults.clear();
		for (const [id, d] of Object.entries(doc.defaults ?? {}))
			if (
				this.templates.has(id) &&
				d?.template?.id === id &&
				Array.isArray(d.template.bands)
			)
				this.defaults.set(id, structuredClone(d));
		this.instances = new Map(
			Object.values(doc.instances)
				// Web widget types arrive when their plugin starts, after this (ADR-033).
				.filter(
					(w) => this.types.has(w.type) || w.type.startsWith(WEB_TYPE_PREFIX),
				)
				.map((w) => [w.id, structuredClone(w)]),
		);
		const current = structuredClone(doc.current);
		for (const band of current.bands)
			for (const slot of band.slots) {
				const w = slot.widgetId ? this.instances.get(slot.widgetId) : undefined;
				if (slot.widgetId && !w) slot.widgetId = null;
				// An element whose type has returned (for example its plugin was reinstalled).
				if (!slot.widgetId && slot.element && this.types.has(slot.element))
					slot.widgetId = this.ensureElement(
						current.templateId,
						band.id,
						slot.id,
						slot.element,
					);
			}
		this.current = current;
		this.dropEmptyAppBands();
		// Anything not placed is kept or gone.
		const placed = new Set(this.placedIds());
		for (const w of this.instances.values()) {
			if (w.status === "open" && !placed.has(w.id)) this.retire(w.id);
		}
		this.sweep();
		this.publish(false);
	}

	/** Called after every persisted change (debounced by the caller). */
	setPersistence(onChange: (doc: WidgetsDocument) => void): void {
		this.onChange = onChange;
	}

	document(): WidgetsDocument {
		return {
			templates: [...this.templates.values()],
			current: this.current,
			instances: Object.fromEntries(this.instances),
			...(this.defaults.size
				? { defaults: Object.fromEntries(this.defaults) }
				: {}),
		};
	}

	updateSettings(patch: Partial<LayoutSettings>): void {
		this.settings = { ...this.settings, ...patch };
		this.publish(false);
	}

	start(): void {
		this.sweepTimer = this.clock.setTimeout(() => this.sweepLoop(), SWEEP_MS);
	}

	dispose(): void {
		this.clock.clearTimeout(this.sweepTimer);
		this.clock.clearTimeout(this.editTimer);
	}

	// ---- Commands ---------------------------------------------------------------------------

	registerCommands(registry: CommandRegistry): void {
		registerWidgetCommands(registry, this);
	}

	// ---- Queries ----------------------------------------------------------------------------

	widgetType(type: string): WidgetType | undefined {
		return this.types.get(type);
	}

	/** Every widget type: the built-in ones, then those plugins declare. */
	typeList(): WidgetType[] {
		return [...this.types.values()];
	}

	/**
	 * Replace the types plugin instances declare (T3 web widgets, ADR-033). Built-in types never
	 * change. Widgets of a type that has gone stay until they close or expire.
	 */
	setPluginTypes(types: readonly WidgetType[]): boolean {
		const builtin = new Set(BUILTIN_WIDGET_TYPES.map((t) => t.type));
		const next = new Map([...this.types].filter(([id]) => builtin.has(id)));
		for (const t of types) if (!builtin.has(t.type)) next.set(t.type, t);
		const same =
			next.size === this.types.size &&
			[...next].every(
				([id, t]) => JSON.stringify(this.types.get(id)) === JSON.stringify(t),
			);
		if (same) return false;
		this.types = next;
		this.publish(false);
		return true;
	}

	instance(id: string): WidgetInstance | undefined {
		return this.instances.get(id);
	}

	currentLayout(): CurrentLayout {
		return this.current;
	}

	/** Tap-to-target destinations for the current layout (design 4.2 Placement). */
	targets(): Target[] {
		if (this.opensOverLayout()) return this.zoneTargets();
		const resolved = this.resolve();
		const grownShared = resolved.bands.find(
			(b) => b.zone === "shared" && b.grown,
		);
		const targets: Target[] = [];
		for (const band of this.current.bands) {
			if (band.target === "none" || band.zone === "stretch") continue;
			const zone = band.zone;
			const replaces = band.slots
				.map((s) => s.widgetId)
				.filter((id): id is string => id !== null);
			const shrinks =
				zone === "adult" && replaces.length === 0 && grownShared
					? (grownShared.slots.find((s) => s.widgetId)?.widgetId ?? null)
					: null;
			targets.push({
				targetId: `band:${band.id}`,
				zone,
				kind: "band",
				bandId: band.id,
				replaces,
				inUse: replaces.some((id) => this.instances.get(id)?.holds),
				shrinks,
			});
		}
		return targets;
	}

	/** Apps open over an ambient layout, taking a whole zone, rather than into its bands. */
	private opensOverLayout(): boolean {
		return this.current.kind === "ambient";
	}

	/** A layout element that an open app hides for now. It keeps its place and settings. */
	covered(widgetId: string): boolean {
		if (this.editing || this.appBands().length === 0) return false;
		return !this.resolve().bands.some((b) =>
			b.slots.some((s) => s.widgetId === widgetId),
		);
	}

	/** Over an ambient layout each openable zone is one target (ADR-015). */
	private zoneTargets(): Target[] {
		const resolved = this.resolve();
		return OPENABLE_ZONES.map((zone) => {
			const bandId = appBandId(zone);
			const own = this.current.bands.find((b) => b.id === bandId);
			const replaces = (own?.slots ?? [])
				.map((s) => s.widgetId)
				.filter((id): id is string => id !== null);
			// The other app, where it reaches into this zone because nothing shows here.
			const { topPx, bottomPx } = this.zones[zone];
			const reaching = resolved.bands.find(
				(b) =>
					b.bandId !== bandId &&
					OPENABLE_ZONES.some((z) => b.bandId === appBandId(z)) &&
					!b.suspended &&
					b.topPx < Math.min(bottomPx, resolved.dockTopPx) &&
					b.topPx + b.heightPx > topPx,
			);
			return {
				targetId: `zone:${zone}`,
				zone,
				kind: "zone",
				bandId,
				replaces,
				inUse: replaces.some((id) => this.instances.get(id)?.holds),
				shrinks: own ? null : (reaching?.slots[0]?.widgetId ?? null),
			};
		});
	}

	// ---- Operations -------------------------------------------------------------------------

	private readonly openResolvers = new Map<string, OpenResolver>();
	/** When each app was last used, by its configured widget id: also one that is closed since. */
	private readonly usedAt = new Map<string, number>();

	/** Register how a widget type reads its own `widget.open` arguments; none when it takes none. */
	setOpenResolver(type: string, resolver: OpenResolver | undefined): void {
		if (resolver) this.openResolvers.set(type, resolver);
		else this.openResolvers.delete(type);
	}

	/** `widget.open`, on what the arguments of the app's own type name, if there are any. */
	async openWithArgs(given: OpenArgs, ctx: CallContext): Promise<OpenResult> {
		const voice = ctx.channel === "voice";
		const args = voice ? this.appMeant(given) : given;
		if (voice) this.requireOffered(args);
		const opening = await this.openingFor(args, ctx);
		const open = () =>
			(voice && this.focusOpen(args, ctx)) || this.open(args, ctx);
		const { configured: app } = this.openTarget(args, false);
		const which = given.among ? { configured: app } : {};
		if (!opening) return { ...open(), ...which };
		const { restart, snapshot, after, ...what } = opening;
		// In one go, so that nobody sees what it had open before.
		const result = this.state.batch(() => {
			const at = open();
			const before = this.instances.get(at.widgetId)?.snapshot;
			if (restart) this.reset(at.widgetId);
			this.setSnapshot(at.widgetId, snapshot(before));
			return at;
		});
		const found = await after?.(result.widgetId);
		return { ...result, ...which, opened: { app, ...what, ...found } };
	}

	/** What a search of an app does, or nothing when it cannot be opened on one now. */
	searchOf({
		id,
		type,
	}: Pick<ConfiguredWidget, "id" | "type">): SearchOffer | undefined {
		const resolver = this.openResolvers.get(type);
		if (!resolver?.takes.includes("search")) return undefined;
		return resolver.searchOffer ? resolver.searchOffer(id) : {};
	}

	/** The household's own app that shows the same as this default one (`ConfiguredWidgets`). */
	sameAs(w: ConfiguredWidget): string | undefined {
		return this.configuredWidgets?.ownAppFor(w, this.offeredApps());
	}

	/**
	 * By voice, a request may leave open which app it is for. When a few fit (`among`), it is the one last
	 * used. A search alone is for the app that someone looks at, of those that can be searched, or for
	 * the only one.
	 */
	private appMeant({ among, ...args }: OpenArgs): OpenArgs {
		const { search, configured, type } = args;
		if ((configured ?? type) !== undefined) return args;
		if (!among && search === undefined) return args;
		const fit = this.offeredApps().filter(
			(w) =>
				(among?.includes(w.id) ?? true) &&
				(search === undefined || this.searchOf(w)),
		);
		const may = among ? this.forEveryone(fit) : fit;
		const used = (
			among
				? [...this.usedAt].sort(([, a], [, b]) => b - a).map(([id]) => id)
				: this.openApps().map((w) => this.configuredOf(w))
		)
			.map((id) => may.find((w) => w.id === id))
			.find((w) => w !== undefined);
		const several = may.filter((w) => !this.sameAs(w)).length > 1;
		// A type's default app comes first, or the household's own in its place.
		const [first] = may;
		const own = first && this.sameAs(first);
		const app =
			used ??
			(among || !several
				? (may.find(({ id }) => id === own) ?? first)
				: undefined);
		if (!app)
			throw several
				? new CommandError("which-app", "Say which app to search")
				: new CommandError("unknown-widget", "No such app is there");
		return { ...args, configured: app.id };
	}

	/**
	 * Of several apps that fit, a children's one, of a restricted instance, is not for whoever happens to
	 * ask (ADR-029). It counts while it is open, and when there is no other.
	 */
	private forEveryone(apps: ConfiguredWidget[]): ConfiguredWidget[] {
		const open = new Set(this.openApps().map((w) => this.configuredOf(w)));
		const some = apps.filter(
			(w) => open.has(w.id) || !this.configuredWidgets?.isRestricted(w),
		);
		return some.length ? some : apps;
	}

	private async openingFor(
		args: OpenArgs,
		ctx: CallContext,
	): Promise<Opening | undefined> {
		const given = TYPE_ARGS.filter((k) => args[k] !== undefined);
		if (!given.length) return undefined;
		const { configured, type } = this.openTarget(args, false);
		const resolver = this.openResolvers.get(type);
		const other = given.find((k) => !resolver?.takes.includes(k));
		if (!resolver || other)
			throw new CommandError(
				"unsupported-args",
				`The ${type} app takes no ${other}`,
			);
		return resolver.resolve({ ...args, configured }, ctx);
	}

	/** By voice, only what Apps offers (ADR-047): never an app that is hidden or not set up. */
	private requireOffered({ configured, type }: OpenArgs): void {
		const id = configured ?? type;
		if (id !== undefined && !this.isOffered(id))
			throw new CommandError("unknown-widget", `No app "${id}" is offered`);
	}

	isOffered(configured: string): boolean {
		return this.offeredApps().some((w) => w.id === configured);
	}

	/**
	 * An app that is open stays in its place when it is asked for by voice. Whoever asks may not
	 * have seen that it is open, and it may be in use where it is.
	 */
	private focusOpen(args: OpenArgs, ctx: CallContext): OpenResult | null {
		const open = this.openApps().find(
			(w) => this.configuredOf(w) === (args.configured ?? args.type),
		);
		const at = open && this.locate(open.id);
		if (!at || args.fresh || args.target) return null;
		this.focus(open.id, ctx.source);
		return {
			widgetId: open.id,
			bandId: at.band.id,
			resumed: false,
			replaced: [],
		};
	}

	/**
	 * `internal` opens a type no one launches from the dock (the cast Media widget), for core
	 * services only; commands never pass it.
	 */
	open(
		args: OpenArgs,
		ctx: CallContext,
		options: { internal?: boolean } = {},
	): OpenResult {
		const opening = this.openTarget(args, options.internal === true);
		const type = this.types.get(opening.type)!;
		this.resumeSnapshot = null;
		const target = this.chooseTarget(args.target ?? {}, ctx);

		const bandId = target.bandId;

		const now = this.clock.now();
		let instance = this.findReusable(opening.configured, args.fresh === true);
		const resumed = instance?.status === "kept";
		if (instance?.status === "open") this.unplace(instance.id);
		if (!instance) {
			instance = {
				id: `w-${type.type}-${now.toString(36)}-${(++this.counter).toString(36)}`,
				type: type.type,
				...(opening.configured === type.type
					? {}
					: { configured: opening.configured }),
				status: "open",
				element: false,
				openedAt: now,
				lastUsedAt: now,
				expanded: false,
				holds: false,
			};
		}
		instance = {
			...instance,
			status: "open",
			lastUsedAt: now,
			expanded: false,
			resumed,
		};
		delete instance.closedAt;
		delete instance.keptUntil;
		if (args.fresh) delete instance.snapshot;
		this.instances.set(instance.id, instance);
		const replaced = this.placeIntoBand(bandId, instance.id);
		this.publish();
		this.events.emit("widget.opened", {
			widgetId: instance.id,
			type: type.type,
			configured: opening.configured,
			bandId,
			resumed,
			source: ctx.source,
		});
		return { widgetId: instance.id, bandId, resumed, replaced };
	}

	/** The zone an open widget is in, for opening something beside it. */
	zoneOf(widgetId: string): OpenableZone | undefined {
		const zone = this.current.bands.find((b) =>
			b.slots.some((s) => s.widgetId === widgetId),
		)?.zone;
		return zone === "adult" || zone === "shared" ? zone : undefined;
	}

	/** Close means close: the widget and its resume snapshot are discarded. */
	close(widgetId: string, ctx: CallContext): void {
		this.remove(widgetId, ctx, "closed");
	}

	/** Open apps, the one last touched or opened first. */
	openApps(): WidgetInstance[] {
		return [...this.instances.values()]
			.filter((w) => w.status === "open" && !w.element)
			.sort((a, b) => b.lastUsedAt - a.lastUsedAt);
	}

	/**
	 * Close the app someone named, or the one last touched or opened: of a few that they may mean, or of
	 * all for "close that". Returns which it was.
	 */
	closeApp(named: readonly string[] | undefined, ctx: CallContext): string {
		const open = this.openApps();
		if (!open[0]) throw new CommandError("none-open", "No app is open");
		const w = open.find((o) => named?.includes(this.configuredOf(o)) ?? true);
		if (!w) throw new CommandError("not-open", "That app is not open");
		this.close(w.id, ctx);
		return this.configuredOf(w);
	}

	/** Minimise: the widget leaves the layout but is kept for resuming (design 4.2 Resume). */
	minimise(widgetId: string, ctx: CallContext): void {
		this.remove(widgetId, ctx, "minimised");
	}

	/** Start over: forget the widget's snapshot and remount it, wherever it is. */
	reset(widgetId: string): void {
		const w = this.requireOpen(widgetId);
		const next: WidgetInstance = {
			...w,
			generation: (w.generation ?? 0) + 1,
			resumed: false,
			lastUsedAt: this.clock.now(),
		};
		delete next.snapshot;
		this.instances.set(widgetId, next);
		this.publish();
		this.events.emit("widget.reset", { widgetId, type: w.type });
	}

	private remove(
		widgetId: string,
		ctx: CallContext,
		how: "closed" | "minimised",
	): void {
		this.resumeSnapshot = null;
		const w = this.requireOpen(widgetId);
		if (w.element)
			throw new CommandError(
				"not-closable",
				"Layout elements are changed in edit mode, not closed",
			);
		// What it showed, worked out before it goes.
		const sources = this.resolvedSources(widgetId);
		const bandId = this.unplace(widgetId);
		if (how === "closed") this.instances.delete(widgetId);
		else this.retire(widgetId);
		if (bandId) this.restoreTemplateElements(bandId);
		this.publish();
		this.events.emit(`widget.${how}`, {
			widgetId,
			type: w.type,
			source: ctx.source,
			...(sources ? { sources } : {}),
		});
	}

	/**
	 * Is a widget of `type`, open or kept (minimised), showing `instanceId`? `shown` says which
	 * instance a widget with this source mapping for the capability shows (none mapped: undefined).
	 */
	showsSource(
		type: string,
		capability: string,
		instanceId: string,
		shown: (mapped: string[] | undefined) => string | undefined,
	): boolean {
		for (const w of this.instances.values())
			if (
				w.type === type &&
				shown(this.resolvedSources(w.id)?.[capability]) === instanceId
			)
				return true;
		return false;
	}

	focus(widgetId: string, source: string): void {
		const w = this.requireOpen(widgetId);
		this.instances.set(widgetId, { ...w, lastUsedAt: this.clock.now() });
		this.publish();
		this.events.emit("widget.focused", { widgetId, source });
	}

	expand(widgetId: string, expanded?: boolean): { expanded: boolean } {
		const w = this.requireOpen(widgetId);
		const next = expanded ?? !w.expanded;
		this.instances.set(widgetId, {
			...w,
			expanded: next,
			lastUsedAt: this.clock.now(),
		});
		this.publish();
		return { expanded: next };
	}

	hold(widgetId: string, holds: boolean): void {
		const w = this.requireOpen(widgetId);
		if (w.holds === holds) return;
		this.instances.set(widgetId, { ...w, holds });
		this.publish();
	}

	setSnapshot(widgetId: string, snapshot: unknown): void {
		const w = this.instances.get(widgetId);
		if (!w) throw new CommandError("unknown-widget", "No such widget");
		const size = JSON.stringify(snapshot ?? null).length;
		if (size > 16_384)
			throw new CommandError(
				"snapshot-too-large",
				"Resume snapshots are limited to 16 KB",
			);
		this.instances.set(widgetId, { ...w, snapshot, resumed: false });
		this.publish();
	}

	apply(layoutId: string, ctx: CallContext): void {
		if (!this.templates.has(layoutId))
			throw new CommandError("unknown-layout", `No layout "${layoutId}"`);
		this.resumeSnapshot = null;
		this.applyTemplate(layoutId);
		this.publish();
		this.events.emit("layout.applied", { layoutId, source: ctx.source });
	}

	/** True when the ambient view shows exactly its own elements. */
	isAmbient(): boolean {
		return (
			this.current.templateId === AMBIENT_TEMPLATE_ID &&
			this.placedIds().every((id) => this.instances.get(id)?.element)
		);
	}

	/**
	 * Ids of every element of this type in the saved layouts, shown or not: element ids are
	 * stable (`el-<layout>-<band>-<slot>`), so an element's settings can change while another
	 * layout is showing.
	 */
	elementIds(type: string): string[] {
		return elementIdsOf(this.templates.values(), type);
	}

	/** The first open widget that holds the view, if any (design 4.2 Hold). */
	holdingWidget(): WidgetInstance | undefined {
		return [...this.instances.values()].find(
			(w) => w.status === "open" && w.holds,
		);
	}

	/**
	 * Automatic return to the ambient view (design 4.7). Replaced widgets are kept for resuming,
	 * and the Resume chip can restore the layout and its widgets for `resumeForMs`.
	 */
	returnToAmbient(resumeForMs: number): boolean {
		if (this.isAmbient()) return false;
		const placements = this.current.bands.flatMap((band) =>
			band.slots
				.map((slot) => slot.widgetId)
				.filter((id): id is string => !!id && !this.instances.get(id)?.element)
				.map((widgetId) => ({ bandId: band.id, widgetId })),
		);
		const templateId = this.current.templateId;
		this.applyTemplate(AMBIENT_TEMPLATE_ID);
		this.resumeSnapshot = {
			templateId,
			placements,
			until: this.clock.now() + resumeForMs,
		};
		this.publish();
		this.events.emit("layout.returned", {
			from: templateId,
			widgets: placements.length,
		});
		return true;
	}

	/** Drop an expired Resume chip. Called periodically by the idle service. */
	expireResume(): void {
		if (this.resumeSnapshot && this.resumeSnapshot.until <= this.clock.now()) {
			this.resumeSnapshot = null;
			this.publish(false);
		}
	}

	/** Restore what the last automatic return replaced (the dock's Resume chip). */
	resume(): void {
		const snapshot = this.resumeSnapshot;
		if (!snapshot || snapshot.until <= this.clock.now())
			throw new CommandError("nothing-to-resume", "There is nothing to resume");
		this.resumeSnapshot = null;
		this.applyTemplate(snapshot.templateId);
		const now = this.clock.now();
		for (const { bandId, widgetId } of snapshot.placements) {
			const w = this.instances.get(widgetId);
			const zone = OPENABLE_ZONES.find((z) => appBandId(z) === bandId);
			const exists = this.current.bands.some((b) => b.id === bandId);
			if (!w || (!exists && !(zone && this.opensOverLayout()))) continue;
			const resumed: WidgetInstance = {
				...w,
				status: "open",
				lastUsedAt: now,
				resumed: true,
			};
			delete resumed.closedAt;
			delete resumed.keptUntil;
			this.instances.set(widgetId, resumed);
			this.placeIntoBand(bandId, widgetId);
		}
		this.publish();
		this.events.emit("layout.resumed", { templateId: snapshot.templateId });
	}

	setEditing(active: boolean): { active: boolean } {
		if (active) {
			const now = this.clock.now();
			this.editing = {
				startedAt: this.editing?.startedAt ?? now,
				expiresAt: now + this.settings.editIdleMs,
				canUndo: this.undoLayout !== null,
			};
			this.armEditTimer();
		} else if (this.editing) {
			this.saveCurrentAsTemplate();
			this.editing = null;
			this.undoLayout = null;
			this.clock.clearTimeout(this.editTimer);
		}
		this.publish();
		return { active };
	}

	move(widgetId: string, bandId: string, slotId: string): void {
		this.requireEditing();
		const from = this.locate(widgetId);
		if (!from)
			throw new CommandError("not-open", "That widget is not in the layout");
		const to = this.current.bands
			.find((b) => b.id === bandId)
			?.slots.find((s) => s.id === slotId);
		if (!to) throw new CommandError("unknown-slot", "No such slot");
		const toBand = this.requireBand(bandId);
		this.requireBand(from.band.id);
		// Elements may go anywhere (ADR-024); app widgets open into reach, never the stretch zone.
		if (toBand.zone === "stretch" && !this.instances.get(widgetId)?.element)
			throw new CommandError(
				"stretch-zone",
				"Widgets with controls cannot be placed in the stretch zone",
			);
		// The slot's content moves: its widget, element type and scroll setting.
		const moved = pickContent(from.slot);
		Object.assign(from.slot, pickContent(to));
		Object.assign(to, moved);
		this.touchEditing();
		this.publish();
	}

	resize(bandId: string, slotId: string | undefined, weight: number): void {
		this.requireEditing();
		const band = this.requireBand(bandId);
		if (slotId === undefined) {
			const before = this.resolve().bands.find((b) => b.bandId === bandId);
			const previous = band.weight;
			band.weight = weight;
			const after = this.resolve().bands.find((b) => b.bandId === bandId);
			// Shrinking stops at the band's minimum (ADR-024); 2 px allows for rounding.
			if (
				before &&
				after &&
				after.heightPx < before.heightPx &&
				after.heightPx + 2 < after.minHeightPx
			) {
				band.weight = previous;
				throw new CommandError(
					"too-small",
					"That is smaller than its content allows. Turn on scrolling to make it smaller",
				);
			}
		} else {
			const slot = band.slots.find((s) => s.id === slotId);
			if (!slot) throw new CommandError("unknown-slot", "No such slot");
			slot.weight = weight;
		}
		this.touchEditing();
		this.publish();
	}

	// ---- Editing elements and bands (ADR-024) ------------------------------------------------

	/**
	 * Put a new element, or move one of the layout's, between others or in a band of its own. One
	 * step: it happens whole or not at all, and undoes whole. A band left empty by a move goes.
	 */
	insertElement(args: InsertArgs): {
		bandId: string;
		slotId: string;
		widgetId: string | null;
	} {
		this.requireEditing();
		const { type, from, into, newBand } = args;
		if (!type === !from || !into === !newBand)
			throw new CommandError(
				"invalid-args",
				"Give one thing to insert and one place for it",
			);
		const bands = this.current.bands;
		const source = from ? this.requireBand(from.bandId) : undefined;
		const moved = source?.slots.find((s) => s.id === from!.slotId);
		if (from && !moved) throw new CommandError("unknown-slot", "No such slot");
		if (source?.role === "status" || (moved && !moved.element))
			throw new CommandError(
				"not-an-element",
				"Only layout elements can be moved",
			);
		if (source) this.requireNoApps(source);
		const decl = type ? this.types.get(type)?.element : undefined;
		if (type && !decl)
			throw new CommandError(
				"not-an-element",
				`"${type}" cannot be placed in a layout`,
			);
		if (type && !decl!.multiple && this.shows(type))
			throw new CommandError("already-shown", "The layout already shows it");

		// Check the place fully before changing anything.
		const target = into ? this.requireBand(into.bandId) : undefined;
		let bandIndex = -1;
		if (target) {
			if (target.role === "status")
				throw new CommandError(
					"required-band",
					"Nothing can be placed in the status strip",
				);
			this.requireNoApps(target);
			if (target.slots.filter((s) => s !== moved).length >= MAX_SLOTS_PER_BAND)
				throw new CommandError(
					"band-full",
					`A band holds at most ${MAX_SLOTS_PER_BAND} elements`,
				);
		} else if (newBand!.beforeBandId !== undefined) {
			const before = this.requireBand(newBand!.beforeBandId);
			if (before.zone !== newBand!.zone)
				throw new CommandError(
					"wrong-zone",
					"A new band goes next to a band of the same zone",
				);
			if (before.role === "status")
				throw new CommandError(
					"required-band",
					"The status strip stays at the top",
				);
			bandIndex = bands.indexOf(before);
		} else {
			const zoneIndex = ZONES.indexOf(newBand!.zone);
			bandIndex = bands.findIndex(
				(b) => b.app || ZONES.indexOf(b.zone) > zoneIndex,
			);
			if (bandIndex < 0) bandIndex = bands.length;
		}

		this.saveUndo();
		const emptied =
			!!source &&
			source !== target &&
			source.slots.length === 1 &&
			source.role !== "widget";
		const average = (items: Array<{ weight: number }>) =>
			items.length
				? items.reduce((sum, i) => sum + i.weight, 0) / items.length
				: 1;
		const band: CurrentBand = target ?? {
			id: this.freshId("b", bands),
			zone: newBand!.zone,
			// A row of its own keeps its height when it moves within its zone.
			weight:
				emptied && source.zone === newBand!.zone
					? source.weight
					: average(
							bands.filter(
								(b) =>
									!b.app && b.zone === newBand!.zone && b.fixedPx === undefined,
							),
						),
			role: "elements",
			target: this.newBandTarget(newBand!.zone),
			collapsible: true,
			slots: [],
		};
		const others = band.slots.filter((s) => s !== moved);
		let slot: CurrentSlot;
		if (moved && source === band) slot = moved;
		else {
			slot = {
				id: this.freshId("s", band.slots),
				weight: average(others),
				...(moved ? pickContent(moved) : { widgetId: null }),
			};
			if (moved) source!.slots = source!.slots.filter((s) => s !== moved);
		}
		band.slots = others;
		band.slots.splice(Math.min(into?.index ?? 0, others.length), 0, slot);
		if (!target) bands.splice(bandIndex, 0, band);
		if (emptied) bands.splice(bands.indexOf(source), 1);
		if (type) {
			slot.element = type;
			slot.scroll = decl!.scroll === "on";
			slot.widgetId = this.ensureElement(
				this.current.templateId,
				band.id,
				slot.id,
				type,
			);
		}
		this.touchEditing();
		this.publish();
		return { bandId: band.id, slotId: slot.id, widgetId: slot.widgetId };
	}

	/** Remove an element and its slot; the band's other slots take its width. */
	removeElement(bandId: string, slotId: string): void {
		this.requireEditing();
		const band = this.requireBand(bandId);
		const slot = band.slots.find((s) => s.id === slotId);
		if (!slot) throw new CommandError("unknown-slot", "No such slot");
		if (slot.widgetId && !this.instances.get(slot.widgetId)?.element)
			throw new CommandError(
				"widget-open",
				"Close the widget there first; only elements are removed in edit mode",
			);
		this.saveUndo();
		band.slots = band.slots.filter((s) => s !== slot);
		if (slot.widgetId) this.instances.delete(slot.widgetId);
		this.touchEditing();
		this.publish();
	}

	/** Remove a band and its elements. Bands where widgets open, and the status strip, stay. */
	removeBand(bandId: string): void {
		this.requireEditing();
		const band = this.requireBand(bandId);
		if (band.role === "widget" || band.role === "status")
			throw new CommandError(
				"required-band",
				"This band is where widgets open, so it cannot be removed",
			);
		this.requireNoApps(band);
		this.saveUndo();
		this.current.bands = this.current.bands.filter((b) => b !== band);
		for (const slot of band.slots)
			if (slot.widgetId) this.instances.delete(slot.widgetId);
		this.touchEditing();
		this.publish();
	}

	/**
	 * Per-element settings: whether it scrolls when it does not fit, and the settings its type
	 * declares (ADR-025), merged into those it has. Only in edit mode.
	 */
	configureElement(
		bandId: string,
		slotId: string,
		change: { scroll?: boolean; options?: Record<string, unknown> },
	): void {
		this.requireEditing();
		const slot = this.requireBand(bandId).slots.find((s) => s.id === slotId);
		if (!slot?.element)
			throw new CommandError("unknown-slot", "No element in that place");
		if (change.scroll === undefined && change.options === undefined)
			throw new CommandError("nothing-to-change", "Nothing to change");
		const decl = this.types.get(slot.element)?.element;
		if (change.scroll && decl?.scroll === "unsupported")
			throw new CommandError("no-scroll", "That element cannot scroll");
		if (change.options) {
			const bad = invalidElementOption(decl?.options, change.options);
			if (bad !== undefined)
				throw new CommandError(
					"invalid-option",
					`Not a setting of that element, or not a valid value: ${bad}`,
				);
		}
		if (change.scroll !== undefined) slot.scroll = change.scroll;
		if (change.options)
			slot.options = {
				...slot.options,
				...(change.options as ElementOptions),
			};
		this.touchEditing();
		this.publish();
	}

	/**
	 * Move where this layout's bands of a zone end, across the reach zone boundary (the
	 * boundary handle between two zones in edit mode). Only this layout changes; the reach zones
	 * stay. Refused when it would shrink a band below its minimum or cover the dock.
	 */
	split(zone: "stretch" | "adult", bottomPx: number): void {
		this.requireEditing();
		const previous = this.current.splits;
		const spans = applySplits(this.zones, previous);
		const next = {
			stretchBottomPx: spans.stretch.bottomPx,
			adultBottomPx: spans.adult.bottomPx,
			[zone === "stretch" ? "stretchBottomPx" : "adultBottomPx"]: bottomPx,
		};
		const dockTop = spans.shared.bottomPx - this.settings.dockPx;
		if (
			next.stretchBottomPx > next.adultBottomPx ||
			next.adultBottomPx > dockTop
		)
			throw new CommandError(
				"out-of-order",
				"A boundary cannot pass the next one or the dock",
			);
		const before = this.resolve().bands;
		this.current.splits = next;
		const shrunk = this.resolve().bands.find((b) => {
			const was = before.find((x) => x.bandId === b.bandId);
			return was && b.heightPx < was.heightPx && b.heightPx + 2 < b.minHeightPx;
		});
		if (shrunk) {
			if (previous) this.current.splits = previous;
			else delete this.current.splits;
			throw new CommandError(
				"too-small",
				"That is smaller than its content allows. Turn on scrolling to make it smaller",
			);
		}
		this.touchEditing();
		this.publish();
	}

	/** Reset to default: restore the administrator's default of the current layout, else the shipped one. */
	resetLayout(): void {
		this.requireEditing();
		const fallback = this.defaultLayout(this.current.templateId);
		if (!fallback)
			throw new CommandError("no-default", "This layout has no default");
		for (const band of this.current.bands) this.requireNoApps(band);
		this.saveUndo();
		const previous = this.placedIds();
		const apps = this.appBands();
		this.current = this.instantiate(structuredClone(fallback));
		this.current.bands.push(...apps);
		const kept = new Set(this.placedIds());
		for (const id of previous) if (!kept.has(id)) this.instances.delete(id);
		this.touchEditing();
		this.publish();
	}

	/** Undo the last insertion, removal or reset of this edit session. */
	undo(): void {
		this.requireEditing();
		const layout = this.undoLayout;
		if (!layout) throw new CommandError("nothing-to-undo", "Nothing to undo");
		this.undoLayout = null;
		const previous = this.placedIds();
		// Apps are no part of the edit: those open now stay, and those closed since stay closed.
		const apps = this.appBands();
		layout.bands = layout.bands.filter((b) => !b.app);
		layout.bands.push(...apps);
		this.current = layout;
		for (const band of layout.bands)
			for (const slot of band.slots)
				if (slot.element && this.types.has(slot.element))
					slot.widgetId = this.ensureElement(
						layout.templateId,
						band.id,
						slot.id,
						slot.element,
						slot.widgetId,
					);
		const kept = new Set(this.placedIds());
		for (const id of previous)
			if (!kept.has(id) && this.instances.get(id)?.element)
				this.instances.delete(id);
		this.touchEditing();
		this.publish();
	}

	// ---- Defaults the administrator sets (admin remote, not commands: ADR-031) ---------------

	/** Each shipped layout's default: what Reset to default puts back, and what the panel has saved. */
	layoutDefaults(): LayoutDefaultView[] {
		return DEFAULT_TEMPLATES.map((t) => this.layoutDefaultView(t.id));
	}

	/**
	 * Make the panel's saved layout the default Reset to default puts back. While the panel is
	 * editing that layout, its edits so far count. The zone boundaries in effect are recorded
	 * with it, so a reset restores every band's size as it is now, whatever the reach zones are
	 * by then: the administrator's choice wins.
	 */
	setLayoutDefault(layoutId: string): LayoutDefaultView {
		requireShipped(layoutId);
		this.defaults.set(layoutId, {
			template: withBoundaries(this.savedLayout(layoutId), this.zones),
			setAt: this.clock.now(),
		});
		this.publish();
		return this.layoutDefaultView(layoutId);
	}

	/** Make the shipped layout the default again. The panel's own layout does not change. */
	resetLayoutDefault(layoutId: string): LayoutDefaultView {
		requireShipped(layoutId);
		if (this.defaults.delete(layoutId)) this.publish();
		return this.layoutDefaultView(layoutId);
	}

	// ---- Reach zones (ADR-024) --------------------------------------------------------------

	/**
	 * Check reach zones before they are saved (registered as a settings validator). The shared
	 * zone must hold the dock and 320 px; every saved layout must fit, counting elements that
	 * scroll at their scroll-control height. When a layout fits only with more scrolling, the
	 * code is `needs-scrolling` and `layout.fit-zones` turns it on.
	 */
	validateZones(reach: ReachZones, recorded?: RecordedMounting | null): void {
		const zones = effectiveZones(
			this.mountingWith(recorded),
			reach,
			this.sharedMinPx,
		);
		if (reach.mode === "custom") {
			const shared = zones.shared.bottomPx - zones.shared.topPx;
			if (shared < this.settings.dockPx + SHARED_MIN_ABOVE_DOCK_PX)
				throw new CommandError(
					"zone-too-small",
					`The shared zone must be at least ${this.settings.dockPx + SHARED_MIN_ABOVE_DOCK_PX} px, so the dock and every stop and dismiss control fit`,
				);
		}
		// Only misfits this change causes count: a layout that already does not fit the zones in
		// effect (for example the shipped one on a display of another shape) blocks nothing.
		const key = (m: Misfit) => `${m.templateId}/${m.zone}`;
		const already = (assumeScrolling: boolean) =>
			new Set(this.misfits(this.zones, assumeScrolling).map(key));
		const caused = (assumeScrolling: boolean) => {
			const before = already(assumeScrolling);
			return this.misfits(zones, assumeScrolling).filter(
				(m) => !before.has(key(m)),
			);
		};
		const misfits = caused(false);
		if (misfits.length === 0) return;
		const withScrolling = caused(true);
		const names = (list: Misfit[]) =>
			list.map((m) => `${m.templateId}: ${m.zone} zone`).join(", ");
		if (withScrolling.length === 0)
			throw new CommandError(
				"needs-scrolling",
				`These fit only if their elements scroll: ${names(misfits)}`,
			);
		throw new CommandError(
			"layout-does-not-fit",
			`These layouts do not fit: ${names(withScrolling)}. Remove or shrink bands there first`,
		);
	}

	/** Turn on scrolling, where supported, in the zones of every layout that custom zones squeeze. */
	fitZones(boundaries: { stretchBottomPx: number; adultBottomPx: number }): {
		changed: number;
	} {
		const zones = customZones(
			this.canvas.heightPx,
			boundaries.stretchBottomPx,
			boundaries.adultBottomPx,
		);
		let changed = 0;
		for (const misfit of this.misfits(zones, false)) {
			const layouts: Array<{ bands: Array<TemplateBand | CurrentBand> }> = [
				this.template(misfit.templateId),
			];
			// The applied copy of that layout changes too, so the change shows at once.
			if (this.current.templateId === misfit.templateId)
				layouts.push(this.current);
			for (const [i, layout] of layouts.entries())
				for (const band of layout.bands) {
					if (band.zone !== misfit.zone) continue;
					for (const slot of band.slots) {
						const decl = slot.element
							? this.types.get(slot.element)?.element
							: undefined;
						if (
							!decl ||
							decl.scroll === "unsupported" ||
							scrolls(this.types, slot)
						)
							continue;
						slot.scroll = true;
						if (i === 0) changed++;
					}
				}
		}
		this.publish();
		return { changed };
	}

	// ---- Internals --------------------------------------------------------------------------

	/** What Reset to default puts back: the administrator's default, else the shipped layout. */
	private defaultLayout(layoutId: string): LayoutTemplate | undefined {
		return (
			this.defaults.get(layoutId)?.template ??
			DEFAULT_TEMPLATES.find((t) => t.id === layoutId)
		);
	}

	/** A layout as saved, or as it stands while the panel is editing it. */
	private savedLayout(layoutId: string): LayoutTemplate {
		return this.editing && this.current.templateId === layoutId
			? this.templateFromCurrent()
			: this.template(layoutId);
	}

	private layoutDefaultView(layoutId: string): LayoutDefaultView {
		return layoutDefaultView(
			layoutId,
			this.defaults.get(layoutId),
			this.savedLayout(layoutId),
			this.zones,
		);
	}

	private template(id: string): LayoutTemplate {
		const t = this.templates.get(id);
		if (!t) throw new Error(`Missing layout template "${id}"`);
		return t;
	}

	private chooseTarget(
		requested: NonNullable<OpenArgs["target"]>,
		ctx: CallContext,
	): Target {
		const targets = this.targets();
		const remote = ctx.channel !== "ui";
		let chosen: Target | undefined;
		if (requested.targetId)
			chosen = targets.find((t) => t.targetId === requested.targetId);
		else if (requested.bandId)
			chosen =
				targets.find((t) => t.bandId === requested.bandId) ??
				// A named band of an ambient layout stands for its zone.
				targets.find(
					(t) =>
						t.kind === "zone" &&
						t.zone ===
							this.current.bands.find((b) => b.id === requested.bandId)?.zone,
				);
		if (requested.targetId || requested.bandId) {
			if (!chosen)
				throw new CommandError(
					"unknown-target",
					"That place is not available in the current layout",
				);
			if (remote && chosen.inUse)
				throw new CommandError("zone-busy", "The widget there is in use");
			return chosen;
		}
		// Someone who asks by voice names no place, so it may go beside an app that is in use, as a
		// cast does.
		const zones: readonly OpenableZone[] =
			requested.zone === undefined && ctx.channel === "voice"
				? OPENABLE_ZONES
				: [requested.zone ?? "adult"];
		for (const zone of zones) {
			const inZone = targets.filter((t) => t.zone === zone);
			const free = inZone.find((t) => t.replaces.length === 0);
			if (free) return free;
			const candidates = inZone
				.filter((t) => !t.inUse)
				.sort((a, b) => this.lastUsed(a.replaces) - this.lastUsed(b.replaces));
			if (candidates[0]) return candidates[0];
		}
		throw new CommandError(
			"zone-busy",
			`Every widget in the ${zones.join(" and the ")} zone is in use`,
		);
	}

	private lastUsed(ids: string[]): number {
		return Math.max(
			0,
			...ids.map((id) => this.instances.get(id)?.lastUsedAt ?? 0),
		);
	}

	/**
	 * What `widget.open` opens: a configured widget (by id, or a type's default one), or for core
	 * services (`internal`) a type no one launches, as its own configured widget.
	 */
	private openTarget(
		args: OpenArgs,
		internal: boolean,
	): { configured: string; type: string } {
		if (args.configured !== undefined) {
			const cw = this.configuredWidgets?.get(args.configured);
			if (
				!cw ||
				cw.glanceOnly ||
				(args.type !== undefined && args.type !== cw.type)
			)
				throw new CommandError(
					"unknown-widget",
					`No app "${args.configured}" can be opened`,
				);
			return { configured: cw.id, type: cw.type };
		}
		if (args.type === undefined)
			throw new CommandError("invalid-args", "Give a type or a configured app");
		const type = this.types.get(args.type);
		if (!type || (!type.launchable && !internal))
			throw new CommandError(
				"unknown-widget",
				`No widget "${args.type}" can be opened`,
			);
		return { configured: type.type, type: type.type };
	}

	/** The configured widget an app instance belongs to (its type's default one before ADR-029). */
	configuredOf(w: WidgetInstance): string {
		return w.configured ?? w.type;
	}

	/** Resume is per configured widget (ADR-029): never another app of the same type. */
	private findReusable(
		configured: string,
		fresh: boolean,
	): WidgetInstance | undefined {
		const matches = [...this.instances.values()].filter(
			(w) => !w.element && this.configuredOf(w) === configured,
		);
		if (fresh) {
			for (const w of matches)
				if (w.status === "kept") this.instances.delete(w.id);
			return matches.find((w) => w.status === "open");
		}
		return (
			matches.find((w) => w.status === "open") ??
			matches.sort((a, b) => b.lastUsedAt - a.lastUsedAt)[0]
		);
	}

	/** Put a widget alone into a band, retiring whatever was there. Returns the retired ids. */
	private placeIntoBand(bandId: string, widgetId: string): string[] {
		let band = this.current.bands.find((b) => b.id === bandId);
		const appZone = OPENABLE_ZONES.find((z) => appBandId(z) === bandId);
		if (!band && appZone && this.opensOverLayout()) {
			band = {
				id: bandId,
				zone: appZone,
				weight: 1,
				role: "widget",
				target: "band",
				app: true,
				slots: [],
			};
			this.current.bands.push(band);
		}
		if (!band) throw new CommandError("unknown-band", "No such band");
		const displaced = band.slots
			.map((s) => s.widgetId)
			.filter((id): id is string => id !== null && id !== widgetId);
		band.slots = [
			{
				id: band.slots.length === 1 ? band.slots[0]!.id : band.id,
				weight: 1,
				widgetId,
			},
		];
		for (const id of displaced) this.retire(id);
		return displaced;
	}

	/** Remove a widget from its slot. Returns the band it was in. */
	private unplace(widgetId: string): string | null {
		const at = this.locate(widgetId);
		if (!at) return null;
		at.slot.widgetId = null;
		// An app's own band goes with it, and the layout shows there again.
		if (at.band.app)
			this.current.bands = this.current.bands.filter((b) => b !== at.band);
		return at.band.id;
	}

	private appBands(): CurrentBand[] {
		return this.current.bands.filter((b) => b.app);
	}

	/** On restore: an app band whose widget is gone is dropped. */
	private dropEmptyAppBands(): void {
		this.current.bands = this.current.bands.filter(
			(b) => !b.app || b.slots.some((s) => s.widgetId),
		);
	}

	private locate(widgetId: string) {
		for (const band of this.current.bands)
			for (const slot of band.slots)
				if (slot.widgetId === widgetId) return { band, slot };
		return null;
	}

	private placedIds(): string[] {
		return this.current.bands.flatMap((b) =>
			b.slots.map((s) => s.widgetId).filter((id): id is string => !!id),
		);
	}

	/** Closed or replaced: keep for resuming if the type has a resume window, else discard. */
	private retire(widgetId: string): void {
		const w = this.instances.get(widgetId);
		if (!w) return;
		const type = this.types.get(w.type);
		if (w.element || !type || type.resumeWindowMs <= 0) {
			this.instances.delete(widgetId);
			return;
		}
		const now = this.clock.now();
		this.instances.set(widgetId, {
			...w,
			status: "kept",
			closedAt: now,
			keptUntil: now + type.resumeWindowMs,
			expanded: false,
			holds: false,
			resumed: false,
		});
	}

	/** Create a current layout from a template, creating element instances as needed. */
	private instantiate(template: LayoutTemplate): CurrentLayout {
		return {
			templateId: template.id,
			kind: template.kind,
			...(template.splits ? { splits: structuredClone(template.splits) } : {}),
			bands: template.bands.map((band) => ({
				...structuredClone(band),
				slots: band.slots.map((slot) =>
					this.slotFromTemplate(template.id, band.id, slot),
				),
			})),
		};
	}

	private slotFromTemplate(
		templateId: string,
		bandId: string,
		slot: LayoutTemplate["bands"][number]["slots"][number],
	): CurrentSlot {
		const out: CurrentSlot = {
			id: slot.id,
			weight: slot.weight,
			widgetId: slot.element
				? this.ensureElement(
						templateId,
						bandId,
						slot.id,
						slot.element,
						slot.instanceId,
					)
				: null,
		};
		if (slot.element) out.element = slot.element;
		if (slot.scroll !== undefined) out.scroll = slot.scroll;
		if (slot.options) out.options = structuredClone(slot.options);
		return out;
	}

	private ensureElement(
		templateId: string,
		bandId: string,
		slotId: string,
		type: string,
		instanceId?: string | null,
	): string | null {
		if (!this.types.has(type)) {
			this.log.warn("Layout references an unknown widget type", {
				templateId,
				type,
			});
			return null;
		}
		const id = instanceId ?? elementId(templateId, bandId, slotId);
		const existing = this.instances.get(id);
		if (!existing || existing.type !== type) {
			const now = this.clock.now();
			this.instances.set(id, {
				id,
				type,
				status: "open",
				element: true,
				openedAt: now,
				lastUsedAt: now,
				expanded: false,
				holds: false,
			});
		}
		return id;
	}

	private applyTemplate(templateId: string): void {
		const previous = this.placedIds();
		this.current = this.instantiate(this.template(templateId));
		const placed = new Set(this.placedIds());
		for (const id of previous) if (!placed.has(id)) this.retire(id);
		this.editing = null;
	}

	/** After closing an app widget, put back the template's elements for that band, if any. */
	private restoreTemplateElements(bandId: string): void {
		const band = this.current.bands.find((b) => b.id === bandId);
		const templateBand = this.templates
			.get(this.current.templateId)
			?.bands.find((b) => b.id === bandId);
		if (!band || !templateBand || band.slots.some((s) => s.widgetId)) return;
		band.slots = templateBand.slots.map((s) =>
			this.slotFromTemplate(this.current.templateId, band.id, s),
		);
	}

	private saveCurrentAsTemplate(): void {
		const saved = this.templateFromCurrent();
		this.templates.set(saved.id, saved);
	}

	/** The current layout as a template: its elements, not widgets someone opened. */
	private templateFromCurrent(): LayoutTemplate {
		const template = this.template(this.current.templateId);
		return {
			id: template.id,
			kind: template.kind,
			...(this.current.splits ? { splits: this.current.splits } : {}),
			bands: this.current.bands
				.filter((b) => !b.app)
				.map((band) => ({
					...band,
					slots: band.slots.map((slot) => {
						const w = slot.widgetId
							? this.instances.get(slot.widgetId)
							: undefined;
						// An unknown element keeps its slot, so it returns with its type.
						const element = w?.element ? w.type : w ? undefined : slot.element;
						if (!element) return { id: slot.id, weight: slot.weight };
						const saved: LayoutTemplate["bands"][number]["slots"][number] = {
							id: slot.id,
							weight: slot.weight,
							element,
						};
						if (w && w.id !== elementId(template.id, band.id, slot.id))
							saved.instanceId = w.id;
						if (slot.scroll !== undefined) saved.scroll = slot.scroll;
						if (slot.options) saved.options = structuredClone(slot.options);
						return saved;
					}),
				})),
		};
	}

	private requireOpen(widgetId: string): WidgetInstance {
		const w = this.instances.get(widgetId);
		if (!w || w.status !== "open")
			throw new CommandError("not-open", "That widget is not open");
		return w;
	}

	private requireBand(bandId: string): CurrentBand {
		const band = this.current.bands.find((b) => b.id === bandId);
		if (!band) throw new CommandError("unknown-band", "No such band");
		if (band.app)
			throw new CommandError(
				"widget-open",
				"Only the layout's own bands change in edit mode, not an open widget",
			);
		return band;
	}

	/** Edit mode changes elements, never a widget someone opened. */
	private requireNoApps(band: CurrentBand): void {
		if (
			band.slots.some(
				(s) => s.widgetId && !this.instances.get(s.widgetId)?.element,
			)
		)
			throw new CommandError(
				"widget-open",
				"Close the widget there first; only elements change in edit mode",
			);
	}

	private shows(type: string): boolean {
		return this.current.bands.some((b) =>
			b.slots.some((s) => s.element === type),
		);
	}

	private saveUndo(): void {
		this.undoLayout = structuredClone(this.current);
	}

	private freshId(prefix: string, taken: Array<{ id: string }>): string {
		const used = new Set(taken.map((x) => x.id));
		for (const band of this.current.bands) {
			used.add(band.id);
			for (const slot of band.slots) used.add(slot.id);
		}
		// A moved element keeps the id its old place gave it, so a new place must not give it again.
		const ids = [...this.instances.values()].filter((w) => w.element);
		const inUse = (id: string) =>
			used.has(id) || ids.some((w) => w.id.endsWith(`-${id}`));
		let n = taken.length + 1;
		while (inUse(`${prefix}${n}`)) n++;
		return `${prefix}${n}`;
	}

	/** Where a new band can be opened into, matching the shipped bands of its zone. */
	private newBandTarget(zone: Zone): BandTarget {
		if (zone === "stretch") return "none";
		if (this.current.kind === "ambient" && zone === "adult")
			return "apply-working";
		return "band";
	}

	/** Zones of saved layouts whose bands' minimum heights exceed the zone's space. */
	private misfits(zones: ZoneSpans, assumeScrolling: boolean): Misfit[] {
		return misfits(this.templates.values(), this.types, zones, {
			dockPx: this.settings.dockPx,
			assumeScrolling,
		});
	}

	private requireEditing(): void {
		if (!this.editing)
			throw new CommandError(
				"layout-locked",
				"The layout is locked. Use Edit layout first",
			);
	}

	private touchEditing(): void {
		if (!this.editing) return;
		this.editing = {
			...this.editing,
			expiresAt: this.clock.now() + this.settings.editIdleMs,
			canUndo: this.undoLayout !== null,
		};
		this.armEditTimer();
	}

	private armEditTimer(): void {
		this.clock.clearTimeout(this.editTimer);
		this.editTimer = this.clock.setTimeout(() => {
			if (this.editing && this.clock.now() >= this.editing.expiresAt)
				this.setEditing(false);
		}, this.settings.editIdleMs);
	}

	private sweepLoop(): void {
		if (this.sweep()) this.publish();
		this.sweepTimer = this.clock.setTimeout(() => this.sweepLoop(), SWEEP_MS);
	}

	/** A widget type that is kept while timers it started exist (the Recipe widget, design 4.2). */
	private hasTimers(w: WidgetInstance): boolean {
		if (!this.types.get(w.type)?.keepWhileTimers) return false;
		const timers = this.state.get("timers.items") ?? {};
		return Object.values(timers).some((t) => t.origin?.widgetId === w.id);
	}

	/** Drop kept widgets whose resume window has passed. */
	private sweep(): boolean {
		const now = this.clock.now();
		let changed = false;
		for (const w of [...this.instances.values()]) {
			if (
				w.status === "kept" &&
				(w.keptUntil ?? 0) <= now &&
				!this.hasTimers(w)
			) {
				this.instances.delete(w.id);
				changed = true;
			}
		}
		return changed;
	}

	/**
	 * Configured widgets that are set up (ADR-029): a launchable, built type, and every required
	 * capability resolves to an instance that exists. The dock and Apps show only these unless
	 * the `showUnavailableApps` setting is on.
	 */
	availableApps(): string[] {
		return this.setUpApps().map((w) => w.id);
	}

	private setUpApps(): ConfiguredWidget[] {
		const cw = this.configuredWidgets;
		if (!cw) return [];
		return cw
			.all()
			.filter((w) =>
				cw.isAvailable(w.id, this.settings.showUnprovidedElements),
			);
	}

	/** The apps in Apps that can be opened, in its order: set up, and not hidden. */
	offeredApps(): ConfiguredWidget[] {
		return this.setUpApps().filter((w) => !w.hidden);
	}

	// ---- Configured widgets (ADR-029) ---------------------------------------------------------

	private configuredWidgets: ConfiguredWidgets | null = null;

	/** Set once by the core, after the capability store exists. */
	setConfiguredWidgets(configured: ConfiguredWidgets): void {
		this.configuredWidgets = configured;
		this.state.subscribe("settings.widgets", () => this.publish(false), {
			immediate: false,
		});
		this.publish(false);
	}

	/** The instances a widget's mapped capability resolves to; undefined when not mapped. */
	sourcesFor(widgetId: string, capability: string): string[] | undefined {
		return this.resolvedSources(widgetId)?.[capability];
	}

	private resolvedSources(
		widgetId: string,
	): Record<string, string[]> | undefined {
		const w = this.instances.get(widgetId);
		if (!w) return undefined;
		if (w.element) return this.elementSources(w);
		return this.configuredWidgets?.resolve(this.configuredOf(w));
	}

	/** The app a glance-only type's element shows (ADR-034): its `app` setting, else its type's own. */
	private elementApp(w: WidgetInstance): string | undefined {
		if (!w.element || !this.types.get(w.type)?.configurable) return undefined;
		const chosen = this.elementOptions(w.id).app as
			readonly string[] | undefined;
		return chosen?.[0] ?? w.type;
	}

	/** An element's sources; none at all when its app is gone, never another app's. */
	private elementSources(
		w: WidgetInstance,
	): Record<string, string[]> | undefined {
		const app = this.elementApp(w);
		if (app === undefined) return undefined;
		const resolved = this.configuredWidgets?.resolve(app);
		if (resolved) return resolved;
		return Object.fromEntries(
			typeCapabilities(this.types.get(w.type)!).map((c) => [c, []]),
		);
	}

	/**
	 * Apply source changes to app instances (ADR-029). A configured widget that is gone takes its
	 * widgets with it. When a `prefer` mapping resolves to another instance than the widget last
	 * used, an open widget starts over and a kept one is discarded, because its ids belong to the
	 * old source. While every listed instance is down nothing changes: the widget shows its
	 * unavailable state and resumes when the source comes back. Returns whether anything changed.
	 */
	private reconcileSources(): boolean {
		const cw = this.configuredWidgets;
		if (!cw) return false;
		let changed = false;
		for (const w of [...this.instances.values()]) {
			if (w.element) continue;
			const configured = cw.get(this.configuredOf(w));
			// A type only core services open (the cast Media widget) has no configured widget.
			if (!configured && w.configured === undefined) continue;
			if (!configured) {
				// Its configured widget was removed: open or kept, it goes.
				if (w.status === "open") {
					const bandId = this.unplace(w.id);
					if (bandId) this.restoreTemplateElements(bandId);
				}
				this.instances.delete(w.id);
				this.events.emit("widget.closed", {
					widgetId: w.id,
					type: w.type,
					source: "core:configured",
				});
				changed = true;
				continue;
			}
			const resolved = cw.resolve(configured.id) ?? {};
			const recorded = { ...w.sources };
			let moved = false;
			let updated = false;
			for (const [capability, m] of Object.entries(configured.sources)) {
				if (m.mode !== "prefer") continue;
				const now = resolved[capability]?.[0];
				if (!now || recorded[capability] === now) continue;
				if (recorded[capability] !== undefined) moved = true;
				recorded[capability] = now;
				updated = true;
			}
			for (const capability of Object.keys(recorded))
				if (configured.sources[capability]?.mode !== "prefer") {
					delete recorded[capability];
					updated = true;
				}
			if (!updated) continue;
			changed = true;
			if (moved && w.status === "kept") {
				this.instances.delete(w.id);
				continue;
			}
			const next: WidgetInstance = { ...w, sources: recorded };
			if (Object.keys(recorded).length === 0) delete next.sources;
			if (moved) {
				next.generation = (w.generation ?? 0) + 1;
				next.resumed = false;
				delete next.snapshot;
				this.events.emit("widget.sourceChanged", {
					widgetId: w.id,
					type: w.type,
					configured: configured.id,
				});
			}
			this.instances.set(w.id, next);
		}
		return changed;
	}

	/** The settings of the element a widget is placed as, with defaults (ADR-025). */
	private elementOptions(widgetId: string): ElementOptions {
		const slot = this.current.bands
			.flatMap((b) => b.slots)
			.find((s) => s.widgetId === widgetId);
		const decls = this.types.get(this.instances.get(widgetId)?.type ?? "")
			?.element?.options;
		return decls ? resolveElementOptions(decls, slot?.options) : {};
	}

	private isVisible = (widgetId: string): boolean => {
		const w = this.instances.get(widgetId);
		if (!w) return false;
		const type = this.types.get(w.type);
		if (!type) return false;
		if (!w.element || this.settings.showUnprovidedElements) return true;
		const providers = this.state.get("plugins.providers") ?? {};
		const provided = (cap: string) => (providers[cap]?.length ?? 0) > 0;
		// The hub's own voice satellite needs no plugin (ADR-048).
		if (w.type === "assistant" && this.state.get("presence.satellite"))
			return true;
		if (!type.requires.every(provided)) return false;
		// Commute shows while a page it may show has something to show, or could have (ADR-034).
		if (w.type === "commute") {
			const app = this.elementApp(w)!;
			const pages = commutePages(this.elementOptions(widgetId));
			// An app that is gone stays chosen, and the element says so.
			if (this.configuredWidgets && !this.configuredWidgets.get(app))
				return pages.length > 0;
			return pages.some((p) =>
				this.configuredWidgets?.hasSource(app, COMMUTE_PAGES[p].capability),
			);
		}
		// Ambient timers and now playing collapse when nothing is running (design 8.1).
		// The timers element is always shown: with no timers it offers one-tap starts (design 8.1).
		if (w.type === "ambient-timers") return true;
		if (w.type === "now-playing")
			return (
				this.state.get("media.session")?.active === true ||
				!!this.state.get("media.nowPlaying")
			);
		return true;
	};

	private resolve() {
		return resolveLayout(this.current, {
			zones: applySplits(this.zones, this.current.splits),
			reachZones: this.zones,
			dockPx: this.settings.dockPx,
			canvasWidthPx: this.canvas.widthPx,
			isVisible: this.isVisible,
			showEmpty: this.editing !== null,
			expandedWidgetIds: new Set(
				[...this.instances.values()]
					.filter((w) => w.status === "open" && w.expanded && !w.element)
					.map((w) => w.id),
			),
			statusStripId: this.statusStripId(),
			isApp: (id) => this.instances.get(id)?.element === false,
			slotInfo: (slot) => slotInfo(this.types, this.instances, slot),
		});
	}

	/** Reach zones in effect: custom boundaries from settings, else from the mounting height. */
	private get zones(): ZoneSpans {
		const reach =
			this.state.get("settings.core")?.reachZones ??
			({ mode: "mounting" } as const);
		return effectiveZones(this.mounting, reach, this.sharedMinPx);
	}

	/** The panel's mounting: what setup recorded, else the defaults. */
	private get mounting(): Mounting {
		return this.mountingWith(this.state.get("settings.core")?.mounting);
	}

	/** The mounting the panel uses while none is recorded: the defaults for the display's shape. */
	mountingDefaults(): RecordedMounting {
		const { topEdgeCm, activeHeightCm } = this.mountingWith(null);
		return { topEdgeCm, activeHeightCm };
	}

	private mountingWith(recorded?: RecordedMounting | null): Mounting {
		return mountingFor(this.settings.mounting, this.canvas, recorded);
	}

	/** The canvas for the renderer's window shape; the layout follows when it changes. */
	setViewport(viewport: CanvasSize): CanvasSize {
		const next = canvasFor(viewport);
		if (
			next.widthPx !== this.canvas.widthPx ||
			next.heightPx !== this.canvas.heightPx
		) {
			this.canvas = next;
			this.publish(false);
		}
		return { ...this.canvas };
	}

	/** The dock, with every stop and dismiss control above it. */
	private get sharedMinPx(): number {
		return this.settings.dockPx + SHARED_MIN_ABOVE_DOCK_PX;
	}

	private statusStripId(): string {
		return elementId(this.current.templateId, APP_STATUS_BAND, "status");
	}

	/** The status strip above an expanded app exists only while an app is expanded. */
	private ensureStatusStrip(): void {
		const expanded = this.appBands().some((b) =>
			b.slots.some(
				(s) => s.widgetId && this.instances.get(s.widgetId)?.expanded,
			),
		);
		const id = this.statusStripId();
		for (const w of [...this.instances.values()])
			if (
				w.type === "status-strip" &&
				w.id.endsWith(`-${APP_STATUS_BAND}-status`) &&
				(!expanded || w.id !== id)
			)
				this.instances.delete(w.id);
		if (expanded)
			this.ensureElement(
				this.current.templateId,
				APP_STATUS_BAND,
				"status",
				"status-strip",
			);
	}

	private publish(persist = true): void {
		if (this.reconcileSources()) persist = true;
		for (const w of this.instances.values()) {
			const app = this.configuredOf(w);
			if (!w.element && w.lastUsedAt > (this.usedAt.get(app) ?? 0))
				this.usedAt.set(app, w.lastUsedAt);
		}
		this.ensureStatusStrip();
		const resolved = this.resolve();
		this.state.batch(() => {
			this.state.set("widgets.types", Object.fromEntries(this.types));
			this.state.set("widgets.available", this.availableApps());
			this.state.set("widgets.instances", Object.fromEntries(this.instances));
			this.state.set(
				"widgets.sources",
				Object.fromEntries(
					[...this.instances.values()]
						.filter((w) => !w.element || this.types.get(w.type)?.configurable)
						.map((w) => [w.id, this.resolvedSources(w.id) ?? {}]),
				),
			);
			this.state.set(
				"widgets.items",
				Object.fromEntries(
					[...this.instances.values()].flatMap((w) => {
						const app = this.elementApp(w);
						const items =
							app !== undefined
								? this.configuredWidgets?.get(app)?.items
								: undefined;
						return items ? [[w.id, items]] : [];
					}),
				),
			);
			this.state.set("layout.zones", this.zones);
			this.state.set("layout.templates", Object.fromEntries(this.templates));
			this.state.set("layout.current", this.current);
			this.state.set("layout.resolved", resolved);
			this.state.set("layout.targets", this.targets());
			this.state.set("layout.editing", this.editing);
			this.state.set("layout.dockPx", this.settings.dockPx);
			this.state.set("layout.mounting", this.mounting);
			this.state.set("layout.canvas", { ...this.canvas });
			this.state.set(
				"layout.resume",
				this.resumeSnapshot && this.resumeSnapshot.until > this.clock.now()
					? {
							templateId: this.resumeSnapshot.templateId,
							until: this.resumeSnapshot.until,
						}
					: null,
			);
		});
		if (persist) this.onChange?.(this.document());
	}
}
