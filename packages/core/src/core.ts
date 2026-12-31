/**
 * Assembles the headless core (design 3.1). The shell creates one core per hub instance and
 * supplies the persistence store and platform adapter; tests create one with defaults.
 */

import { BridgeSession } from "./bridge/server";
import { message } from "./services/health-text";
import type { BridgePort } from "./bridge/protocol";
import { systemClock, type Clock } from "./clock";
import {
	ConfirmationQueue,
	DEFAULT_CONFIRMATION_POLICY,
	type ConfirmationPolicy,
} from "./commands/confirmations";
import {
	CommandRegistry,
	type CallContext,
	type Channel,
	type CommandResult,
	type PluginGrants,
} from "./commands/registry";
import { EventBus } from "./events";
import { LogBuffer, type LogEntry, type Logger } from "./log";
import { nullPlatform, type PlatformAdapter } from "./platform";
import { DisplayService } from "./services/display";
import { HealthModel } from "./services/health";
import { SettingsService, type Settings } from "./services/settings";
import {
	DEFAULT_NOTIFICATION_POLICY,
	NotificationService,
	type NotificationHistoryDocument,
	type NotificationPolicy,
} from "./services/notifications";
import {
	DEFAULT_IDLE_POLICY,
	IdleService,
	type IdlePolicy,
} from "./services/idle";
import { ListsOpener, ListsService } from "./services/lists";
import { ListedTimers } from "./services/timer-list";
import { TimerSource } from "./services/timer-source";
import { TimerSuggestions } from "./services/timer-suggestions";
import { RecipeOpener } from "./services/recipes";
import { OpenRecipe } from "./services/open-recipe";
import { ResultsService } from "./services/results";
import { LibraryOpener } from "./services/search";
import {
	AlarmRinger,
	DEFAULT_ALARM_RING_POLICY,
	type AlarmRingPolicy,
} from "./services/alarm-ringer";
import { InterruptChime } from "./services/interrupt-chime";
import { MediaControlService } from "./services/media-control";
import { connectMediaSession } from "./services/media-session";
import {
	NowPlayingClear,
	type NowPlayingClearDocument,
} from "./services/now-playing-clear";
import { WipeService } from "./services/wipe";
import { SoundsService } from "./services/sounds";
import { EntitiesService } from "./services/entities";
import { HostStatusService } from "./services/host-status";
import { WifiService } from "./services/wifi";
import { SystemService, type SkippedUpdateDocument } from "./services/system";
import { CastService } from "./services/cast";
import { VideoService } from "./services/video";
import {
	AudioOutputService,
	type AudioOutputDocument,
} from "./services/audio-output";
import { busy } from "./services/busy";
import { Watchdog } from "./services/watchdog";
import { VoiceService } from "./services/voice";
import { AssistantService } from "./services/assistant";
import { SatelliteService, type SatelliteSettings } from "./services/satellite";
import { LoudnessService } from "./services/loudness";
import { WebWidgetService } from "./widgets/web";
import {
	HubPlayerService,
	type HubPlayerDocument,
} from "./services/hub-player";
import { PinService, type PinDocument } from "./services/pin";
import { PhotosService, type PhotosDocument } from "./services/photos";
import { RemindersService, type RemindersDocument } from "./services/reminders";
import { TimerService, type TimersDocument } from "./services/timers";
import { CapabilityStore } from "./plugins/capability-store";
import { MediaService } from "./plugins/media";
import { QueryService, splitId } from "./plugins/queries";
import { ConfiguredWidgets } from "./widgets/configured";
import {
	DEFAULT_SUPERVISION,
	PluginHost,
	type PluginLauncher,
	type SupervisionPolicy,
} from "./plugins/host";
import { StateTree } from "./state";
import {
	MemoryDocumentStore,
	type DocumentStore,
} from "./store/document-store";
import {
	DebouncedWriter,
	loadDocument,
	saveDocument,
	type DocumentType,
} from "./store/documents";
import type { LayoutSettings, WidgetsDocument } from "./widgets/model";
import { WidgetService } from "./widgets/service";

/** The notice that the core is held up (design 9). */
export const LAG_KEY = "core:lag";

export interface CoreOptions {
	/** MQTT and bridge instance id (default: hostname, supplied by the shell). */
	instanceId?: string;
	clock?: Clock;
	store?: DocumentStore;
	platform?: PlatformAdapter;
	grants?: PluginGrants;
	confirmationPolicy?: ConfirmationPolicy;
	layout?: Partial<LayoutSettings>;
	/** Mirror log entries somewhere else as well (for example stdout in development). */
	logSink?: (entry: LogEntry) => void;
	/** The process's CPU time so far in milliseconds, so a stall can say if it was working. */
	cpuMs?: () => number;
	/** Time spent in garbage collection so far in milliseconds, for the watchdog. */
	gcMs?: () => number;
	notificationPolicy?: Partial<NotificationPolicy>;
	/** How long alarms ring, and when they ring again (ADR-044). */
	alarmRingPolicy?: Partial<AlarmRingPolicy>;
	idlePolicy?: Partial<IdlePolicy>;
	/** Starts plugin instances (the shell's utility-process launcher, or a test double). */
	pluginLauncher?: PluginLauncher;
	supervision?: Partial<SupervisionPolicy>;
	/**
	 * Base of media URLs (ADR-019). Page-relative `/_media/` by default; the shell gives an
	 * absolute `skyhold://ui/_media/` when the page comes from a development server.
	 */
	mediaBaseUrl?: string;
	/** Offer first-time setup on a hub with nothing saved (the appliance, design 7.4). */
	offerSetup?: boolean;
	/** Live web views at once (design 4.2); 3 unless the host sets another number. */
	webViewCap?: number;
	/**
	 * What people may call a widget type in a language, for voice assistants (ADR-047), the name
	 * that the panel shows first; none for a type that has no text of its own. The shell has the
	 * locale files.
	 */
	widgetTypeNames?: (type: string, locale: string) => readonly string[];
	/** Debounce for persisted writes in ms (ADR-009). */
	persistDelayMs?: number;
}

