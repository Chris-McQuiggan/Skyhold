/**
 * The admin remote's HTTP API as the console uses it (admin remote design "HTTP interface",
 * "Admin operations"): each operation's arguments and result, and the shapes they carry. Types
 * only, with no Node import, so the browser console compiles against the contract that
 * `createOperations` is checked against.
 */
import type {
	AdminRemoteState,
	AudioOutputState,
	ConfiguredWidget,
	HealthItem,
	HealthMessage,
	HealthStatus,
	InstanceStatus,
	JsonSchema,
	LayoutDefaultView,
	LogEntry,
	LogLevel,
	LookupResult,
	ManifestConnection,
	ManifestHelp,
	ManifestPairing,
	Mounting,
	NetworkPolicy,
	RecordedMounting,
	Settings,
	SoundFile,
	StoredConfiguredWidget,
	TimerSourceView,
	UpdatePhase,
	WidgetType,
	ZoneSpans,
} from "@skyhold/core";
import type {
	KioskOutcome,
	KioskTrial,
	KioskView,
} from "@skyhold/system/protocol";
import type { HostConfig } from "../config-types";

export type {
	DisplayPowerSection,
	HostConfig,
	NotificationsSection,
	PluginEntry,
	TimeoutSetting,
} from "../config-types";

// ---- Shapes ---------------------------------------------------------------------------------

export type SignInMethod = "quick-connect" | "password";

export interface ApplyResult {
	/** What took effect without a restart, for example `plugin ha restarted`. */
	applied: string[];
	/** Changes that need Skyhold to restart. */
	restartRequired: string[];
}

export interface ProbeResult {
	ok: boolean;
	/** `auth`, `certificate`, `unreachable`, `timeout`, `invalid`, `not-supported`, `error` */
	code?: string;
	/** English: the plugin's, or the hub's for the console to fall back on. */
	message?: string;
	/** The hub's reason in the console's language (ADR-043). */
	says?: HealthMessage;
	/** A result for each declared connection tested (ADR-031). */
	connections?: Array<{
		id: string;
		ok: boolean;
		code?: string;
		message?: string;
	}>;
}

export interface HostStats {
	uptimeSec: number;
	processUptimeSec: number;
	loadAverage: number[];
	memory: { totalBytes: number; freeBytes: number };
	disk: { freeBytes: number; totalBytes: number } | null;
	cpuTemperatureC: number | null;
}

export interface UpdatesStatus {
	installed: string;
	available: boolean;
	version?: string;
	notes?: string;
	/** The size of the newer release's package, in bytes. */
	sizeBytes?: number;
	/** The newer release was skipped: not announced, but still installable (ADR-045). */
	skipped?: boolean;
	/** Its files are already on the hub. */
	downloaded?: boolean;
	busy?: boolean;
	/** What the hub is busy with, and while downloading how much has arrived. */
	phase?: UpdatePhase;
	receivedBytes?: number;
	problem?: string;
	problemSays?: HealthMessage;
	previous?: string;
	rollbackBlocked?: string;
	rollbackBlockedSays?: HealthMessage;
	last?: {
		op: string;
		version: string;
		ok: boolean;
		message?: string;
		at: number;
	};
	checkedAt: number | null;
	/** Whether install and rollback are possible (the skyhold-system helper, ADR-026). */
	canInstall: boolean;
	canRollback: boolean;
}

/** Configured widgets and what they can be set up with (ADR-029). */
export interface WidgetsView {
	/** As published at `settings.widgets`: defaults first, then additions. */
	configured: ConfiguredWidget[];
	/** Configurable widget types, for adding an app. */
	types: Array<
		Pick<WidgetType, "type" | "icon" | "requires" | "optional" | "name"> & {
			/** The plugin instance that declared a web widget type. */
			instanceId?: string;
			/** Only ever a home screen element (ADR-034). */
			glanceOnly?: true;
		}
	>;
	/** What each instance offers a glance-only app to choose from, by capability (ADR-034). */
	items: Record<string, Array<{ instance: string; id: string; name: string }>>;
	/** Configured widget ids the dock and Apps can show now. */
	available: string[];
}

