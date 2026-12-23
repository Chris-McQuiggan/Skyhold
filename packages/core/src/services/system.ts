import type { HealthMessage } from "./health-text";
/**
 * Skyhold updates on the panel (ADR-026): `system.check-updates`, `system.update` and
 * `system.rollback`, all UI-only; the last two need the settings PIN when one is set. The shell
 * supplies the updater, which checks GitHub Releases, verifies downloads and asks the
 * skyhold-system helper (ADR-032) to install. State is published at `settings.updates`.
 */
import { CommandError, type CommandRegistry } from "../commands/registry";
import type { StateTree } from "../state";

export interface UpdatesState {
	installed: string;
	/** A newer release exists. */
	available: boolean;
	version?: string;
	/** Release notes (Markdown text from the release). */
	notes?: string;
	checkedAt: number | null;
	/** Why the last check or download failed, safe to show. */
	problem?: string;
	/** The same in the reader's language, when the hub worded it (ADR-043). */
	problemSays?: HealthMessage;
	/** The newer release is downloaded and verified. */
	downloaded: boolean;
	/** Installing is possible here (the helper exists and a verified release is ready). */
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
}

export interface UpdateController {
	status(): UpdatesState;
	check(): Promise<UpdatesState>;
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

	constructor(private readonly state: StateTree) {
		this.state.set("settings.updates", null);
		this.state.set("health.safeMode", {
			active: false,
		} satisfies SafeModeState);
	}

	setController(controller: UpdateController): void {
		this.controller = controller;
		const publish = () =>
			this.state.set("settings.updates", controller.status());
		publish();
		controller.onChange(publish);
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
						"No verified update is ready to install",
					);
				await c.install();
			},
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