const SETTINGS_DOC: DocumentType<Partial<Settings>> = {
	key: "settings",
	version: 1,
	migrations: {},
	isValid: (v): v is Partial<Settings> =>
		!!v && typeof v === "object" && !Array.isArray(v),
};

const WIDGETS_DOC: DocumentType<WidgetsDocument> = {
	key: "widgets",
	version: 1,
	migrations: {},
	isValid: (v): v is WidgetsDocument =>
		!!v &&
		typeof v === "object" &&
		Array.isArray((v as WidgetsDocument).templates) &&
		typeof (v as WidgetsDocument).instances === "object" &&
		Array.isArray((v as WidgetsDocument).current?.bands),
};

const PHOTOS_DOC: DocumentType<PhotosDocument> = {
	key: "photos",
	version: 1,
	migrations: {},
	isValid: (v): v is PhotosDocument =>
		!!v &&
		typeof v === "object" &&
		typeof (v as PhotosDocument).settings === "object",
};

/** An empty object means no PIN. */
const PIN_DOC: DocumentType<PinDocument | Record<string, never>> = {
	key: "pin",
	version: 1,
	migrations: {},
	isValid: (v): v is PinDocument | Record<string, never> =>
		!!v && typeof v === "object" && !Array.isArray(v),
};

const HUB_PLAYER_DOC: DocumentType<HubPlayerDocument> = {
	key: "hubPlayer",
	version: 1,
	migrations: {},
	isValid: (v): v is HubPlayerDocument =>
		!!v &&
		typeof v === "object" &&
		Array.isArray((v as HubPlayerDocument).queue),
};

/**
 * The notification center's history (ADR-038). It is about recent days, so like `AUDIO_DOC` it is
 * left out of `DOCUMENT_VERSIONS` and of backups.
 */
const NOTIFICATIONS_DOC: DocumentType<NotificationHistoryDocument> = {
	key: "notification-history",
	version: 1,
	migrations: {},
	isValid: (v): v is NotificationHistoryDocument =>
		!!v &&
		typeof v === "object" &&
		Array.isArray((v as NotificationHistoryDocument).items),
};

/** Which due reminders have been shown (ADR-051). Like the history, it is left out of backups. */
const REMINDERS_DOC: DocumentType<RemindersDocument> = {
	key: "reminders",
	version: 1,
	migrations: {},
	isValid: (v): v is RemindersDocument =>
		!!v &&
		typeof v === "object" &&
		Array.isArray((v as RemindersDocument).over),
};

/**
 * The update this hub skipped (ADR-045). It is about the version installed here, so like
 * `AUDIO_DOC` it is left out of `DOCUMENT_VERSIONS` and of backups.
 */
const SKIPPED_UPDATE_DOC: DocumentType<SkippedUpdateDocument> = {
	key: "skipped-update",
	version: 1,
	migrations: {},
	isValid: (v): v is SkippedUpdateDocument => {
		const version = (v as SkippedUpdateDocument | null)?.version;
		return version === null || typeof version === "string";
	},
};

const TIMERS_DOC: DocumentType<TimersDocument> = {
	key: "timers",
	version: 1,
	migrations: {},
	isValid: (v): v is TimersDocument =>
		!!v && typeof v === "object" && Array.isArray((v as TimersDocument).timers),
};

/**
 * This host's audio output. It is about the hardware here, so it is in no backup and no rollback
 * depends on it: it is left out of `DOCUMENT_VERSIONS`.
 */
const AUDIO_DOC: DocumentType<AudioOutputDocument> = {
	key: "audio-output",
	version: 1,
	migrations: {},
	isValid: (v): v is AudioOutputDocument => {
		if (!v || typeof v !== "object") return false;
		const doc = v as { chosen?: unknown; volume?: unknown };
		return (
			(doc.chosen === null || typeof doc.chosen === "string") &&
			(doc.volume === undefined ||
				doc.volume === null ||
				(typeof doc.volume === "number" &&
					Number.isFinite(doc.volume) &&
					doc.volume >= 0 &&
					doc.volume <= 100))
		);
	},
};

/**
 * How this hub's own voice satellite is set up (ADR-048). It is about the hardware here, so like
 * `AUDIO_DOC` it is left out of `DOCUMENT_VERSIONS` and of backups.
 */
const SATELLITE_DOC: DocumentType<SatelliteSettings> = {
	key: "satellite",
	version: 1,
	migrations: {},
	isValid: (v): v is SatelliteSettings => !!v && typeof v === "object",
};

/**
 * What has been paused, and cleared from Now playing, and since when. It is about this moment, so
 * like `AUDIO_DOC` it is left out of `DOCUMENT_VERSIONS`.
 */