/**
 * The panel as the core lays it out (design 8, ADR-024): the mounting in effect (the recorded
 * one, or the defaults for the display's shape), the reach zones in effect and the dock's height,
 * all in canvas px; the files in the sounds folder (design 4.5); and where timers are kept, with
 * the lists there are for them (ADR-049).
 */
export interface PanelView {
	mounting: Mounting;
	/** The mounting used while none is recorded. */
	defaults: RecordedMounting;
	zones: ZoneSpans | null;
	dockPx: number;
	sounds: SoundFile[];
	timers: TimerSourceView;
}

export interface StorageSummary {
	dataDir: string;
	parts: Array<{ id: string; bytes: number }>;
	freeBytes: number | null;
}

/** A configured plugin instance with a web widget partition. */
export interface WebInstance {
	instanceId: string;
	plugin: string;
	/** Its web widgets' names, from its last start; empty while it is not running. */
	apps: string[];
}

export interface SessionInfo {
	/** A short, non-secret handle for listing and revoking. */
	handle: string;
	createdAt: number;
	lastSeen: number;
	address: string;
	userAgent: string;
	current: boolean;
}

export interface HistoryEntry {
	name: string;
	at: number;
	size: number;
}

export type ProviderId = "systemd" | "keyring";

export type CredentialMode =
	/** Encrypted with a key provider. */
	| "encrypted"
	/** Unencrypted, with the administrator's acknowledgement. */
	| "plaintext"
	/** No key provider and no acknowledgement: nothing can be saved. */
	| "unacknowledged"
	/** An encrypted store exists but its key provider is missing: read and write refused. */
	| "unavailable";

export interface CredentialStatus {
	mode: CredentialMode;
	provider: ProviderId | null;
	/** Number of stored entries (never their values). */
	count: number;
	/** Why the store is not fully working, safe to show; English. */
	problem?: string;
	/** The same in the reader's language (ADR-043). */
	problemSays?: HealthMessage;
	/** Something the administrator should know once (for example, an upgrade from plaintext). */
	notice?: string;
	noticeSays?: HealthMessage;
}

export interface AuditRecord {
	at: number;
	address: string;
	op: string;
	outcome: "ok" | "refused" | "failed";
	/** A short, secret-free detail: an error code, changed paths, an instance id. */
	detail?: string;
}

export interface BackupSummary {
	createdAt: number;
	appVersion: string;
	instanceId: string;
	hostname: string;
	settings: boolean;
	layouts: boolean;
	pluginInstances: number;
	credentialsIncluded: boolean;
}

export interface OsUpdatesStatus {
	/** False where there is no apt (a development machine): nothing else is known. */
	supported: boolean;
	/** Whether unattended-upgrades installs updates by itself; null when it cannot be told. */
	automatic: boolean | null;
	/** When unattended-upgrades last finished without an error. */
	lastSuccessAt: number | null;
	/** Its last run since the host started, if any. */
	lastRun: { at: number; ok: boolean } | null;
	/** When the package lists were last downloaded. */
	listsUpdatedAt: number | null;
	/** Updates waiting to be installed, from the lists as last downloaded; null if unknown. */
	pending: { total: number; security: number; packages: string[] } | null;
	reboot: {
		required: boolean;
		/** Packages that asked for it, and `kernel` when a kernel changed since boot. */
		reasons: string[];
	};
	bootedAt: number;
	checkedAt: number;
}

/** The hub's own voice satellite (ADR-048). */
export interface SatelliteInfo {
	/** The release installed, or null without a satellite. */
	release: string | null;
	previous: string | null;
	/** What Home Assistant shows it as. */
	name: string | null;
	running: boolean;
	/** Home Assistant is connected to it. */
	connected: boolean;
	microphoneOn: boolean;
	/** What is being done to it now. */
	working: "installing" | "removing" | "changing" | null;
	/** Why the last installation did not work. */
	problem: HealthMessage | null;
	/** The release this version of Skyhold was tested with. */
	tested: string;
	/** Its makers' newest release, once looked up. */
	latest: string | null;
	/** The newest one, where it is newer than the one installed. */
	newer: string | null;
	checkedAt: number | null;
	/** The microphone chosen, or null for the usual one. */
	microphone: string | null;
	echoCancel: boolean;
	/** How loud its voice is, 0 to 100. */
	volume: number;
	microphones: Array<{ id: string; name: string }>;
}

