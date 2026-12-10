/**
 * `entities.call` (design 4.1, 5.5; docs/plugins/home-assistant.md, "Entity access policy").
 * Exposure `ui` and `mqtt`. The core routes the call to the provider of the entity, applying the
 * provider's published policy and the design's floor:
 *
 * - `read` entities refuse every action (`read-only`); an action the entity does not list is
 *   refused (`unsupported-action`).
 * - A non-UI request is pending until confirmed on the device when the entity's access is
 *   `confirm`, and always for `lock`, `alarm_control_panel` and `cover`, whatever the provider
 *   says.
 * - An action in `pinActions` needs the settings PIN, when one is set: from the UI it fails with
 *   `pin-required` until the PIN is entered, and approving a pending request for it does too.
 */
import {
	CONFIRM_FLOOR_DOMAINS,
	ENTITY_LIMITS,
	type EntitiesState,
	type EntityInfo,
} from "@skyhold/sdk";
import {
	CommandError,
	type CallContext,
	type CommandRegistry,
} from "../commands/registry";
import type { Logger } from "../log";
import type { CapabilityStore } from "../plugins/capability-store";
import type { PluginHost } from "../plugins/host";
import { splitId } from "../plugins/queries";
import type { StateTree } from "../state";
import type { PinService } from "./pin";

export interface EntityCallArgs {
	entity: string;
	action: string;
	data?: Record<string, unknown>;
}

export class EntitiesService {
	constructor(
		private readonly state: StateTree,
		private readonly host: PluginHost,
		private readonly capabilities: CapabilityStore,
		private readonly pin: PinService,
		private readonly log: Logger,
	) {}

	/** The entity as its provider published it (consumer-visible id). */
	find(entity: string): EntityInfo | undefined {
		const parts = splitId(entity);
		if (!parts) return undefined;
		const data = this.capabilities.publicEntry("entities", parts.instanceId)
			?.data as EntitiesState | undefined;
		return data?.entities.find((e) => e.id === entity);
	}

	/** Non-UI requests for protected entities wait for the device (the floor applies always). */
	needsConfirmation = (args: EntityCallArgs, ctx: CallContext): boolean => {
		if (ctx.channel === "ui") return false;
		const e = this.find(args.entity);
		const domain =
			e?.domain ?? args.entity.split("/").pop()?.split(".")[0] ?? "";
		return CONFIRM_FLOOR_DOMAINS.includes(domain) || e?.access === "confirm";
	};

	private needsPin(args: EntityCallArgs): boolean {
		const e = this.find(args.entity);
		return (
			!!e?.pinActions?.includes(args.action) &&
			this.pin.isSet &&
			!this.pin.unlocked()
		);
	}

	registerCommands(registry: CommandRegistry): void {
		registry.register<EntityCallArgs, void>({
			commandId: "entities.call",
			exposure: ["ui", "mqtt"],
			requiresLocalConfirmation: this.needsConfirmation,
			args: {
				type: "object",
				additionalProperties: false,
				required: ["entity", "action"],
				properties: {
					entity: { type: "string", minLength: 3, maxLength: 300 },
					action: { type: "string", pattern: "^[a-z0-9_]{1,64}$" },
					data: { type: "object" },
				},
			},
			handler: (args, ctx) => this.call(args, ctx),
		});
		// Approving a pending request for a PIN-protected action needs the PIN too.
		registry.addGuard((commandId, args) => {
			if (commandId !== "confirmation.approve") return;
			const requestId = (args as { requestId?: string }).requestId;
			const pending = (
				this.state.get("notifications.confirmations") ?? []
			).find((p) => p.requestId === requestId);
			if (
				pending?.commandId === "entities.call" &&
				this.needsPin(pending.args as EntityCallArgs)
			)
				throw new CommandError("pin-required", "Enter the settings PIN first");
		});
	}

	private async call(args: EntityCallArgs, ctx: CallContext): Promise<void> {
		const parts = splitId(args.entity);
		const e = this.find(args.entity);
		if (!parts || !e)
			throw new CommandError("unknown-entity", "No such entity");
		if (e.access === "read")
			throw new CommandError("read-only", "That cannot be changed from here");
		if (!e.actions.includes(args.action))
			throw new CommandError(
				"unsupported-action",
				"That entity cannot do that",
			);
		// From the UI the PIN is asked for; an approved request was checked when it was approved.
		if (!ctx.confirmed && this.needsPin(args))
			throw new CommandError("pin-required", "Enter the settings PIN first");
		const data = args.data ?? {};
		if (
			"entity_id" in data ||
			JSON.stringify(data).length > ENTITY_LIMITS.dataBytes
		)
			throw new CommandError(
				"invalid-args",
				"Data must be small and must not name entities",
			);
		const reply = await this.host.command(parts.instanceId, "entities.call", {
			entity: parts.id,
			action: args.action,
			data,
		});
		if (reply.error) {
			const { message } = reply.error;
			this.log.warn("Entity action failed", {
				entity: args.entity,
				action: args.action,
				message,
			});
			if (
				[
					"not connected",
					"connection lost",
					"timeout",
					"unknown instance",
				].includes(message)
			)
				throw new CommandError("unavailable", "The provider is unavailable");
			const code = reply.error.data?.code;
			throw new CommandError(
				typeof code === "string" && /^[a-z][a-z-]{0,39}$/.test(code)
					? code
					: "provider-error",
				"The provider did not accept that",
			);
		}
		this.log.info("Entity action", {
			entity: args.entity,
			action: args.action,
			source: ctx.source,
			confirmed: ctx.confirmed === true,
		});
	}
}