const NOW_PLAYING_DOC: DocumentType<NowPlayingClearDocument> = {
	key: "now-playing",
	version: 1,
	migrations: {},
	isValid: (v): v is NowPlayingClearDocument =>
		!!v &&
		typeof v === "object" &&
		!!(v as NowPlayingClearDocument).paused &&
		typeof (v as NowPlayingClearDocument).paused === "object",
};

/**
 * The version of each core document this build reads (ADR-009). A backup holding a newer
 * version is refused, because this build could not load it.
 */
export const DOCUMENT_VERSIONS: Readonly<Record<string, number>> = {
	[SETTINGS_DOC.key]: SETTINGS_DOC.version,
	[WIDGETS_DOC.key]: WIDGETS_DOC.version,
	[PHOTOS_DOC.key]: PHOTOS_DOC.version,
	[PIN_DOC.key]: PIN_DOC.version,
	[TIMERS_DOC.key]: TIMERS_DOC.version,
	[HUB_PLAYER_DOC.key]: HUB_PLAYER_DOC.version,
};

/**
 * When the sound output is applied again after the display wakes (HDMI audio follows the picture),
 * each counted from the last. The later ones are for a display that is slow to offer its sound,
 * and are skipped once it has.
 */
const OUTPUT_AFTER_WAKE_MS = [3_000, 4_000, 8_000, 15_000];

export class Core {
	readonly instanceId: string;
	readonly clock: Clock;
	readonly state = new StateTree((error, path) =>
		this.log.error("State listener failed", { path, error }),
	);
	readonly events: EventBus;
	readonly logs: LogBuffer;
	readonly log: Logger;
	readonly commands: CommandRegistry;
	readonly confirmations: ConfirmationQueue;
	readonly health: HealthModel;
	readonly settings: SettingsService;
	readonly widgets: WidgetService;
	readonly display: DisplayService;
	readonly timers: TimerService;
	readonly notifications: NotificationService;
	readonly alarmRinger: AlarmRinger;
	private readonly chime: InterruptChime;
	readonly idle: IdleService;
	readonly capabilities: CapabilityStore;
	readonly plugins: PluginHost;
	readonly media: MediaService;
	readonly queries: QueryService;
	/** Configured widgets and source mapping (ADR-029). */
	readonly configuredWidgets: ConfiguredWidgets;
	readonly lists: ListsService;
	private readonly reminders: RemindersService;
	readonly suggestions: TimerSuggestions;
	private readonly listedTimers: ListedTimers;
	private readonly timerSource: TimerSource;
	readonly photos: PhotosService;
	readonly mediaControl: MediaControlService;
	/** Takes long-paused media out of Now playing. */
	readonly nowPlayingClear: NowPlayingClear;
	readonly wipe: WipeService;
	readonly pin: PinService;
	readonly sounds: SoundsService;
	readonly entities: EntitiesService;
	/** Host facts reported by the shell: credential storage and the admin remote. */
	readonly host: HostStatusService;
	/** The guest Wi-Fi network (design 7.4); the shell supplies it. */
	readonly wifi: WifiService;
	/** Skyhold updates (ADR-026); the shell supplies the updater. */
	readonly system: SystemService;
	/** The cast session from cast target plugins (DLNA). */
	readonly cast: CastService;
	/** The hub's own player (ADR-030). */
	readonly hubPlayer: HubPlayerService;
	/** The hub's native video session (Watch widget). */
	readonly video: VideoService;
	/** T3 web widgets: the views the shell should show, and what it reports (ADR-033). */
	readonly web: WebWidgetService;
	/** Requests made by voice, and what voice assistants are told (ADR-047). */
	readonly voice: VoiceService;
	private readonly assistant: AssistantService;
	/** The hub's own voice satellite (ADR-048), which the shell connects. */
	readonly satellite: SatelliteService;
	private readonly loudness: LoudnessService;
	private readonly watchdog: Watchdog;
	private readonly offerSetup: boolean;
	readonly audioOutput: AudioOutputService;
	private readonly store: DocumentStore;
	private readonly writer: DebouncedWriter;
	private readonly sessions = new Set<BridgeSession>();
	private started = false;