export interface SatelliteChange {
	name?: string;
	microphone?: string | null;
	echoCancel?: boolean;
	volume?: number;
}

/** Per instance, each key's new value, or null to clear it (`config.update`). */
export type KeyChanges = Record<string, Record<string, string | null>>;

/** A file the console downloads, sent as an attachment rather than JSON. */
export interface Download {
	download: { filename: string; contentType: string; body: Uint8Array };
}

/** A plugin instance that is configured but not running. */
export interface StoppedInstance {
	instanceId: string;
	pluginId: string;
	enabled: boolean;
}

/** The hub at a glance, for the Overview page. */
export interface Overview {
	version: string;
	startedAt: number;
	health: HealthStatus;
	/** Health items that need the administrator. */
	attention: HealthItem[];
	updates: UpdatesStatus | null;
	remote: AdminRemoteState;
	notes: string[];
}

/** config.jsonc and what the console needs to edit it. */
export interface ConfigView {
	text: string;
	/** The file's revision, which a save must name. */
	revision: string;
	/** Null while the file does not parse. */
	config: HostConfig | null;
	/** English, for older consoles. */
	problems: string[];
	/** The same, shown in the reader's language (ADR-043). */
	messages: HealthMessage[];
	/** Plugin ids that can be added, and those hidden (experimental while that is off). */
	plugins: string[];
	hidden: string[];
	/** By plugin id: setting defaults, settings schema, which settings are URLs. */
	defaults: Record<string, Record<string, unknown>>;
	settingsSchemas: Record<string, JsonSchema>;
	urlSettings: Record<string, string[]>;
	network: Record<string, NetworkPolicy>;
	signIn: Record<string, readonly SignInMethod[]>;
	memory: Record<string, { limitMb: number; warnMb?: number }>;
	/** By plugin id: its messages by locale. */
	pluginMessages: Record<string, Record<string, Record<string, unknown>>>;
	/** Plugin ids that play sound on the hub, and which control their own volume (ADR-036). */
	plays: string[];
	soundControl: Record<string, "element" | "muted">;
	/** By plugin id: the core commands it requests. */
	requests: Record<string, string[]>;
	/** Plugin ids that act for whoever they hear (ADR-047). */
	voice: string[];
	/** By plugin id: its declarative web widgets. */
	declarations: Record<
		string,
		Array<{ key: string; name: string; mobileSite?: true }>
	>;
	/** By `instance/setting`: whether the environment sets it, and the URLs it gives. */
	env: Record<string, boolean>;
	envUrls: Record<string, string>;
}

/** A saved configuration change. */
export interface ConfigSaved extends ApplyResult {
	revision: string;
	/** The paths that changed, for the audit log and the page. */
	changed: string[];
}

export interface SignInInstance {
	instanceId: string;
	plugin: string;
	methods: readonly SignInMethod[];
	signedIn: boolean;
}

/** How a sign-in ended. */
export type SignInOutcome =
	| { status: "done"; account?: string; warnings: string[]; applied: string }
	| { status: "failed"; code: string; message: string };

/** Where a credential's value comes from: the store wins over an environment variable. */
export type CredentialSource = "store" | "env" | "missing";

/** A stored or environment credential, never its value. */
export interface CredentialRow {
	scope: string;
	name: string;
	source: CredentialSource;
	updatedAt: number | null;
	/** The environment variable that supplies it. */
	variable?: string;
}

export interface CredentialsView {
	storage: CredentialStatus;
	credentials: CredentialRow[];
	/** By plugin id, for every plugin that can be added: the credential names it takes. */
	names: Record<string, string[]>;
	connections: Record<string, ManifestConnection[]>;
	about: Record<
		string,
		{
			messages?: Record<string, Record<string, unknown>>;
			help?: ManifestHelp;
			purpose?: string;
			/** What its service's pairing codes look like (ADR-035). */
			pairing?: ManifestPairing;
		}
	>;
}

