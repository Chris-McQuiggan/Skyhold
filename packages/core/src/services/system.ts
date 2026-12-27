import type { HealthMessage } from "./health-text";
/**
 * Skyhold updates on the panel (ADR-026, ADR-045): `system.check-updates`, `system.update`,
 * `system.skip-update` and `system.rollback`, all UI-only; all but the check need the settings
 * PIN when one is set. The shell supplies the updater, which checks GitHub Releases and, when
 * asked to install, downloads and verifies the package and has the skyhold-system helper (ADR-032)
 * install it. State is published at `settings.updates`; the skipped version is kept here.
 */
import { CommandError, type CommandRegistry } from "../commands/registry";
import type { StateTree } from "../state";

/** What the updater is doing now. */
export type UpdatePhase =
	"checking" | "downloading" | "verifying" | "installing" | "rollingBack";

/** The version the household chose not to be told about. */
export interface SkippedUpdateDocument {
	version: string | null;
}

export interface UpdatesState {
	installed: string;
	/** A newer release exists. */
	available: boolean;
	version?: string;
	/** Release notes (Markdown text from the release). */
	notes?: string;
	/** The size of the newer release's package, in bytes. */
	sizeBytes?: number;
	/** The newer release was skipped: it is not announced, but can still be installed. */
	skipped?: boolean;
	checkedAt: number | null;
	/** Why the last check or download failed, safe to show. */
	problem?: string;
	/** The same in the reader's language, when the hub worded it (ADR-043). */
	problemSays?: HealthMessage;
	/** The newer release's files are already on this hub, so installing downloads nothing. */
	downloaded: boolean;
	/** Installing is possible here: the helper exists, and the release has what this hub needs. */
	canInstall: boolean;
	/** Going back is possible: the helper kept the previous package and it reads today's data. */
	canRollback: boolean;
	previous?: string;
	/** Why going back is not offered, when there is an earlier version. */
	rollbackBlocked?: string;
	rollbackBlockedSays?: HealthMessage;
	/** The outcome of the last install or rollback. */
	last?: {
		op: string;
		version: string;
		ok: boolean;
		message?: string;
		at: number;
	};
	busy: boolean;
	/** What it is busy with. */
	phase?: UpdatePhase;
	/** While downloading: how much of `sizeBytes` has arrived. */
	receivedBytes?: number;
}

export interface UpdateController {
	status(): UpdatesState;
	/** Look for a newer release; downloads nothing. */
	check(): Promise<UpdatesState>;
	/** Download and verify the release if needed, then install it. */
	install(): Promise<void>;
	rollback(): Promise<void>;
	onChange(listener: () => void): () => void;
}

const NONE = {
	type: "object",
	additionalProperties: false,
	properties: {},
} as const;

/** Safe mode (design 9): plugins are off because start-ups kept failing. */
export interface SafeModeState {
	active: boolean;
}

export class SystemService {
	private leave: (() => void) | null = null;
	private controller: UpdateController | null = null;
	private skipped: string | null = null;
	private persist: (doc: SkippedUpdateDocument) => void = () => {};

	constructor(private readonly state: StateTree) {
		this.state.set("settings.updates", null);
		this.state.set("health.safeMode", {
			active: false,
		} satisfies SafeModeState);
	}

	setController(controller: UpdateController): void {
		this.controller = controller;
		this.publish();
		controller.onChange(() => this.publish());
	}

	restore(doc: SkippedUpdateDocument): void {
		this.skipped = doc.version;
		this.publish();
	}

	setPersistence(persist: (doc: SkippedUpdateDocument) => void): void {
		this.persist = persist;
	}

	/** The updater's state and whether its release was skipped; null without an updater. */
	updates(): UpdatesState | null {
		const s = this.controller?.status();
		if (!s) return null;
		return s.available && s.version && s.version === this.skipped
			? { ...s, skipped: true }
			: s;
	}

	/**
	 * Stop announcing the available release, or announce it again. The version is named, so a
	 * choice made while a newer release appears never applies to one nobody has seen.
	 */
	skip(version: string, skip: boolean): void {
		const s = this.need().status();
		if (!s.available || s.version !== version)
			throw new CommandError("not-available", "That version is not on offer");
		this.skipped = skip ? version : null;
		this.persist({ version: this.skipped });
		this.publish();
	}

	private publish(): void {
		this.state.set("settings.updates", this.updates());
	}

	/** The shell started in safe mode; `leave` restarts the hub normally. */
	setSafeMode(leave: () => void): void {
		this.leave = leave;
		this.state.set("health.safeMode", { active: true } satisfies SafeModeState);
	}

	private need(): UpdateController {
		if (!this.controller)
			throw new CommandError("unavailable", "Updates are not available here");
		return this.controller;
	}

	registerCommands(registry: CommandRegistry): void {
		registry.register<Record<string, never>, void>({
			commandId: "system.leave-safe-mode",
			exposure: ["ui"],
			args: NONE,
			handler: () => {
				if (!this.leave)
					throw new CommandError("not-active", "Not in safe mode");
				this.leave();
			},
		});
		registry.register<Record<string, never>, UpdatesState>({
			commandId: "system.check-updates",
			exposure: ["ui"],
			args: NONE,
			handler: () => this.need().check(),
		});
		registry.register<Record<string, never>, void>({
			commandId: "system.update",
			exposure: ["ui"],
			args: NONE,
			handler: async () => {
				const c = this.need();
				if (!c.status().canInstall)
					throw new CommandError(
						"not-ready",
						"There is no update this hub can install",
					);
				await c.install();
			},
		});
		registry.register<{ version: string; skip: boolean }, void>({
			commandId: "system.skip-update",
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["version", "skip"],
				properties: {
					version: { type: "string", minLength: 1, maxLength: 64 },
					skip: { type: "boolean" },
				},
			},
			handler: ({ version, skip }) => this.skip(version, skip),
		});
		registry.register<Record<string, never>, void>({
			commandId: "system.rollback",
			exposure: ["ui"],
			args: NONE,
			handler: async () => {
				const c = this.need();
				if (!c.status().canRollback)
					throw new CommandError("not-ready", "Going back is not possible");
				await c.rollback();
			},
		});
	}
}
