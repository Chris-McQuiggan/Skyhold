/**
 * The widget service's data (design 4.2, 8.1, ADR-015, ADR-024): widget instances, the edit and
 * resume state, layout settings, and the arguments and results of opening a widget.
 */
import type { VoiceApp, VoiceNamed, VoiceOpened } from "@skyhold/sdk";
import type { CallContext } from "../commands/registry";
import type {
	CurrentLayout,
	LayoutTemplate,
	OpenableZone,
	Zone,
} from "../layout/types";
import { DEFAULT_MOUNTING, type Mounting } from "../layout/zones";

export interface WidgetInstance {
	id: string;
	type: string;
	/**
	 * The configured widget it was opened from (ADR-029). Absent on layout elements; an app
	 * without one belongs to its type's default configured widget.
	 */
	configured?: string;
	/**
	 * The instance each `prefer`-mapped capability last resolved to, so a change of source can
	 * start the widget over (ADR-029). Kept while every listed instance is down.
	 */
	sources?: Record<string, string>;
	/** "open": placed in the current layout. "kept": closed or replaced, resumable. */
	status: "open" | "kept";
	/** Owned by the layout (clock, agenda, ...): replaced rather than kept, never closed. */
	element: boolean;
	openedAt: number;
	lastUsedAt: number;
	closedAt?: number;
	keptUntil?: number;
	expanded: boolean;
	holds: boolean;
	/** Small resume snapshot supplied by the widget. Never contains credentials. */
	snapshot?: unknown;
	/** Set when the instance was resumed, until the widget acknowledges it. */
	resumed?: boolean;
	/** Increases on Start over, so the renderer remounts the widget from scratch. */
	generation?: number;
}

export interface ResumeSnapshot {
	templateId: string;
	placements: Array<{ bandId: string; widgetId: string }>;
	until: number;
}

export interface EditState {
	startedAt: number;
	expiresAt: number;
	/** The last removal or reset can be undone until edit mode ends (ADR-024). */
	canUndo: boolean;
}

/** Most slots one band may be split into (ADR-024). */
export const MAX_SLOTS_PER_BAND = 3;

export interface LayoutSettings {
	mounting: Mounting;
	/** Height of the dock in canvas px; the dock sits at the bottom of the shared zone. */
	dockPx: number;
	/** Edit mode ends after this long without a layout change (design 4.2). */
	editIdleMs: number;
	/**
	 * Development aid: show elements whose capability has no provider, as placeholders, and offer
	 * apps that are not set up.
	 */
	showUnprovidedElements: boolean;
}

export const DEFAULT_LAYOUT_SETTINGS: LayoutSettings = {
	mounting: DEFAULT_MOUNTING,
	dockPx: 184,
	editIdleMs: 120_000,
	showUnprovidedElements: false,
};

export interface OpenArgs {
	/** A widget type: opens its default configured widget. One of `type` and `configured`. */
	type?: string;
	/** A configured widget id (ADR-029). */
	configured?: string;
	/** By voice, in place of those two: configured widget ids. It is the one of them last used. */
	among?: string[];
	target?: { targetId?: string; zone?: OpenableZone; bandId?: string };
	fresh?: boolean;
	/** Recipes: a `recipes` id or a recipe name (Mealie plugin D6). */
	recipe?: string;
	/**
	 * Recipes: a meal of today's plan, `today:<meal>` (Mealie plugin D6). With `recipe`, that one of
	 * the meal's recipes.
	 */
	meal?: string;
	/** Recipes, Music, Listen and web apps with a search: words to search for; opens on what is found. */
	search?: string;
	/** By voice, with `search`: play the first thing found, in a web app that can (ADR-050). */
	play?: true;
	/** Lists: the id of a list. */
	list?: string;
	/** Something that an app lists. Not for a command to give: `results.open` does. */
	item?: VoiceNamed;
}

/** `widget.open` arguments that belong to some types of app, rather than to placement. */
export const TYPE_ARGS = [
	"recipe",
	"meal",
	"search",
	"play",
	"list",
	"item",
] as const;
export type TypeArg = (typeof TYPE_ARGS)[number];

/** What an app opens on, worked out from the arguments of its type. */
export interface Opening extends Omit<VoiceOpened, "app"> {
	/** The app starts over, for one that takes up its snapshot only as it starts. */
	restart?: true;
	/** The app's snapshot, given the one it has. */
	snapshot(before: unknown): unknown;
	/** Once it is open: what came of the search that it was opened on. */
	after?(widgetId: string): Promise<Partial<Omit<VoiceOpened, "app">>>;
}

/** What a search of an app does, beside showing what is found. */
export type SearchOffer = Pick<VoiceApp, "finds" | "plays">;

/**
 * How a type of app reads its own `widget.open` arguments. `configured` is always given. Throws a
 * `CommandError` when they name nothing.
 */
export interface OpenResolver {
	takes: readonly TypeArg[];
	/**
	 * What a search of an app does, or nothing when it cannot be searched now. Without this, each app of
	 * a type that takes `search` can be.
	 */
	searchOffer?(configured: string): SearchOffer | undefined;
	resolve(
		args: OpenArgs & { configured: string },
		ctx: CallContext,
	): Promise<Opening> | Opening;
}

export interface OpenResult {
	widgetId: string;
	bandId: string;
	resumed: boolean;
	replaced: string[];
	/** What it opened on, when it was told. */
	opened?: VoiceOpened;
	/** Which app it was, by its configured widget id, when it was left to choose (`among`). */
	configured?: string;
}

/** A layout the administrator set as the one Reset to default puts back, instead of the shipped one. */
export interface LayoutDefault {
	template: LayoutTemplate;
	/** When the administrator set it (ms since the epoch). */
	setAt: number;
}

/** Persisted shape (resume survives a restart, design 4.2). */
export interface WidgetsDocument {
	templates: LayoutTemplate[];
	current: CurrentLayout;
	instances: Record<string, WidgetInstance>;
	/** The administrator's defaults by layout id; absent where the shipped layout is the default. */
	defaults?: Record<string, LayoutDefault>;
}

/** A layout's default as the admin remote shows it. */
export interface LayoutDefaultView {
	layoutId: string;
	kind: LayoutTemplate["kind"];
	/** Whether the administrator set the default; otherwise the shipped layout is the default. */
	custom: boolean;
	setAt: number | null;
	/** What Reset to default puts back. */
	default: LayoutTemplate;
	/** The layout the panel has saved now, including edits in progress. */
	saved: LayoutTemplate;
	/** Whether the panel's saved layout is the default. */
	savedIsDefault: boolean;
	/** Whether the default is the shipped layout. */
	defaultIsPackaged: boolean;
}

/**
 * `layout.insert`: a new element (`type`) or one of the layout's (`from`), put between the
 * elements of a band (`into`) or in a band of its own (`newBand`).
 */
export interface InsertArgs {
	type?: string;
	from?: { bandId: string; slotId: string };
	/** `index` counts the band's other elements, without the one being moved. */
	into?: { bandId: string; index: number };
	/** Before a band of that zone, or last in the zone. */
	newBand?: { zone: Zone; beforeBandId?: string };
}