	constructor(options: CoreOptions = {}) {
		this.instanceId = options.instanceId ?? "skyhold";
		this.clock = options.clock ?? systemClock;
		const now = () => this.clock.now();
		this.logs = new LogBuffer(1000, now, options.logSink ?? null);
		this.log = this.logs.logger("core");
		this.events = new EventBus(now, (error, event) =>
			this.log.error("Event listener failed", { type: event.type, error }),
		);
		this.store = options.store ?? new MemoryDocumentStore(now);
		this.writer = new DebouncedWriter(options.persistDelayMs ?? 500);
		this.commands = new CommandRegistry(
			this.log.child("commands"),
			options.grants,
		);
		this.confirmations = new ConfirmationQueue(
			this.commands,
			this.state,
			this.events,
			this.clock,
			options.confirmationPolicy ?? DEFAULT_CONFIRMATION_POLICY,
		);
		this.commands.setConfirmationGate(this.confirmations);
		this.health = new HealthModel(this.state, now);
		this.settings = new SettingsService(this.state, this.events);
		this.widgets = new WidgetService(
			this.state,
			this.events,
			this.clock,
			this.log.child("widgets"),
			options.layout,
		);
		// Reach zones are a setting, but only the layout knows whether its bands still fit.
		this.settings.addValidator((next, patch) => {
			if (patch.reachZones || patch.mounting !== undefined)
				this.widgets.validateZones(next.reachZones, next.mounting);
			this.configuredWidgets.validate(next, patch);
		});
		this.display = new DisplayService(
			this.state,
			this.events,
			options.platform ?? nullPlatform,
			this.log.child("display"),
		);

		this.timers = new TimerService(
			this.instanceId,
			this.state,
			this.events,
			this.clock,
			this.log.child("timers"),
		);

		this.confirmations.registerCommands();
		this.timers.registerCommands(this.commands);
		this.notifications = new NotificationService(
			this.state,
			this.events,
			this.clock,
			{
				...DEFAULT_NOTIFICATION_POLICY,
				...options.notificationPolicy,
			},
		);
		this.notifications.registerCommands(this.commands);
		this.wireTimerAlarms();
		this.alarmRinger = new AlarmRinger(this.state, this.clock, {
			...DEFAULT_ALARM_RING_POLICY,
			...options.alarmRingPolicy,
		});
		this.chime = new InterruptChime(this.state, this.clock, this.events, () => {
			const { power, path } = this.display.current();
			// Software dimming leaves the display, and its sound, on.
			return path !== "software" && (power === "off" || this.outputSettling);
		});
		this.wireAlertWake();
		this.wireOutputAfterWake();
		this.idle = new IdleService(
			this.state,
			this.clock,
			this.widgets,
			this.display,
			this.events,
			{
				...DEFAULT_IDLE_POLICY,
				...options.idlePolicy,
			},
		);
		this.idle.registerCommands(this.commands);
		this.settings.registerCommands(this.commands);
		this.widgets.registerCommands(this.commands);
		this.display.registerCommands(this.commands);
		this.capabilities = new CapabilityStore(
			this.state,
			now,
			this.log.child("capabilities"),
		);
		this.plugins = new PluginHost(
			options.pluginLauncher ??
				(() => {
					throw new Error("No plugin launcher configured");
				}),
			this.state,
			this.capabilities,
			this.commands,
			this.health,
			this.clock,
			this.log.child("plugins"),
			{ ...DEFAULT_SUPERVISION, ...options.supervision },
			this.instanceId,
		);
		this.plugins.registerCommands(this.commands);
		this.media = new MediaService(
			this.plugins,
			this.log.child("media"),
			options.mediaBaseUrl,
		);
		this.queries = new QueryService(
			this.plugins,
			this.capabilities,
			this.media,
			this.log.child("queries"),
		);
		this.capabilities.setTransform((instanceId, capability, data) =>
			this.queries.mapState(instanceId, capability, data),
		);
		this.configuredWidgets = new ConfiguredWidgets(
			this.state,
			this.settings,
			this.capabilities,
			() => this.widgets.typeList(),
		);
		this.widgets.setConfiguredWidgets(this.configuredWidgets);
		this.queries.setWidgetSources((widgetId, capability) =>
			this.widgets.sourcesFor(widgetId, capability),
		);
		this.lists = new ListsService(
			this.plugins,
			this.capabilities,
			this.log.child("lists"),
		);
		this.lists.registerCommands(this.commands);
		this.reminders = new RemindersService({
			state: this.state,
			events: this.events,
			log: this.log.child("reminders"),
			now,
			plugins: this.plugins,
			capabilities: this.capabilities,
			notifications: this.notifications,
			chime: this.chime,
			wake: () => this.wakeForAlert(),
		});
		this.reminders.registerCommands(this.commands);
		this.listedTimers = new ListedTimers({
			state: this.state,
			clock: this.clock,
			log: this.log.child("timers"),
			timers: this.timers,
			plugins: this.plugins,
		});
		this.timerSource = new TimerSource({
			state: this.state,
			clock: this.clock,
			listed: this.listedTimers,
			plugins: this.plugins,
		});
		this.suggestions = new TimerSuggestions(
			this.state,
			this.clock,
			this.timers,
			this.log.child("timers"),
		);
		this.suggestions.registerCommands(this.commands);
		this.plugins.onTimerSuggestion = (instanceId, params) =>
			this.suggestions.suggest(instanceId, params);
		const sourcesOf = (configured: string) =>
			this.configuredWidgets.resolve(configured);
		this.widgets.setOpenResolver(
			"recipes",
			new RecipeOpener(this.capabilities, this.queries, this.clock, sourcesOf),
		);
		const lists = new ListsOpener(this.capabilities, sourcesOf);
		this.widgets.setOpenResolver("lists", lists);
		// Books and podcasts are in both kinds of library, and Listen is made for them.
		for (const [type, library, finds] of [
			["music", "media.library", ["music", "book", "podcast"]],
			["listen", "spoken.library", ["book", "podcast"]],
		] as const)
			this.widgets.setOpenResolver(
				type,
				new LibraryOpener(
					library,
					[...finds],
					this.capabilities,
					this.queries,
					this.clock,
					sourcesOf,
				),
			);
		const recipe = new OpenRecipe(this.state, this.widgets, this.queries);
		recipe.registerCommands(this.commands);
		this.queries.onAnswer = (query, result) => recipe.learn(query, result);
		this.suggestions.appShowing = (id) => recipe.showing(id);
		const results = new ResultsService(this.state, this.widgets);
		results.registerCommands(this.commands);
		this.photos = new PhotosService(
			this.state,
			this.clock,
			this.widgets,
			this.capabilities,
			this.queries,
			this.log.child("photos"),
		);
		this.photos.registerCommands(this.commands);
		this.mediaControl = new MediaControlService(
			this.state,
			this.plugins,
			this.capabilities,
			this.log.child("media"),
		);
		this.mediaControl.registerCommands(this.commands);
		this.wipe = new WipeService(
			this.clock,
			this.events,
			this.display,
			this.notifications,
		);
		this.wipe.registerCommands(this.commands);
		this.pin = new PinService(this.state, this.clock, this.log.child("pin"));
		this.pin.registerCommands(this.commands);
		this.sounds = new SoundsService(this.state);
		this.entities = new EntitiesService(
			this.state,
			this.plugins,
			this.capabilities,
			this.pin,
			this.log.child("entities"),
		);
		this.entities.registerCommands(this.commands);
		this.host = new HostStatusService(this.state);
		this.wifi = new WifiService(this.state);
		this.wifi.registerCommands(this.commands);
		this.system = new SystemService(this.state);
		this.system.registerCommands(this.commands);
		this.cast = new CastService(
			this.state,
			this.events,
			this.clock,
			this.media,
			this.widgets,
			this.log.child("cast"),
		);
		this.cast.registerCommands(this.commands);
		this.wireCast();
		this.wireSettingsChanges();
		this.hubPlayer = new HubPlayerService(
			this.state,
			this.events,
			this.clock,
			this.queries,
			this.plugins,
			this.log.child("hub-player"),
			this.media,
		);
		this.hubPlayer.registerCommands(this.commands);
		this.wireListenEnd();
		this.video = new VideoService(
			this.state,
			this.events,
			this.clock,
			this.queries,
			this.plugins,
			this.capabilities,
			this.log.child("video"),
		);
		this.video.registerCommands(this.commands);
		this.web = new WebWidgetService(
			this.state,
			this.events,
			this.widgets,
			this.configuredWidgets,
			this.log.child("web"),
			this.clock,
			options.webViewCap,
		);
		this.web.registerCommands(this.commands);
		this.wireWebWidgets(results);
		this.audioOutput = new AudioOutputService(
			this.state,
			(options.platform ?? nullPlatform).audio,
			this.log.child("audio"),
		);
		this.audioOutput.registerCommands(this.commands);
		// One Media volume for every hub source (ADR-036): a cast sender reads and sets it.
		this.cast.mediaVolume = () => this.audioOutput.mediaVolume();
		this.cast.setMediaVolume = (level) =>
			this.audioOutput.setCategory("media", level);
		// Whoever sets how loud it is wants to hear it, so a mute ends. A cast sender may say again
		// what the level is, which changes nothing.
		this.audioOutput.onMediaVolumeSet = () => this.mediaControl.mute(false);
		this.audioOutput.onMediaVolume = () => {
			this.mediaControl.mute(false);
			this.cast.mediaVolumeChanged();
		};
		this.offerSetup = options.offerSetup === true;
		this.watchdog = this.createWatchdog(options);
		this.nowPlayingClear = new NowPlayingClear(this.state, this.clock);
		this.nowPlayingClear.registerCommands(this.commands);
		this.wireNowPlayingClear();
		const media = connectMediaSession(this);
		this.audioOutput.hubPlays = media.playing;
		this.loudness = new LoudnessService(this.state, this.clock);
		const notificationSounds = () =>
			this.alarmRinger.notificationRings() || this.chime.sounds();
		this.notifications.silence = () => {
			if (!notificationSounds()) return false;
			this.alarmRinger.silence();
			this.chime.silence();
			return true;
		};
		this.voice = new VoiceService({
			state: this.state,
			events: this.events,
			clock: this.clock,
			commands: this.commands,
			plugins: this.plugins,
			widgets: this.widgets,
			media,
			recipe,
			results: () => results.current(),
			lists: (configured) => lists.shownBy(configured),
			sounding: () => ({
				timers: this.alarmRinger.ringingTimers(),
				notifications: notificationSounds(),
			}),
			typeNames: options.widgetTypeNames ?? (() => []),
		});
		this.assistant = new AssistantService(
			this.state,
			this.clock,
			(categories) => this.loudness.lower(categories),
		);
		const ask = (commandId: string, args: object) =>
			void this.commands.invoke(commandId, args, {
				channel: "ui",
				source: "core:satellite",
			});
		this.satellite = new SatelliteService({
			state: this.state,
			clock: this.clock,
			follow: (satellite) => this.assistant.follow(satellite),
			playing: media.playing,
			hush: (hushed) => this.loudness.hush(hushed),
			wake: () => ask("display.wake", {}),
			dismiss: (timerId) => ask("timer.dismiss", { timerId }),
		});
		this.satellite.registerCommands(this.commands);
		this.wireVoice();
	}

