/**
 * Which output the hub's sound plays on, and how loud (design 4.5, 7.2, ADR-036): alarms, media
 * and casts all use the platform's default output. The chosen output and an explicit master
 * volume are applied at start and again when outputs are listed. State is at `settings.audio`.
 * Only the admin remote chooses the output (`select`, no command).
 *
 * Volumes: the master volume is the platform output's; Media, Alarms, Notifications and Assistant
 * (the hub's own voice satellite, ADR-048) are the hub's own, 0 to 100, always present, and multiply with it. `audio.volume { level, category }`
 * sets each; `category` is required so nothing sets Master by leaving it out. MQTT and voice may set
 * Media only, and voice only while the hub plays: otherwise the volume meant is another speaker's
 * (ADR-047). `step` in place of `level` moves Media up or down from where it is; not over MQTT, where
 * a message may arrive twice. The settings PIN gates every category but Media (services/pin.ts).
 */
import {
	CommandError,
	type CallContext,
	type CommandRegistry,
} from "../commands/registry";
import type { Logger } from "../log";
import type { AudioSink, PlatformAdapter } from "../platform";
import type { StateTree } from "../state";

/** The hub's own volumes, beside the master volume (ADR-036). */
export type SoundCategory = "media" | "alarms" | "notifications" | "assistant";
export type CategoryVolumes = Record<SoundCategory, number>;
export const SOUND_CATEGORIES: readonly SoundCategory[] = [
	"media",
	"alarms",
	"notifications",
	"assistant",
];
/** Each category starts at full (ADR-036, Defaults). */
export const DEFAULT_CATEGORY_VOLUMES: CategoryVolumes = {
	media: 100,
	alarms: 100,
	notifications: 100,
	assistant: 100,
};

export interface AudioOutputState {
	sinks: AudioSink[];
	/** The output someone chose, or null to follow the platform. */
	chosen: string | null;
	/** Current master output level, or null when the platform cannot report it. */
	volume: number | null;
	/** The chosen output is not there now. */
	missing: boolean;
	/** Outputs could not be listed. */
	failed: boolean;
	/** The current output level could not be read or applied. */
	volumeFailed: boolean;
	/** The category volumes, each 0 to 100. */
	volumes: CategoryVolumes;
}

export interface AudioOutputDocument {
	chosen: string | null;
	/** An explicit level chosen in Settings; absent or null follows the system value. */
	volume?: number | null;
	/** The category volumes; absent ones start at 100. Not in backups, as the master volume. */
	volumes?: Partial<CategoryVolumes>;
}

/**
 * A category volume (0 to 100) as a gain (ADR-036): cubic, as the platform's master volume is
 * (`wpctl` and PulseAudio show volume on a cubic scale), so every slider in the list feels alike
 * and 50 is about −18 dB rather than −6 dB.
 */
export function volumeGain(level: number): number {
	const v = Math.min(100, Math.max(0, Number.isFinite(level) ? level : 100));
	return (v / 100) ** 3;
}

const isLevel = (v: unknown): v is number =>
	typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 100;

export class AudioOutputService {
	private chosen: string | null = null;
	private volume: number | null = null;
	private configuredVolume: number | null = null;
	private sinks: AudioSink[] = [];
	private failed = false;
	private volumeFailed = false;
	private volumes: CategoryVolumes = { ...DEFAULT_CATEGORY_VOLUMES };
	/** Called when the Media volume changes, from anywhere. */
	onMediaVolume: (level: number) => void = () => {};
	/** Called when someone sets the Media volume, even to the level it has. */
	onMediaVolumeSet: () => void = () => {};
	/** Whether the hub itself plays something; set by the core. */
	hubPlays: () => boolean = () => false;
	private queue: Promise<void> = Promise.resolve();
	private onChange: ((doc: AudioOutputDocument) => void) | null = null;

	constructor(
		private readonly state: StateTree,
		private readonly audio: PlatformAdapter["audio"],
		private readonly log: Logger,
	) {
		this.publish();
	}

	setPersistence(onChange: (doc: AudioOutputDocument) => void): void {
		this.onChange = onChange;
	}

	restore(doc: AudioOutputDocument): void {
		this.chosen = doc.chosen;
		this.configuredVolume =
			typeof doc.volume === "number" &&
			Number.isFinite(doc.volume) &&
			doc.volume >= 0 &&
			doc.volume <= 100
				? doc.volume
				: null;
		this.volume = this.configuredVolume;
		const media = this.volumes.media;
		this.volumes = { ...DEFAULT_CATEGORY_VOLUMES };
		for (const c of SOUND_CATEGORIES) {
			const v = doc.volumes?.[c];
			if (isLevel(v)) this.volumes[c] = v;
		}
		this.publish();
		if (this.volumes.media !== media) this.onMediaVolume(this.volumes.media);
	}

	/** The Media volume, 0 to 100. */
	mediaVolume(): number {
		return this.volumes.media;
	}

	/** Set one category's volume: from `audio.volume`, or a cast sender (held to its cap). */
	setCategory(category: SoundCategory, level: number): void {
		const v = Math.round(Math.min(100, Math.max(0, level)));
		if (this.volumes[category] === v) return;
		this.volumes = { ...this.volumes, [category]: v };
		this.persist();
		this.publish();
		if (category === "media") this.onMediaVolume(v);
	}

