/**
 * Widget types known to the core. T1 types are first-party native widgets (design 4.2); the
 * renderer maps each type to a component. T2 and T3 types will be added from plugin manifests.
 */

import type { WebWidgetDecl } from "@skyhold/sdk";
import type { CapabilityId } from "../capabilities";
import type { ElementOptions, Zone } from "../layout/types";

/** One setting an element offers in edit mode (ADR-025). */
export type ElementOptionDecl =
	| { kind: "choice"; values: readonly string[]; default: string }
	| { kind: "toggle"; default: boolean }
	| { kind: "integer"; min: number; max: number; default: number }
	/** Distinct ids of things a capability provides, such as lists; kept while they are gone. */
	| { kind: "ids"; max: number; default: readonly string[] };

/** Longest id an `ids` setting holds: an instance id, a slash and a provider's own id. */
const MAX_OPTION_ID = 300;

function validOption(decl: ElementOptionDecl, value: unknown): boolean {
	if (decl.kind === "choice")
		return typeof value === "string" && decl.values.includes(value);
	if (decl.kind === "toggle") return typeof value === "boolean";
	if (decl.kind === "ids")
		return (
			Array.isArray(value) &&
			value.length <= decl.max &&
			new Set(value).size === value.length &&
			value.every(
				(id) =>
					typeof id === "string" && id.length > 0 && id.length <= MAX_OPTION_ID,
			)
		);
	return (
		Number.isInteger(value) &&
		(value as number) >= decl.min &&
		(value as number) <= decl.max
	);
}

/** An element's settings with defaults filled in; stored values that are no longer valid drop. */
export function resolveElementOptions(
	decls: Record<string, ElementOptionDecl>,
	stored: ElementOptions | undefined,
): ElementOptions {
	return Object.fromEntries(
		Object.entries(decls).map(([key, decl]) => [
			key,
			stored && validOption(decl, stored[key]) ? stored[key]! : decl.default,
		]),
	);
}

/** The first key in `patch` that the element does not declare or whose value is invalid. */
export function invalidElementOption(
	decls: Record<string, ElementOptionDecl> | undefined,
	patch: Record<string, unknown>,
): string | undefined {
	return Object.keys(patch).find((key) => {
		const decl = decls?.[key];
		return !decl || !validOption(decl, patch[key]);
	});
}

export type WidgetTier = "T1" | "T2" | "T3";

/**
 * A widget type that can be a layout element: shown in a layout without being opened by someone
 * (ADR-024). T2 plugin widgets declare the same shape in their `WidgetDecl` (`element`).
 */
export interface ElementDecl {
	/** Zones the element suits. Advice only: edit mode allows every zone, with a note. */
	recommendedZones: Zone[];
	/** Height at which its content fits without scrolling, in canvas px. */
	minHeightPx: number;
	/** Smallest width at which it still renders, in canvas px. */
	minWidthPx: number;
	/** Whether it can scroll, and whether new instances scroll by default. */
	scroll: "unsupported" | "off" | "on";
	/** One layout may show it more than once. */
	multiple: boolean;
	/** i18n key (in the "layout" namespace) explaining why another zone is not recommended. */
	zoneNoteKey?: string;
	/** Settings each placed element of this type has, chosen in edit mode (ADR-025). */
	options?: Record<string, ElementOptionDecl>;
}

export interface WidgetType {
	type: string;
	tier: WidgetTier;
	/** i18n key of the display name, in the "widgets" namespace. */
	labelKey: string;
	/** Icon name from the ui-kit icon set. */
	icon: string;
	/** Can be opened from the dock or Apps (false for layout-only elements such as the clock). */
	launchable: boolean;
	/**
	 * Glance only, but set up as an app on the admin remote (ADR-034): its placed elements take
	 * their data from the app their `app` setting names. Never in the dock, Apps or `widget.open`.
	 */
	configurable?: true;
	/**
	 * How long a closed or replaced instance is kept for resuming, in ms (design 4.2 Resume).
	 * 0 means not kept: glance widgets reopen on current data.
	 */
	resumeWindowMs: number;
	/**
	 * Kept beyond its resume window while timers it started exist, until they are finished and
	 * dismissed (the Recipe widget, design 4.2).
	 */
	keepWhileTimers?: boolean;
	/** Capabilities the widget needs. With no provider for one of them, the element is hidden. */
	requires: CapabilityId[];
	/**
	 * The app is offered only while there is data for it, not already when something that could provide
	 * it is set up.
	 */
	needsData?: boolean;
	/**
	 * Capabilities the widget uses when they are there and can do without (ADR-029). A
	 * configured widget may map them like required ones.
	 */
	optional?: CapabilityId[];
	/** Present when the type can be placed in a layout as an element (ADR-024). */
	element?: ElementDecl;
	/** A plugin's own name for a type it declares (T3), shown instead of `labelKey`. */
	name?: string;
	/** T3 (ADR-033): the plugin instance that declared it and its declaration. */
	web?: { instanceId: string; decl: WebWidgetDecl };
}