	/** Load persisted documents and start timers. */
	start(): void {
		if (this.started) return;
		this.started = true;
		let saved = false;
		this.load(SETTINGS_DOC, (v) => {
			saved = true;
			this.settings.restore(v);
		});
		this.logs.setMinLevel(this.settings.get().logLevel);
		this.load(WIDGETS_DOC, (v) => {
			saved = true;
			this.widgets.restore(v);
		});
		// Not when saved data could not be read: that hub is not new.
		if (this.offerSetup && !saved && this.storeIsEmpty())
			this.settings.markNew();
		this.load(TIMERS_DOC, (v) => {
			this.timers.restore(v);
			this.listedTimers.restore(v.list);
		});
		// Before the hub player, whose paused queue it knows about.
		this.load(NOW_PLAYING_DOC, (v) => this.nowPlayingClear.restore(v));
		this.load(HUB_PLAYER_DOC, (v) => this.hubPlayer.restore(v));
		this.load(PHOTOS_DOC, (v) => this.photos.restore(v));
		this.load(
			PIN_DOC,
			(v) => "hash" in v && this.pin.restore(v as PinDocument),
		);
		this.load(AUDIO_DOC, (v) => this.audioOutput.restore(v));
		this.load(SATELLITE_DOC, (v) => this.satellite.restore(v));
		this.load(NOTIFICATIONS_DOC, (v) => this.notifications.restore(v));
		this.load(REMINDERS_DOC, (v) => this.reminders.restore(v));
		this.load(SKIPPED_UPDATE_DOC, (v) => this.system.restore(v));
		// Timers that finished before a restart still need their alarm.
		for (const t of this.timers.list())
			if (t.state === "finished") this.raiseTimerAlarm(t.id, t.label);
		// Timer transitions are written immediately, not debounced (ADR-009).
		const saveTimers = () =>
			this.persist(
				TIMERS_DOC,
				{ ...this.timers.document(), list: this.listedTimers.document() },
				true,
			);
		this.timers.setPersistence(saveTimers);
		this.listedTimers.setPersistence(saveTimers);
		this.hubPlayer.setPersistence((v) => this.persist(HUB_PLAYER_DOC, v));
		this.nowPlayingClear.setPersistence((v) =>
			this.persist(NOW_PLAYING_DOC, v),
		);
		this.audioOutput.setPersistence((v) => this.persist(AUDIO_DOC, v));
		this.satellite.setPersistence((v) => this.persist(SATELLITE_DOC, v));
		this.notifications.setPersistence((v) =>
			this.persist(NOTIFICATIONS_DOC, v),
		);
		this.reminders.setPersistence((v) => this.persist(REMINDERS_DOC, v));
		this.system.setPersistence((v) => this.persist(SKIPPED_UPDATE_DOC, v));
		this.settings.setPersistence((v) => this.persist(SETTINGS_DOC, v));
		this.widgets.setPersistence((v) => this.persist(WIDGETS_DOC, v));
		this.photos.setPersistence((v) => this.persist(PHOTOS_DOC, v));
		this.pin.setPersistence((v) => this.persist(PIN_DOC, v ?? {}, true));
		this.widgets.start();
		this.photos.start();
		this.idle.start();
		this.watchdog.start();
		this.timerSource.start();
		this.reminders.start();
		void this.audioOutput.refresh();
		this.health.report("core", "core", "ok");
		this.log.info("Core started", { instanceId: this.instanceId });
	}

