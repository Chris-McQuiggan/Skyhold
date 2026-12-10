/**
 * Pending non-UI requests that need local confirmation (design 4.1, ADR-004).
 *
 * Policy (implementation detail required by the design, defined here and tested):
 * - A request stays pending for `lifetimeMs` (default 2 minutes), then expires without running.
 * - An identical request (same source, command and arguments) while one is pending coalesces
 *   into it instead of adding a prompt.
 * - At most `perSourceLimit` (3) pending requests per source and `totalLimit` (10) overall;
 *   further requests are rejected as rate-limited, so the prompt queue is bounded.
 * - Only the UI channel can approve, reject or cancel, through the UI-only `confirmation.*`
 *   commands. Approval runs the command; rejection, cancellation and expiry never do.
 *
 * Pending requests are published at `notifications.confirmations` for the on-device prompt.
 */

import type { Clock } from "../clock";
import type { EventBus } from "../events";
import type { StateTree } from "../state";
import type {
	CallContext,
	CommandRegistry,
	CommandResult,
	ConfirmationGate,
} from "./registry";
import { CommandError } from "./registry";

export interface PendingConfirmation {
	requestId: string;
	commandId: string;
	args: unknown;
	channel: CallContext["channel"];
	source: string;
	requestedAt: number;
	expiresAt: number;
}

export interface ConfirmationPolicy {
	lifetimeMs: number;
	perSourceLimit: number;
	totalLimit: number;
}

export const DEFAULT_CONFIRMATION_POLICY: ConfirmationPolicy = {
	lifetimeMs: 120_000,
	perSourceLimit: 3,
	totalLimit: 10,
};

export const CONFIRMATIONS_PATH = "notifications.confirmations";

interface Entry {
	pending: PendingConfirmation;
	ctx: CallContext;
	timer: unknown;
	resolve: (result: CommandResult) => void;
	outcome: Promise<CommandResult>;
}

export class ConfirmationQueue implements ConfirmationGate {
	private readonly entries = new Map<string, Entry>();
	private counter = 0;

	constructor(
		private readonly registry: CommandRegistry,
		private readonly state: StateTree,
		private readonly events: EventBus,
		private readonly clock: Clock,
		private readonly policy: ConfirmationPolicy = DEFAULT_CONFIRMATION_POLICY,
	) {
		this.publish();
	}

	request(
		commandId: string,
		args: unknown,
		ctx: CallContext,
	): CommandResult<never> {
		const key = JSON.stringify([ctx.source, commandId, args]);
		for (const entry of this.entries.values()) {
			const p = entry.pending;
			if (JSON.stringify([p.source, p.commandId, p.args]) === key) {
				return { status: "pending", requestId: p.requestId };
			}
		}
		const fromSource = [...this.entries.values()].filter(
			(e) => e.pending.source === ctx.source,
		).length;
		if (
			fromSource >= this.policy.perSourceLimit ||
			this.entries.size >= this.policy.totalLimit
		) {
			return {
				status: "rejected",
				reason: "rate-limited",
				message: "Too many requests are already waiting for confirmation",
			};
		}
		const now = this.clock.now();
		const requestId = `cfm-${now.toString(36)}-${(++this.counter).toString(36)}`;
		const pending: PendingConfirmation = {
			requestId,
			commandId,
			args,
			channel: ctx.channel,
			source: ctx.source,
			requestedAt: now,
			expiresAt: now + this.policy.lifetimeMs,
		};
		let resolve!: (result: CommandResult) => void;
		const outcome = new Promise<CommandResult>((r) => (resolve = r));
		const timer = this.clock.setTimeout(
			() =>
				this.finish(requestId, {
					status: "rejected",
					reason: "expired",
					message: "Not confirmed in time",
				}),
			this.policy.lifetimeMs,
		);
		this.entries.set(requestId, { pending, ctx, timer, resolve, outcome });
		this.publish();
		this.events.emit("confirmation.requested", pending);
		return { status: "pending", requestId };
	}

	/** The final result of a pending request, once approved, rejected, cancelled or expired. */
	outcome(requestId: string): Promise<CommandResult> | undefined {
		return this.entries.get(requestId)?.outcome;
	}

	list(): PendingConfirmation[] {
		return [...this.entries.values()].map((e) => e.pending);
	}

	async approve(requestId: string): Promise<CommandResult> {
		const entry = this.take(requestId);
		const result = await this.registry.runApproved(
			entry.pending.commandId,
			entry.pending.args,
			entry.ctx,
		);
		this.settle(entry, result);
		return result;
	}

	reject(requestId: string): CommandResult {
		return this.finish(requestId, {
			status: "rejected",
			reason: "rejected",
			message: "Rejected on the device",
		});
	}

	cancel(requestId: string): CommandResult {
		return this.finish(requestId, {
			status: "rejected",
			reason: "cancelled",
			message: "Cancelled",
		});
	}

	dispose(): void {
		for (const id of [...this.entries.keys()]) this.cancel(id);
	}

	/** UI-only commands to answer prompts. Not in the v1 exposure table, so UI-only by default. */
	registerCommands(): void {
		const args = {
			type: "object",
			required: ["requestId"],
			additionalProperties: false,
			properties: { requestId: { type: "string", minLength: 1 } },
		} as const;
		this.registry.register<{ requestId: string }, CommandResult>({
			commandId: "confirmation.approve",
			args,
			exposure: ["ui"],
			handler: ({ requestId }) => this.approve(requestId),
		});
		this.registry.register<{ requestId: string }, CommandResult>({
			commandId: "confirmation.reject",
			args,
			exposure: ["ui"],
			handler: ({ requestId }) => this.reject(requestId),
		});
	}

	private take(requestId: string): Entry {
		const entry = this.entries.get(requestId);
		if (!entry)
			throw new CommandError(
				"not-pending",
				"That request is no longer waiting",
			);
		this.entries.delete(requestId);
		this.clock.clearTimeout(entry.timer);
		this.publish();
		return entry;
	}

	private finish(requestId: string, result: CommandResult): CommandResult {
		const entry = this.take(requestId);
		this.settle(entry, result);
		return result;
	}

	private settle(entry: Entry, result: CommandResult): void {
		entry.resolve(result);
		this.events.emit("confirmation.resolved", {
			requestId: entry.pending.requestId,
			result,
		});
	}

	private publish(): void {
		this.state.set(CONFIRMATIONS_PATH, this.list());
	}
}