/** T3 type ids: `web-<instanceId>-<key>`, within the configured widget id limit of 64. */
export function webTypeId(instanceId: string, key: string): string | null {
	const id = `web-${instanceId}-${key}`;
	return /^[a-z0-9][a-z0-9-]{0,63}$/.test(id) ? id : null;
}

export const WEB_TYPE_PREFIX = "web-";

/** A T3 widget type from a plugin instance's declaration (ADR-033). */
export function webWidgetType(
	instanceId: string,
	decl: WebWidgetDecl,
): WidgetType | null {
	const type = webTypeId(instanceId, decl.key);
	if (!type) return null;
	return {
		type,
		tier: "T3",
		labelKey: "widgets.web",
		name: decl.name,
		icon: decl.icon ?? "apps",
		launchable: true,
		resumeWindowMs: decl.resumeWindowMs ?? 30 * 60_000,
		requires: [],
		web: { instanceId, decl },
	};
}

/** The Commute element's pages: what each shows, and the setting that turns it on (ADR-034). */
export const COMMUTE_PAGES = {
	times: { capability: "travel.time", option: "showTimes" },
	status: { capability: "transit.status", option: "showStatus" },
	departures: { capability: "transit.departures", option: "showDepartures" },
} as const satisfies Record<
	string,
	{ capability: CapabilityId; option: string }
>;
export type CommutePageId = keyof typeof COMMUTE_PAGES;