	/**
	 * Stop for the process to end (design 9): what is playing on the hub sends its place first,
	 * and plugins are given their grace to finish (an open Audiobookshelf session is closed with
	 * its place), within `limitMs` in all.
	 */
	async shutdown(limitMs = 5_000): Promise<void> {
		const within = (p: Promise<unknown>, ms: number) =>
			Promise.race([
				p,
				new Promise<void>((r) => this.clock.setTimeout(() => r(), ms)),
			]);
		await within(this.hubPlayer.finalReport(), Math.min(2_000, limitMs / 2));
		this.stop();
		await within(this.stopping, limitMs / 2);
	}

	private stopping: Promise<void> = Promise.resolve();

	stop(): void {
		for (const session of [...this.sessions]) session.close();
		this.widgets.dispose();
		this.timerSource.dispose();
		this.listedTimers.dispose();
		this.timers.dispose();
		this.photos.dispose();
		this.wipe.dispose();
		this.nowPlayingClear.dispose();
		this.watchdog.stop();
		this.voice.dispose();
		this.satellite.dispose();
		this.assistant.dispose();
		this.loudness.dispose();
		this.alarmRinger.dispose();
		this.reminders.dispose();
		this.chime.dispose();
		this.clock.clearTimeout(this.outputTimer);
		this.notifications.dispose();
		this.idle.dispose();
		this.stopping = this.plugins.stopAll().catch(() => {});
		this.confirmations.dispose();
		this.writer.flush();
		this.started = false;
	}

	/** Write pending debounced documents now (before a backup reads the database). */
	flushPersistence(): void {
		this.writer.flush();
	}

	invoke<R = unknown>(
		commandId: string,
		args: unknown,
		ctx: CallContext,
	): Promise<CommandResult<R>> {
		return this.commands.invoke<R>(commandId, args, ctx);
	}

	/** Serve a client over a port. The caller decides the channel; the client cannot. */
	connect(
		port: BridgePort,
		channel: Channel,
		source: string = channel,
	): () => void {
		const session = new BridgeSession(port, {
			instanceId: this.instanceId,
			channel,
			source,
			state: this.state,
			events: this.events,
			commands: this.commands,
			queries: this.queries,
			log: this.log.child("bridge"),
		});
		this.sessions.add(session);
		return () => {
			session.close();
			this.sessions.delete(session);
		};
	}

