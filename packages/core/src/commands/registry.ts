/**
 * The command registry (design 4.1, ADR-004, ADR-011).
 *
 * Every action except direct drawing is a command. A channel may invoke only commands whose
 * `exposure` includes it. Requests that come through a plugin, its own (`plugin`) and those of a
 * person who spoke (`voice`, ADR-047), also need a per-instance host grant. A non-UI request
 * for which `requiresLocalConfirmation` resolves to true stays pending until approved on the
 * device; the requesting channel cannot approve it.
 */

import type { Logger } from "../log";
import { busy } from "../services/busy";
import {
	assertSupportedSchema,
	validate,
	type JsonSchema,
	type SchemaError,
} from "../schema";

export const CHANNELS = ["ui", "mqtt", "voice", "plugin"] as const;
export type Channel = (typeof CHANNELS)[number];

export interface CallContext {
	channel: Channel;
	/**
	 * Who asked, for audit and for the confirmation prompt: "ui", "mqtt:<clientId>",
	 * "plugin:<instanceId>" or "voice:<instanceId>".
	 */
	source: string;
	/** Set for the plugin and voice channels: the plugin instance that asks. */
	pluginInstanceId?: string;
	/** Set by the confirmation queue when a pending request was approved on the device. */
	confirmed?: boolean;
}

export interface CommandDef<A = unknown, R = unknown> {
	commandId: string;
	args: JsonSchema;
	exposure: readonly Channel[];
	requiresLocalConfirmation?:
		boolean | ((args: A, ctx: CallContext) => boolean);
	handler(args: A, ctx: CallContext): Promise<R> | R;
}

export type RejectReason =
	| "unknown-command"
	| "not-exposed"
	| "not-granted"
	| "invalid-args"
	| "rate-limited"
	| "rejected"
	| "expired"
	| "cancelled";

export type CommandResult<R = unknown> =
	| { status: "ok"; value: R }
	| { status: "pending"; requestId: string }
	| {
			status: "rejected";
			reason: RejectReason;
			message: string;
			errors?: SchemaError[];
	  }
	| {
			status: "failed";
			code: string;
			message: string;
			facts?: Record<string, string | number>;
	  };

/**
 * Throw from a handler for an expected, explainable failure (for example "zone-busy"). `facts` are
 * what whoever asked can say of it, such as the name of the recipe that is at its last step.
 */
export class CommandError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly facts?: Record<string, string | number>,
	) {
		super(message);
		this.name = "CommandError";
	}
}

/** Decides whether a plugin instance holds a host grant for a command with these arguments. */
export interface PluginGrants {
	isGranted(instanceId: string, commandId: string, args: unknown): boolean;
}

export const denyAllGrants: PluginGrants = { isGranted: () => false };

/**
 * Runs before a command's handler, after exposure, argument, grant and confirmation checks.
 * Throw a `CommandError` to refuse (for example the settings PIN gate, design 8).
 */
export type CommandGuard = (
	commandId: string,
	args: unknown,
	ctx: CallContext,
) => void | Promise<void>;

/** Receives requests that need local confirmation; see confirmations.ts. */
export interface ConfirmationGate {
	request(
		commandId: string,
		args: unknown,
		ctx: CallContext,
	): CommandResult<never>;
}