/** The pages an element may show, from its settings: one with the carousel off. */
export function commutePages(options: ElementOptions): CommutePageId[] {
	const all = Object.keys(COMMUTE_PAGES) as CommutePageId[];
	const page = (options.page ?? "times") as CommutePageId;
	if (options.carousel === false) return [page];
	return all.filter((p) => options[COMMUTE_PAGES[p].option] !== false);
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const t1 = (
	type: string,
	rest: Partial<WidgetType> & Pick<WidgetType, "icon">,
): WidgetType => ({
	type,
	tier: "T1",
	labelKey: `widgets.${type}`,
	launchable: false,
	resumeWindowMs: 0,
	requires: [],
	...rest,
});

const element = (
	recommendedZones: Zone[],
	rest: Partial<ElementDecl> & Pick<ElementDecl, "minHeightPx">,
): ElementDecl => ({
	recommendedZones,
	minWidthPx: 240,
	scroll: "off",
	multiple: false,
	...rest,
});

/**
 * The built-in widget catalog. Layout elements are bound to capabilities.
 */
export const BUILTIN_WIDGET_TYPES: readonly WidgetType[] = [
	// Starting minimum sizes; tune on the panel.
	t1("clock", {
		icon: "clock",
		element: element(["stretch", "adult"], {
			minHeightPx: 200,
			minWidthPx: 360,
			scroll: "unsupported",
		}),
	}),
	// Only in the working layout, which places it itself.
	t1("status-strip", { icon: "clock" }),
	t1("weather", {
		icon: "cloud",
		requires: ["weather.current"],
		element: element(["stretch", "adult"], {
			minHeightPx: 200,
			multiple: true,
			options: {
				// The page it starts on and goes back to: the weather now, or the coming days.
				defaultPage: {
					kind: "choice",
					values: ["now", "days"],
					default: "now",
				},
				// Off: it only shows its default page.
				turnPages: { kind: "toggle", default: true },
			},
		}),
	}),
	// Who answers by voice, and whether they listen, think or speak (ADR-047).
	t1("assistant", {
		icon: "microphone",
		requires: ["assistant.presence"],
		element: element(["stretch", "adult"], {
			minHeightPx: 160,
			minWidthPx: 160,
			scroll: "unsupported",
		}),
	}),
	t1("photos", {
		icon: "image",
		requires: ["photos"],
		launchable: true,
		resumeWindowMs: 30 * MINUTE,
		element: element(["adult"], {
			minHeightPx: 240,
			scroll: "unsupported",
		}),
	}),
	t1("agenda", {
		icon: "calendar",
		requires: ["calendar.events"],
		launchable: true,
		element: element(["stretch", "adult"], {
			minHeightPx: 320,
			scroll: "on",
			multiple: true,
			options: {
				view: {
					kind: "choice",
					values: ["agenda", "day", "week", "month"],
					default: "agenda",
				},
				monthTitles: { kind: "toggle", default: false },
				monthMinTitlePx: { kind: "integer", min: 10, max: 24, default: 12 },
			},
		}),
	}),
	// Pages of travel times, line status and departures (ADR-034, WidgetService.isVisible).
	t1("commute", {
		icon: "car",
		configurable: true,
		optional: Object.values(COMMUTE_PAGES).map((p) => p.capability),
		element: element(["stretch", "adult"], {
			minHeightPx: 240,
			multiple: true,
			options: {
				// Off: only `page`, whatever the page toggles say.
				carousel: { kind: "toggle", default: true },
				// The page shown with the carousel off, and first with it on.
				page: {
					kind: "choice",
					values: Object.keys(COMMUTE_PAGES),
					default: "times",
				},
				showTimes: { kind: "toggle", default: true },
				showStatus: { kind: "toggle", default: true },
				showDepartures: { kind: "toggle", default: true },
				rotate: { kind: "toggle", default: true },
				rotateSec: { kind: "integer", min: 5, max: 300, default: 15 },
				// Most trains shown for each board.
				departureRows: { kind: "integer", min: 1, max: 10, default: 3 },
				// The Commute app it shows; none: Commute's own.
				app: { kind: "ids", max: 1, default: [] },
			},
		}),
	}),
	t1("ambient-timers", {
		icon: "timer",
		element: element(["shared"], {
			minHeightPx: 200,
			minWidthPx: 360,
			zoneNoteKey: "layout.edit.notes.timers",
		}),
	}),
	t1("now-playing", {
		icon: "music",
		element: element(["adult", "shared"], {
			minHeightPx: 160,
			scroll: "unsupported",
			zoneNoteKey: "layout.edit.notes.controls",
		}),
	}),
	t1("lists", {
		icon: "list",
		requires: ["lists"],
		launchable: true,
		element: element(["adult", "shared"], {
			minHeightPx: 320,
			scroll: "on",
			options: {
				// Every list, including ones added later, or exactly those in `lists`.
				allLists: { kind: "toggle", default: true },
				lists: { kind: "ids", max: 100, default: [] },
				// Turn to the next list by itself.
				rotate: { kind: "toggle", default: true },
				rotateSec: { kind: "integer", min: 5, max: 300, default: 15 },
			},
		}),
	}),
	// The assistant's alarms and reminders (design 8.6).
	t1("reminders", {
		icon: "alarm",
		requires: ["reminders"],
		// An assistant may keep none, or not for this hub.
		needsData: true,
		launchable: true,
		element: element(["adult", "shared"], {
			minHeightPx: 200,
			// It shows as many as fit, and the app the rest.
			scroll: "unsupported",
		}),
	}),
	// The providers' cameras as refreshed stills (design 8.5).
	t1("cameras", {
		icon: "camera",
		requires: ["camera.stream"],
		launchable: true,
		element: element(["adult", "shared"], {
			// The still fills what its page dots leave: the smallest shared zone holds it.
			minHeightPx: 240,
			scroll: "unsupported",
			multiple: true,
			zoneNoteKey: "layout.edit.notes.controls",
			options: {
				// Every camera, including ones added later, or exactly those in `cameras`.
				allCameras: { kind: "toggle", default: true },
				cameras: { kind: "ids", max: 100, default: [] },
				// Turn to the next camera by itself.
				rotate: { kind: "toggle", default: true },
				rotateSec: { kind: "integer", min: 5, max: 300, default: 15 },
			},
		}),
	}),
	// Room switches from `entities` (design 8.1).
	t1("lights", {
		icon: "bulb",
		requires: ["entities"],
		launchable: true,
		resumeWindowMs: 0,
		element: element(["adult", "shared"], {
			minHeightPx: 160,
			scroll: "on",
			zoneNoteKey: "layout.edit.notes.controls",
		}),
	}),
	t1("recipes", {
		icon: "book",
		requires: ["recipes"],
		launchable: true,
		resumeWindowMs: 3 * HOUR,
		keepWhileTimers: true,
	}),
	t1("music", {
		icon: "music",
		launchable: true,
		resumeWindowMs: 24 * HOUR,
		requires: ["media.library"],
	}),
	// Films, series, recordings and Live TV (docs/plugins/jellyfin.md, Watch widget).
	t1("watch", {
		icon: "tv",
		launchable: true,
		resumeWindowMs: 24 * HOUR,
		requires: ["video.library"],
		optional: ["tv.live"],
	}),
	// Audiobooks and podcasts (docs/plugins/audiobookshelf.md, Listen widget); one per person.
	t1("listen", {
		icon: "headphones",
		launchable: true,
		resumeWindowMs: 24 * HOUR,
		requires: ["spoken.library"],
	}),
	t1("draw", { icon: "pen", launchable: true, resumeWindowMs: 30 * MINUTE }),
	// The Media widget for a cast video or picture (DLNA plugin, D2); opened only by a cast.
	t1("cast", { icon: "tv" }),
];
