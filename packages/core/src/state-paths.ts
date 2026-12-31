/**
 * The type published at each state path (packages/core/README.md, "State paths"), so that a
 * read and its owner's write agree. A path that may be absent says so with `| undefined`. A
 * path this map does not list reads as `unknown`.
 */
import type { AlarmRinging } from "./services/alarm-ringer";
import type { PendingConfirmation } from "./commands/confirmations";
import type { VoiceNamed } from "@skyhold/sdk";
import type { StatePath } from "./state";
import type {
	CurrentLayout,
	LayoutTemplate,
	ResolvedLayout,
	Target,
	ZoneSpans,
} from "./layout/types";
import type { Mounting } from "./layout/zones";
import type { CapabilityEntry } from "./plugins/capability-store";
import type { InstanceStatus } from "./plugins/host";
import type { AssistantView } from "./services/assistant";
import type { SatelliteView } from "./services/satellite";
import type { AudioOutputState } from "./services/audio-output";
import type { CastPrompt, CastSession } from "./services/cast";
import type { DisplayState } from "./services/display";
import type { HealthItem, HealthStatus } from "./services/health";
import type {
	AdminRemoteState,
	CredentialStorageState,
} from "./services/host-status";
import type { HubPlayerState } from "./services/hub-player";
import type { IdleState } from "./services/idle";
import type { Loudness } from "./services/loudness";
import type { Chime } from "./services/interrupt-chime";
import type { CastSource, NowPlaying } from "./services/media-control";
import type {
	ActiveNotification,
	NotificationHistory,
	PresentedNotifications,
} from "./services/notifications";
import type { SlideshowState } from "./services/photos";
import type { PinState } from "./services/pin";
import type { Settings } from "./services/settings";
import type { SoundFile } from "./services/sounds";
import type { SafeModeState, UpdatesState } from "./services/system";
import type { TimerSourceView } from "./services/timer-source";
import type { TimerSuggestion } from "./services/timer-suggestions";
import type { RecentTimer, Timer } from "./services/timers";
import type { VideoSession } from "./services/video";
import type { WifiNetwork } from "./services/wifi";
import type { WidgetType } from "./widgets/catalog";
import type { ConfiguredWidget, SourceItem } from "./widgets/configured";
import type { EditState, WidgetInstance } from "./widgets/model";
import type {
	WebNowPlaying,
	WebSoundControl,
	WebStatus,
	WebView,
} from "./widgets/web";

export interface StatePaths {
	"layout.templates": Record<string, LayoutTemplate>;
	"layout.current": CurrentLayout;
	"layout.resolved": ResolvedLayout;
	"layout.targets": Target[];
	"layout.zones": ZoneSpans;
	"layout.editing": EditState | null;
	"layout.dockPx": number;
	"layout.mounting": Mounting;
	"layout.canvas": { widthPx: number; heightPx: number };
	"layout.resume": { templateId: string; until: number } | null;
	"widgets.types": Record<string, WidgetType>;
	"widgets.instances": Record<string, WidgetInstance>;
	/** By widget id: capability to the instance ids its source mapping resolves to. */
	"widgets.sources": Record<string, Record<string, string[]>>;
	/** By widget id: capability to the items its app chose. */
	"widgets.items": Record<string, Record<string, SourceItem[]>>;
	"widgets.available": string[];
	/** By widget id: what an open app lists to choose from now, in its order. */
	"widgets.results": Record<string, VoiceNamed[]>;
	"widgets.web": Record<string, WebView>;
	"widgets.webStatus": Record<string, WebStatus>;
	"widgets.webSuspended": string[];
	/** Absent until the volume bridge first reports a fallback. */
	"widgets.webSound": WebSoundControl | undefined;
	/** By Photos element id; absent while the element is not on screen. */
	[slideshow: `widgets.slideshows.${string}`]: SlideshowState | undefined;
	display: DisplayState;
	"settings.core": Settings;
	"settings.pin": PinState;
	"settings.sounds": { files: SoundFile[] };
	"settings.widgets": Record<string, ConfiguredWidget>;
	"settings.audio": AudioOutputState;
	/** How loud each category plays now, 0 to 1. */
	"settings.loudness": Loudness;
	/** Null until the shell reports them. */
	"settings.credentials": CredentialStorageState | null;
	"settings.wifi": WifiNetwork | null;
	"settings.adminRemote": AdminRemoteState;
	"settings.updates": UpdatesState | null;
	"health.items": Record<string, HealthItem>;
	"health.overall": HealthStatus;
	"health.safeMode": SafeModeState;
	"notifications.active": ActiveNotification[];
	"notifications.presented": PresentedNotifications;
	"notifications.history": NotificationHistory;
	/** What alarm sounds now (ADR-044), or null. */
	"notifications.ringing": AlarmRinging | null;
	/** The chime of an interrupt while it sounds, else null. */
	"notifications.chime": Chime | null;
	"notifications.confirmations": PendingConfirmation[];
	"presence.idle": IdleState;
	/** Absent without a fresh presence provider. */
	"presence.occupied": boolean | undefined;
	/** Null while no voice assistant is set up. */
	"presence.assistant": AssistantView | null;
	/** The hub's own voice satellite (ADR-048); null without one. */
	"presence.satellite": SatelliteView | null;
	"plugins.providers": Record<string, string[]>;
	"plugins.instances": Record<string, InstanceStatus>;
	/**
	 * By instance id, then by the segments of the capability id (`spoken.library` nests), each
	 * provider's `CapabilityEntry`; absent until a provider publishes.
	 */
	"plugins.byInstance": Record<string, unknown> | undefined;
	/** By whole capability id: the selected provider's entry, absent while none provides it. */
	[capability: `plugins.capabilities.${string}`]: CapabilityEntry | undefined;
	/** By whole capability id, for capabilities that merge: every unrestricted provider's entry. */
	[merged: `plugins.merged.${string}`]:
		Record<string, CapabilityEntry> | undefined;
	"timers.items": Record<string, Timer>;
	"timers.recent": RecentTimer[];
	/** The ids of the timers that are alarms of the assistant's (ADR-051). */
	"timers.alarms": string[];
	"timers.suggestions": Record<string, TimerSuggestion>;
	/** Where the timers are kept, and why (ADR-049). */
	"timers.source": TimerSourceView;
	"media.session": MediaSession;
	"media.nowPlaying": NowPlaying | null;
	"media.cleared": Array<"hub" | "cast" | "web">;
	"media.castSource": CastSource | null;
	"media.cast": CastSession | null;
	"media.castPrompt": CastPrompt | null;
	"media.hubPlayer": HubPlayerState;
	"media.web": WebNowPlaying | null;
	"media.video": VideoSession | null;
}

/** What the hub itself plays. */
export type MediaSession =
	| {
			active: true;
			source: "web" | "video" | "cast" | "hub";
			title: string | null;
	  }
	| { active: false };

/** The type at `P`: from `StatePaths`, else `unknown`. */
export type StateValue<P extends StatePath> = P extends keyof StatePaths
	? StatePaths[P]
	: unknown;