/** A plugin instance as the Apps page sees it. */
export interface AppsInstance {
	instanceId: string;
	pluginId: string;
	status: HealthStatus | "starting";
	provides: string[];
	restricted?: boolean;
}

export interface WidgetsRead extends WidgetsView {
	/** As stored: the defaults' changes and the additions. */
	stored: StoredConfiguredWidget[];
	pinned: string[];
	instances: AppsInstance[];
	stopped: StoppedInstance[];
	/** Capabilities whose providers' data is merged. */
	merged: string[];
}

export interface PinStatus {
	set: boolean;
	lockedOutUntil: number | null;
	failures: number;
}

export type UpdatesView = UpdatesStatus & {
	repository: string;
	defaultRepository: string;
};

export interface HealthView {
	plugins: InstanceStatus[];
	stopped: StoppedInstance[];
	credentials: CredentialStatus | null;
	remote: AdminRemoteState;
	host: HostStats;
	items: Record<string, HealthItem>;
	overall: HealthStatus;
}

/** What each topic of `GET /api/events` streams: a health snapshot on each change, each new log entry. */
export interface AdminEvents {
	health: Pick<HealthView, "items" | "overall">;
	logs: LogEntry;
}

export interface LogsFilter {
	/** The least severe level to include. */
	level?: LogLevel;
	scope?: string;
	text?: string;
}

// ---- Operations -----------------------------------------------------------------------------

/** No arguments. */
export type None = Record<string, never>;

interface Op<A, R> {
	args: A;
	result: R;
}