	/** What voice assistants ask for, and what they say of themselves (ADR-047). */
	private wireVoice(): void {
		this.plugins.onVoice = (id, commandId, args) =>
			this.voice.invoke(id, commandId, args);
		this.plugins.onVoiceWords = (id, words) => this.assistant.hear(id, words);
		this.plugins.onVoiceWait = (ms) => this.satellite.waitFor(ms);
		this.plugins.onVoiceAssistant = (id) => {
			this.assistant.forget(id);
			this.voice.greet(id);
		};
		this.plugins.onRemoved = (id) => {
			this.cast.forget(id);
			this.assistant.forget(id);
		};
	}

	/** The cast service's hooks into the plugin host, the settings and the display (ADR-022). */
	private wireCast(): void {
		this.cast.castCap = () => this.settings.get().audioProcessing.castMaxVolume;
		this.cast.sendStatus = (id, status) =>
			this.plugins.notify(id, "cast.status", status);
		this.cast.sendSkip = (id) => this.plugins.notify(id, "cast.skip", {});
		this.cast.castTargets = () => this.plugins.ofKind("cast-target");
		this.plugins.onCastTarget = (id) => this.cast.greet(id);
		this.cast.wake = () =>
			void this.commands.invoke(
				"display.wake",
				{},
				{
					channel: "ui",
					source: "core:cast",
				},
			);
		this.plugins.onCast = (id, method, params) =>
			this.cast.receive(id, method, params);
		this.plugins.onCastAuthorise = (id, params) =>
			this.cast.authorise(id, params);
	}

	/** Settings that take effect outside their own service: the cast volume cap and the log level. */
	private wireSettingsChanges(): void {
		this.events.on("settings.changed", (e) => {
			const keys = (e.data as { keys?: string[] }).keys;
			if (keys?.includes("audioProcessing")) this.cast.capChanged();
			if (keys?.includes("logLevel"))
				this.logs.setMinLevel(this.settings.get().logLevel);
		});
	}

	/**
	 * A Listen widget closed (not minimised): the book it shows ends, unless another Listen
	 * widget, open or minimised, shows the same person's library.
	 */
	private wireListenEnd(): void {
		this.events.on("widget.closed", (e) => {
			const d = e.data as {
				type?: string;
				sources?: Record<string, string[]>;
			};
			const item = this.hubPlayer.current();
			if (d.type !== "listen" || item?.source !== "spoken") return;
			const instanceId = splitId(item.id)?.instanceId;
			// The person's library a Listen widget shows: its mapping's first reachable instance,
			// or without one, the library the hub picks.
			const shown = (mapped: string[] | undefined) =>
				mapped === undefined
					? this.capabilities.selectedProvider("spoken.library")
					: (mapped.find((i) => this.capabilities.isReachable(i)) ?? mapped[0]);
			if (
				!instanceId ||
				shown(d.sources?.["spoken.library"]) !== instanceId ||
				this.widgets.showsSource("listen", "spoken.library", instanceId, shown)
			)
				return;
			void this.hubPlayer.end();
		});
	}

	/**
	 * Web widgets report their health, and find their pages through the plugin host (ADR-033). What a
	 * page lists is read only while voice may use it (ADR-050).
	 */
	private wireWebWidgets(results: ResultsService): void {
		this.web.search.onListed = (id, items) => results.show(id, items);
		this.web.listsAreUsed = () =>
			this.plugins
				.ofKind("voice")
				.some((id) =>
					["widget.open", "results.open"].some((command) =>
						this.plugins.isGranted(id, command),
					),
				);
		this.web.onHealth = (instanceId, problem) =>
			problem
				? this.health.report(`web:${instanceId}`, "view", "degraded", [problem])
				: this.health.clear(`web:${instanceId}`);
		this.web.pageOf = (instanceId, id) => this.plugins.webPage(instanceId, id);
	}

	/** Design 9: notice when the core is held up, and say what ran meanwhile. */
	private createWatchdog(options: CoreOptions): Watchdog {
		return new Watchdog({
			clock: this.clock,
			...(options.cpuMs ? { cpuMs: options.cpuMs } : {}),
			...(options.gcMs ? { gcMs: options.gcMs } : {}),
			onLag: (lagMs, window) => {
				this.log.warn("The core was held up", {
					lagMs,
					...(window.cpuMs !== undefined ? { cpuMs: window.cpuMs } : {}),
					...(window.gcMs !== undefined ? { gcMs: window.gcMs } : {}),
				});
				this.log.debug("What ran while the core was held up", {
					work: busy.during(window.from, window.to),
					messages: busy.counted(window.from, window.to),
				});
			},
			onChange: (slow) => this.reportLag(slow),
		});
	}

	/** Clearing Now playing stops what it shows (design 4.7), and follows each player. */
	private wireNowPlayingClear(): void {
		this.nowPlayingClear.onCleared = () => this.mediaControl.refresh();
		this.nowPlayingClear.stopCast = () =>
			this.cast.transport("stop", undefined, "hub");
		this.nowPlayingClear.stopWeb = (id) => this.web.stopMedia(id);
		this.nowPlayingClear.endHub = (item) => {
			if (this.hubPlayer.current()?.id === item) void this.hubPlayer.end();
		};
		this.mediaControl.cleared = (id, item, playing) =>
			this.nowPlayingClear.observePlayer(id, item, playing);
	}

	private wakeForAlert(): void {
		void this.commands.invoke(
			"display.wake",
			{},
			{ channel: "ui", source: "core:notifications" },
		);
	}

