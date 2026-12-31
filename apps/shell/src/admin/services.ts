/**
 * What the admin host's operations call (ADR-031 decision 4): the APIs of the services that own
 * the data, the same ones the panel's commands use. The shell's main process supplies them;
 * tests supply fakes. Nothing here is a command, and nothing here is reachable from the bridge.
 */
import type {
	AdminRemoteState,
	AudioOutputState,
	HealthItem,
	HealthStatus,
	InstanceStatus,
	LayoutDefaultView,
	LogEntry,
	Settings,
} from "@skyhold/core";
import type {
	LookupParams,
	LookupResult,
	SignInParams,
	SignInResult,
} from "@skyhold/core";
import type { HostConfig } from "../config";

/** `SignInParams` without the data directory, which the shell supplies. */
export type SignInStep = SignInParams extends infer P
	? P extends unknown
		? Omit<P, "dataDir">
		: never
	: never;
import type { ConfigFile } from "../config-file";
import type { CredentialStore } from "../credentials/store";
import type { ConfigChange } from "./config-change";
import type { PluginManifest } from "../plugin-manifest";
import type { HubSatellite } from "../satellite";
import type { KioskSettings } from "../system/kiosk-settings";
import type {
	ApplyResult,
	HostStats,
	OsUpdatesStatus,
	PanelView,
	ProbeResult,
	SignInMethod,
	StorageSummary,
	UpdatesStatus,
	WebInstance,
	WidgetsView,
} from "./contract";

export interface AdminServices {
	version: string;
	startedAt: number;
	/** The configuration file (read, write, history). */
	configFile: ConfigFile;
	/** The configuration the hub is running with (after environment overrides). */
	runningConfig(): HostConfig;
	/** Apply a saved configuration: restart changed plugin instances, reconnect MQTT and so on. */
	applyConfig(next: HostConfig, change: ConfigChange): Promise<ApplyResult>;
	credentials: CredentialStore | null;
	/** Restart an instance so it reads its credentials again. */
	reloadInstance(instanceId: string): Promise<void>;
	reconnectMqtt(): Promise<void>;
	env: NodeJS.ProcessEnv;
	pin: {
		adminStatus(): {
			set: boolean;
			lockedOutUntil: number | null;
			failures: number;
		};
		adminSet(pin: string): Promise<void>;
		reset(by: "admin remote"): void;
		clearLockout(): void;
	};
	settings: { get(): Settings; update(patch: Partial<Settings>): Settings };
	/** The hub's sound output (design 4.5): listed fresh, and chosen here only. */
	audio: {
		read(): Promise<AudioOutputState>;
		select(id: string | null): Promise<AudioOutputState>;
	};
	/** Configured widgets as the core publishes them; changed through `settings.update`. */
	widgets: { read(): WidgetsView };
	/** Default layouts: what the panel's Reset to default puts back (the core's WidgetService). */
	layouts: {
		layoutDefaults(): LayoutDefaultView[];
		setLayoutDefault(layoutId: string): LayoutDefaultView;
		resetLayoutDefault(layoutId: string): LayoutDefaultView;
		/** Turn on scrolling where custom reach zones need it (the panel's `layout.fit-zones`). */
		fitZones(boundaries: { stretchBottomPx: number; adultBottomPx: number }): {
			changed: number;
		};
	};
	/** What the panel's own settings depend on, for the admin remote to show (read only). */
	panel: { read(): PanelView };
	plugins: {
		statuses(): InstanceStatus[];
		/** Plugin ids bundled with this build, for adding an instance; hidden ones left out. */
		bundled(): string[];
		/**
		 * Whether a plugin is hidden: experimental while `experimental` is off in config.jsonc. Its
		 * instances do not run, and the admin remote leaves them out everywhere but the raw text.
		 */
		hidden?(pluginId: string): boolean;
		/** A bundled plugin's key names and default settings (plugin-manifest.ts). */
		manifest?(pluginId: string): PluginManifest | undefined;
		/** A bundled plugin's own text by language, from its `locales` (ADR-035). */
		messages?(pluginId: string): Record<string, Record<string, unknown>>;
		/** Retry an instance, with its current settings and keys if they changed. */
		restart(instanceId: string): Promise<void>;
		/**
		 * Per instance, how a web widget's sound was last held when its level could not be fully
		 * applied (ADR-036): `element` without levels above 100, `muted` when unreachable.
		 */
		soundControl?(): Record<string, "element" | "muted">;
		/** Sign-in methods a plugin offers (ADR-031); none when absent. */
		signInMethods?(pluginId: string): readonly SignInMethod[];
		/** One sign-in step in a short-lived copy of the plugin, with the instance's data directory. */
		signIn?(
			pluginId: string,
			instanceId: string,
			params: SignInStep,
		): Promise<SignInResult>;
		/** Choices for a settings form (ADR-031). */
		lookup?(
			pluginId: string,
			instanceId: string,
			params: Omit<LookupParams, "dataDir">,
		): Promise<LookupResult>;
		/** Test connection (ADR-031 decision 10); absent until plugins support `probe`. */
		probe?(
			pluginId: string,
			settings: Record<string, unknown>,
			credentials: Record<string, string>,
		): Promise<ProbeResult>;
	};
	/** Web widget partitions (ADR-014, ADR-031); absent where views cannot be made. */
	web?: {
		instances(): WebInstance[];
		/** Sign out and clear site data: empty the instance's partition. */
		clearSiteData(instanceId: string): Promise<void>;
	};
	health(): { items: Record<string, HealthItem>; overall: HealthStatus };
	onHealth(listener: () => void): () => void;
	logs: {
		list(): readonly LogEntry[];
		onEntry(listener: (entry: LogEntry) => void): () => void;
	};
	system: {
		restartHub(): Promise<void>;
		reboot?(): Promise<void>;
		updatesStatus(): Promise<UpdatesStatus>;
		checkUpdates(): Promise<UpdatesStatus>;
		skipUpdate?(version: string, skip: boolean): void;
		installUpdate?(): Promise<void>;
		rollback?(): Promise<void>;
		journal?(sinceMs: number): Promise<string[]>;
		/** The operating system's updates and whether a reboot is needed (read only). */
		osUpdates?(): Promise<OsUpdatesStatus>;
	};
	/** kiosk.env through the skyhold-system helper (ADR-032); kiosk only. */
	kiosk?: Omit<KioskSettings, "reportStarted">;
	/** The hub's own voice satellite (ADR-048); the packaged kiosk only. */
	satellite?: Omit<HubSatellite, "start" | "stop">;
	hostStats(): Promise<HostStats>;
	remoteState(): AdminRemoteState;
	storage: {
		summary(): Promise<StorageSummary>;
		clearUpdates?(): Promise<number>;
		compactDatabase(): Promise<void>;
	};
	backup: {
		/** A backup file; credentials, the PIN and the admin hash only with a passphrase. */
		export(passphrase?: string): Promise<{ filename: string; body: Buffer }>;
		/** Check an uploaded file and keep it for restoring; nothing changes yet. */
		inspect(data: Uint8Array): Promise<{ uploadId: string; summary: unknown }>;
		/** Restore an inspected upload, keep a safety copy, then restart. */
		restore(
			uploadId: string,
			options: { passphrase?: string; withoutCredentials?: boolean },
		): Promise<{ restarting: boolean }>;
		/** Put the newest safety copy back at the next start, then restart. */
		undo(): Promise<{ restarting: boolean }>;
		status(): { lastSafetyCopyAt: number | null };
	};
	/** Diagnostics bundle (gzipped JSON), already redacted. */
	diagnostics(): Promise<Buffer>;
}