/** Every admin operation (`POST /api/op/<name>`): its arguments and its result. */
export interface AdminOperations {
	"account.status": Op<
		None,
		{ username: string; passwordChangedAt: number | null }
	>;
	"account.changeUsername": Op<{ username: string }, void>;
	"sessions.list": Op<None, SessionInfo[]>;
	"sessions.revoke": Op<{ handle: string }, { revoked: boolean }>;
	"sessions.revokeAll": Op<{ includeCurrent?: boolean }, { revoked: number }>;
	"overview.read": Op<None, Overview>;
	"config.read": Op<None, ConfigView>;
	"config.update": Op<
		{
			revision: string;
			text?: string;
			config?: unknown;
			credentials?: KeyChanges;
		},
		ConfigSaved & { keys: string[] }
	>;
	"config.history": Op<None, HistoryEntry[]>;
	"config.restore": Op<{ name: string; revision: string }, ConfigSaved>;
	"config.testConnection": Op<
		{
			instanceId: string;
			settings?: Record<string, unknown>;
			credentials?: Record<string, string>;
			connection?: string;
			plugin?: string;
		},
		ProbeResult
	>;
	"plugins.lookup": Op<
		{ instanceId: string; kind: string; query?: string },
		| LookupResult
		| { ok: false; code: string; message: string; says?: HealthMessage }
	>;
	"signIn.status": Op<None, { instances: SignInInstance[] }>;
	"signIn.start": Op<
		{
			instanceId: string;
			method: SignInMethod;
			username?: string;
			password?: string;
		},
		| SignInOutcome
		| { status: "code"; signInId: string; code: string; expiresInSec: number }
	>;
	"signIn.poll": Op<
		{ signInId: string },
		SignInOutcome | { status: "pending" }
	>;
	"signIn.cancel": Op<{ signInId: string }, { cancelled: boolean }>;
	"signIn.signOut": Op<{ instanceId: string }, { applied: string }>;
	"webData.status": Op<None, { instances: WebInstance[] }>;
	"webData.clear": Op<{ instanceId: string }, { cleared: boolean }>;
	"credentials.status": Op<None, CredentialsView>;
	"credentials.set": Op<
		{ scope: string; name: string; value: string },
		{ applied: string }
	>;
	"credentials.clear": Op<
		{ scope: string; name: string },
		{ cleared: boolean; applied: string }
	>;
	"credentials.acknowledgePlaintext": Op<None, CredentialStatus>;
	"settings.read": Op<None, Settings>;
	"settings.update": Op<Partial<Settings>, Settings>;
	"audio.read": Op<None, AudioOutputState>;
	"audio.select": Op<{ id: string | null }, AudioOutputState>;
	"widgets.read": Op<None, WidgetsRead>;
	"widgets.update": Op<
		{ widgets: StoredConfiguredWidget[] },
		{ changed: string[] }
	>;
	"layouts.read": Op<None, { layouts: LayoutDefaultView[] }>;
	"layouts.setDefault": Op<{ layoutId: string }, LayoutDefaultView>;
	"layouts.resetDefault": Op<{ layoutId: string }, LayoutDefaultView>;
	"layouts.fitZones": Op<
		{ stretchBottomPx: number; adultBottomPx: number },
		{ changed: number }
	>;
	"panel.read": Op<None, PanelView>;
	"pin.status": Op<None, PinStatus>;
	"pin.set": Op<{ pin: string }, void>;
	"pin.remove": Op<None, void>;
	"pin.clearLockout": Op<None, void>;
	"plugins.list": Op<None, InstanceStatus[]>;
	"plugins.restart": Op<{ instanceId: string }, void>;
	"updates.status": Op<None, UpdatesView>;
	"updates.check": Op<None, UpdatesView>;
	"updates.install": Op<None, void>;
	"updates.skip": Op<{ version: string; skip: boolean }, UpdatesView>;
	"updates.rollback": Op<None, void>;
	"system.restart": Op<None, { restarting: boolean }>;
	"osUpdates.read": Op<None, OsUpdatesStatus & { canReboot: boolean }>;
	"system.reboot": Op<None, { rebooting: boolean }>;
	"kiosk.read": Op<None, KioskView>;
	"kiosk.apply": Op<{ set: Record<string, string | null> }, KioskTrial>;
	"kiosk.confirm": Op<None, KioskOutcome>;
	"kiosk.revert": Op<None, KioskOutcome>;
	"satellite.read": Op<None, SatelliteInfo>;
	"satellite.check": Op<None, SatelliteInfo>;
	"satellite.install": Op<{ release: string; name?: string }, SatelliteInfo>;
	"satellite.update": Op<SatelliteChange, SatelliteInfo>;
	"satellite.key": Op<None, { key: string }>;
	"satellite.remove": Op<None, SatelliteInfo>;
	"health.read": Op<None, HealthView>;
	"host.stats": Op<None, HostStats>;
	"logs.read": Op<LogsFilter, LogEntry[]>;
	"logs.journal": Op<{ since: number }, string[]>;
	"audit.list": Op<{ limit?: number }, AuditRecord[]>;
	"logs.export": Op<LogsFilter, Download>;
	"diagnostics.export": Op<None, Download>;
	"backup.status": Op<None, { lastSafetyCopyAt: number | null }>;
	"backup.export": Op<{ passphrase?: string }, Download>;
	"backup.restore": Op<
		{ uploadId: string; passphrase?: string; withoutCredentials?: boolean },
		{ restarting: boolean }
	>;
	"backup.undoRestore": Op<None, { restarting: boolean }>;
	"storage.summary": Op<None, StorageSummary>;
	"storage.clearUpdates": Op<None, { removed: number }>;
	"storage.pruneConfigHistory": Op<{ keep: number }, { removed: number }>;
	"storage.compactDatabase": Op<None, void>;
}

export type AdminOperationName = keyof AdminOperations;
export type OpArgs<N extends AdminOperationName> = AdminOperations[N]["args"];
export type OpResult<N extends AdminOperationName> =
	AdminOperations[N]["result"];

// ---- Other endpoints ------------------------------------------------------------------------

/** `POST /api/login`. */
export interface LoginResult {
	mustChangePassword: boolean;
}

/** `GET /api/session`. */
export interface SessionState {
	username: string;
	mustChangePassword: boolean;
	/** Whether the password was entered within the re-auth window. */
	reauthValid: boolean;
}

/** `POST /api/password`: how many other sessions were signed out. */
export interface PasswordChanged {
	signedOut: number;
}

/** `POST /api/upload/backup`: the upload to name when restoring, and what it holds. */
export interface BackupUpload {
	uploadId: string;
	summary: BackupSummary;
}