	/**
	 * An alarm or interrupt turns the display on (design 4.4, qualification check 8.10): a doorbell
	 * or a finished timer must be seen, whatever turned the display off. A ring again of one
	 * already showing updates it in place, and wakes it too. So does an alarm that rings again
	 * after going quiet, and one still ringing when a command turns the display off: a panel's
	 * sound may go with its picture (ADR-044).
	 */
	private wireAlertWake(): void {
		const wake = () => this.wakeForAlert();
		const alert = (e: { data: unknown }) => {
			const urgency = (e.data as { urgency?: string }).urgency;
			if (urgency === "alarm" || urgency === "interrupt") wake();
		};
		this.events.on("notification.raised", alert);
		this.events.on("notification.updated", alert);
		this.alarmRinger.onRingAgain = wake;
		this.events.on("display.slept", () => {
			if (this.alarmRinger.ringing()) wake();
		});
	}

	private outputTimer: unknown = undefined;
	/** The display was turned on, and its own sound may not be back. */
	private outputSettling = false;

	/**
	 * A display's own sound (HDMI) goes while the display is off: once it is back, the chosen
	 * output is applied again. How long that takes depends on the display, so it is tried until
	 * the output is there. An interrupt that came meanwhile then chimes once more.
	 */
	private wireOutputAfterWake(): void {
		const settled = () => {
			this.outputSettling = false;
			this.chime.outputBack();
		};
		const attempt = (n: number) => {
			const wait = OUTPUT_AFTER_WAKE_MS[n];
			if (wait === undefined) return settled();
			this.outputTimer = this.clock.setTimeout(() => {
				void this.audioOutput.refresh().then(() => {
					if (this.display.current().power === "off") return;
					if (this.audioOutput.ready()) settled();
					else attempt(n + 1);
				});
			}, wait);
		};
		this.events.on("display.woke", () => {
			this.clock.clearTimeout(this.outputTimer);
			this.outputSettling = true;
			attempt(0);
		});
		this.events.on("display.slept", () =>
			this.clock.clearTimeout(this.outputTimer),
		);
	}

	/** A finished timer raises an alarm (design 4.5); dismissing or cancelling ends it. */
	private wireTimerAlarms(): void {
		this.events.on("timer.finished", (e) => {
			const { timerId, label } = e.data as { timerId: string; label?: string };
			this.raiseTimerAlarm(timerId, label);
		});
		for (const type of [
			"timer.dismissed",
			"timer.cancelled",
			"timer.restarted",
		]) {
			this.events.on(type, (e) =>
				this.notifications.dismissKey(
					`timer:${(e.data as { timerId: string }).timerId}`,
				),
			);
		}
	}

	/** Design 9: the core is held up often enough for someone to know. */
	private reportLag(slow: boolean): void {
		if (slow) {
			this.health.report("core", "core", "degraded", [
				message("problems.core.slow"),
			]);
			this.notifications.raise(
				// The renderer words it, from the key.
				{ key: LAG_KEY, urgency: "notice", title: "Running slowly" },
				{ channel: "ui", source: "core:watchdog" },
			);
		} else {
			this.health.report("core", "core", "ok");
			this.notifications.dismissKey(LAG_KEY);
		}
	}

	private raiseTimerAlarm(timerId: string, label: string | undefined): void {
		this.notifications.raise(
			{
				key: `timer:${timerId}`,
				urgency: "alarm",
				title: label ?? "",
				content: { kind: "widget", ref: `timer:${timerId}` },
				actions: [
					{
						id: "stop",
						label: "stop",
						commandId: "timer.dismiss",
						args: { timerId },
					},
				],
			},
			{ channel: "ui", source: "core:timers" },
		);
	}

	/** Nothing was ever saved for settings or layouts, rather than saved and unreadable. */
	private storeIsEmpty(): boolean {
		try {
			return [SETTINGS_DOC, WIDGETS_DOC].every((d) => !this.store.read(d.key));
		} catch {
			return false;
		}
	}

	private load<T>(type: DocumentType<T>, apply: (value: T) => void): void {
		try {
			const result = loadDocument(this.store, type);
			if (result.status === "loaded") apply(result.value);
			else if (result.status === "newer") {
				this.health.report(`store.${type.key}`, "store", "degraded", [
					message("problems.store.newer"),
				]);
			} else if (result.status === "invalid") {
				this.health.report(`store.${type.key}`, "store", "degraded", [
					message("problems.store.unreadable"),
				]);
				this.log.error("Persisted document invalid", {
					key: type.key,
					reason: result.reason,
				});
			}
		} catch (error) {
			this.health.report(`store.${type.key}`, "store", "degraded", [
				message("problems.store.unreadable"),
			]);
			this.log.error("Loading persisted document failed", {
				key: type.key,
				error,
			});
		}
	}

	private persist<T>(type: DocumentType<T>, value: T, immediate = false): void {
		const write = () => {
			try {
				// Documents loaded from a newer version are never overwritten.
				if (loadDocument(this.store, type).status === "newer") return;
				saveDocument(this.store, type, value);
			} catch (error) {
				this.health.report(`store.${type.key}`, "store", "degraded", [
					message("problems.store.unsaved"),
				]);
				this.log.error("Saving document failed", { key: type.key, error });
			}
		};
		if (immediate) write();
		else this.writer.schedule(type.key, write);
	}
}

export function createCore(options: CoreOptions = {}): Core {
	return new Core(options);
}