	/** List the outputs, apply saved choices, and read the current output volume. */
	refresh(): Promise<void> {
		return this.serial(async () => {
			await this.list();
			const want = this.sinks.find((s) => s.id === this.chosen);
			if (want && !want.isDefault) {
				try {
					await this.audio.setDefault(want.id);
					await this.list();
				} catch (error) {
					this.log.warn("Could not use the chosen audio output", { error });
				}
			}
			await this.syncVolume();
		});
	}

	/** The chosen output, or with automatic any output, was there when last listed. */
	ready(): boolean {
		return this.chosen === null
			? this.sinks.length > 0
			: this.sinks.some((s) => s.id === this.chosen);
	}

	/** What `settings.audio` shows. */
	current(): AudioOutputState {
		return this.view();
	}

	/** Choose the output, or null to follow the platform: the admin remote only. */
	select(id: string | null): Promise<void> {
		return this.serial(async () => {
			await this.list();
			if (id === null) {
				try {
					await this.audio.clearDefault?.();
				} catch (error) {
					this.log.warn("Could not clear the audio output", { error });
					throw new CommandError(
						"unavailable",
						"The audio output could not be changed",
					);
				}
			} else {
				if (!this.sinks.some((s) => s.id === id))
					throw new CommandError("unknown-output", "No such audio output");
				try {
					await this.audio.setDefault(id);
				} catch (error) {
					this.log.warn("Could not change the audio output", { error });
					throw new CommandError(
						"unavailable",
						"The audio output could not be changed",
					);
				}
			}
			this.chosen = id;
			this.persist();
			await this.list();
			await this.syncVolume();
		});
	}

	setVolume(level: number): Promise<void> {
		return this.serial(async () => {
			try {
				await this.audio.setVolume(level);
			} catch (error) {
				this.volumeFailed = true;
				this.publish();
				this.log.warn("Could not change the audio output volume", { error });
				throw new CommandError(
					"unavailable",
					"The audio output volume could not be changed",
				);
			}
			this.volume = level;
			this.configuredVolume = level;
			this.volumeFailed = false;
			this.persist();
			this.publish();
		});
	}

	registerCommands(registry: CommandRegistry): void {
		registry.register<Record<string, never>, void>({
			commandId: "audio.refresh",
			exposure: ["ui"],
			args: { type: "object", additionalProperties: false, properties: {} },
			handler: () => this.refresh(),
		});
		registry.register<
			{ level?: number; step?: number; category: "master" | SoundCategory },
			void
		>({
			commandId: "audio.volume",
			// MQTT and voice may set Media only (ADR-036, ADR-047); the handler refuses the rest.
			exposure: ["ui", "mqtt", "voice"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["category"],
				properties: {
					level: { type: "integer", minimum: 0, maximum: 100 },
					step: { type: "integer", minimum: -100, maximum: 100 },
					category: {
						type: "string",
						enum: ["master", ...SOUND_CATEGORIES],
					},
				},
			},
			handler: ({ level, step, category }, { channel }: CallContext) => {
				if (category !== "media" && channel !== "ui")
					throw new CommandError(
						"not-allowed",
						"Only the Media volume can be set from here",
					);
				if (
					(level === undefined) === (step === undefined) ||
					(step !== undefined && (category !== "media" || channel === "mqtt"))
				)
					throw new CommandError(
						"invalid-args",
						"Give a level or, for the Media volume and not over MQTT, a step",
					);
				if (channel === "voice" && !this.hubPlays())
					throw new CommandError(
						"nothing-playing",
						"Nothing is playing on the hub",
					);
				const to = level ?? this.volumes.media + (step ?? 0);
				if (category === "master") return this.setVolume(to);
				this.setCategory(category, to);
				if (category === "media") this.onMediaVolumeSet();
			},
		});
	}

	/** One at a time, so a refresh cannot undo a choice made while it was running. */
	private serial(task: () => Promise<void>): Promise<void> {
		const run = this.queue.then(task);
		this.queue = run.catch(() => {});
		return run;
	}

	private async list(): Promise<void> {
		try {
			this.sinks = await this.audio.listSinks();
			this.failed = false;
		} catch (error) {
			this.log.warn("Could not list the audio outputs", { error });
			this.sinks = [];
			this.failed = true;
		}
		this.publish();
	}

	private async syncVolume(): Promise<void> {
		let applyFailed = false;
		if (this.configuredVolume !== null) {
			try {
				await this.audio.setVolume(this.configuredVolume);
			} catch (error) {
				applyFailed = true;
				this.log.warn("Could not restore the audio output volume", { error });
			}
		}
		try {
			const level = await this.audio.getVolume();
			if (!Number.isFinite(level) || level < 0 || level > 100)
				throw new RangeError("The audio output volume must be 0-100");
			this.volume = Math.round(level);
			this.volumeFailed = applyFailed;
		} catch (error) {
			this.volume = null;
			this.volumeFailed = true;
			this.log.warn("Could not read the audio output volume", { error });
		}
		this.publish();
	}

	private persist(): void {
		this.onChange?.({
			chosen: this.chosen,
			volume: this.configuredVolume,
			volumes: { ...this.volumes },
		});
	}

	private publish(): void {
		this.state.set("settings.audio", this.view());
	}

	private view(): AudioOutputState {
		return {
			sinks: this.sinks,
			chosen: this.chosen,
			volume: this.volume,
			missing:
				this.chosen !== null && !this.sinks.some((s) => s.id === this.chosen),
			failed: this.failed,
			volumeFailed: this.volumeFailed,
			volumes: { ...this.volumes },
		};
	}
}