const COMMAND_ID = /^[a-z][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+$/;

export class CommandRegistry {
	private readonly commands = new Map<string, CommandDef>();
	private gate: ConfirmationGate | null = null;
	private readonly guards: CommandGuard[] = [];

	constructor(
		private readonly log: Logger,
		private grants: PluginGrants = denyAllGrants,
	) {}

	setGrants(grants: PluginGrants): void {
		this.grants = grants;
	}

	addGuard(guard: CommandGuard): void {
		this.guards.push(guard);
	}

	setConfirmationGate(gate: ConfirmationGate): void {
		this.gate = gate;
	}

	register<A, R>(def: CommandDef<A, R>): () => void {
		if (!COMMAND_ID.test(def.commandId))
			throw new Error(`Invalid command id "${def.commandId}"`);
		if (this.commands.has(def.commandId))
			throw new Error(`Command "${def.commandId}" is already registered`);
		if (
			def.exposure.length === 0 ||
			!def.exposure.every((c) => CHANNELS.includes(c))
		)
			throw new Error(`Command "${def.commandId}" has an invalid exposure`);
		assertSupportedSchema(def.args, `${def.commandId}#args`);
		// Safe to widen: a command runs only with arguments its schema accepted.
		this.commands.set(def.commandId, def as CommandDef);
		return () => this.commands.delete(def.commandId);
	}

	has(commandId: string): boolean {
		return this.commands.has(commandId);
	}

	/** Exposure of every registered command, for documentation, settings and tests. */
	exposureTable(): Record<string, readonly Channel[]> {
		return Object.fromEntries(
			[...this.commands].map(([id, def]) => [id, [...def.exposure]]),
		);
	}

	async invoke<R = unknown>(
		commandId: string,
		args: unknown,
		ctx: CallContext,
	): Promise<CommandResult<R>> {
		const def = this.commands.get(commandId);
		const audit = { commandId, channel: ctx.channel, source: ctx.source };
		if (!def) {
			if (ctx.channel !== "ui")
				this.log.warn("Rejected unknown command", audit);
			return {
				status: "rejected",
				reason: "unknown-command",
				message: `No command "${commandId}"`,
			};
		}
		if (!def.exposure.includes(ctx.channel)) {
			this.log.warn("Rejected command not exposed to channel", audit);
			return {
				status: "rejected",
				reason: "not-exposed",
				message: `"${commandId}" cannot be requested through ${ctx.channel}`,
			};
		}
		const normalised = args ?? {};
		const valid = validate(def.args, normalised);
		if (!valid.ok) {
			this.log.info("Rejected command with invalid arguments", {
				...audit,
				errors: valid.errors,
			});
			return {
				status: "rejected",
				reason: "invalid-args",
				message: "Invalid arguments",
				errors: valid.errors,
			};
		}
		if (ctx.channel === "plugin" || ctx.channel === "voice") {
			const instanceId = ctx.pluginInstanceId;
			if (
				!instanceId ||
				!this.grants.isGranted(instanceId, commandId, normalised)
			) {
				this.log.warn("Rejected plugin command without a host grant", audit);
				return {
					status: "rejected",
					reason: "not-granted",
					message: `Plugin instance has no grant for "${commandId}"`,
				};
			}
		}
		if (
			ctx.channel !== "ui" &&
			!ctx.confirmed &&
			this.needsConfirmation(def, normalised, ctx)
		) {
			if (!this.gate) {
				return {
					status: "failed",
					code: "no-confirmation-gate",
					message: "Local confirmation is unavailable",
				};
			}
			return this.gate.request(commandId, normalised, ctx);
		}
		return this.run(def, normalised, ctx);
	}

	/** Run an already approved request. Used by the confirmation queue only. */
	async runApproved<R>(
		commandId: string,
		args: unknown,
		ctx: CallContext,
	): Promise<CommandResult<R>> {
		const def = this.commands.get(commandId);
		if (!def)
			return {
				status: "rejected",
				reason: "unknown-command",
				message: `No command "${commandId}"`,
			};
		return this.run(def, args, { ...ctx, confirmed: true });
	}

	private needsConfirmation(
		def: CommandDef,
		args: unknown,
		ctx: CallContext,
	): boolean {
		const rule = def.requiresLocalConfirmation;
		if (typeof rule === "function") {
			try {
				return rule(args, ctx);
			} catch (error) {
				// Fail closed: if the policy cannot decide, ask.
				this.log.error("Confirmation policy failed", {
					commandId: def.commandId,
					error,
				});
				return true;
			}
		}
		return rule === true;
	}

	private async run<R>(
		def: CommandDef,
		args: unknown,
		ctx: CallContext,
	): Promise<CommandResult<R>> {
		try {
			for (const guard of this.guards) await guard(def.commandId, args, ctx);
			const value = (await busy.time(
				() => `command ${def.commandId} (${ctx.channel})`,
				() => def.handler(args, ctx),
			)) as R;
			return { status: "ok", value };
		} catch (error) {
			if (error instanceof CommandError)
				return {
					status: "failed",
					code: error.code,
					message: error.message,
					...(error.facts ? { facts: error.facts } : {}),
				};
			this.log.error("Command handler failed", {
				commandId: def.commandId,
				error,
			});
			return {
				status: "failed",
				code: "internal",
				message: "The command failed",
			};
		}
	}
}
