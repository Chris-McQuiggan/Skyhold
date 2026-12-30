/**
 * List commands (design 8.4, ADR-023). Four provider-neutral commands, UI-only in v1, that the
 * core routes to the provider instance owning the list, as `command.invoke` with the provider's
 * own ids. The provider stays authoritative: the core changes nothing in its stored lists, and the
 * provider's next `state.update` confirms or contradicts the change.
 *
 * Also `widget.open` with `list`, which opens a Lists app on one of the lists that it shows.
 */
import {
	LISTS_LIMITS,
	type ListCommandId,
	type ListsState,
	type VoiceNamed,
} from "@skyhold/sdk";
import { CommandError, type CommandRegistry } from "../commands/registry";
import type { Logger } from "../log";
import type { CapabilityStore } from "../plugins/capability-store";
import type { PluginHost } from "../plugins/host";
import { splitId } from "../plugins/queries";
import type { JsonSchema } from "../schema";
import type { Opening, OpenResolver } from "../widgets/model";

const ID: JsonSchema = { type: "string", minLength: 3, maxLength: 300 };

interface ListArgs {
	list: string;
	item?: string;
	text?: string;
}

export class ListsService {
	constructor(
		private readonly host: PluginHost,
		private readonly capabilities: CapabilityStore,
		private readonly log: Logger,
	) {}

	registerCommands(registry: CommandRegistry): void {
		registry.register<ListArgs, void>({
			commandId: "lists.add",
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["list", "text"],
				properties: {
					list: ID,
					text: { type: "string", minLength: 1, maxLength: 1000 },
				},
			},
			handler: (args) => this.route("lists.add", args),
		});
		for (const commandId of [
			"lists.check",
			"lists.uncheck",
			"lists.remove",
		] as const)
			registry.register<ListArgs, void>({
				commandId,
				exposure: ["ui"],
				args: {
					type: "object",
					additionalProperties: false,
					required: ["list", "item"],
					properties: { list: ID, item: ID },
				},
				handler: (args) => this.route(commandId, args),
			});
	}

	private async route(commandId: ListCommandId, args: ListArgs): Promise<void> {
		const list = splitId(args.list);
		if (!list)
			throw new CommandError("unknown-list", "That list is not on this hub");
		const item = args.item === undefined ? undefined : splitId(args.item);
		if (args.item !== undefined && !item)
			throw new CommandError("unknown-item", "That item is not on this list");
		if (item && item.instanceId !== list.instanceId)
			throw new CommandError(
				"mixed-providers",
				"Ids from different providers cannot be mixed",
			);

		const entry = this.capabilities.publicEntry("lists", list.instanceId);
		const shown = (entry?.data as ListsState | undefined)?.lists.find(
			(l) => l.id === args.list,
		);
		if (!shown)
			throw new CommandError("unknown-list", "That list is not on this hub");
		if (shown.readOnly)
			throw new CommandError("read-only", "That list cannot be changed here");
		if (args.item !== undefined && !shown.items.some((i) => i.id === args.item))
			throw new CommandError("unknown-item", "That item is not on this list");

		const providerArgs: Record<string, string> = { list: list.id };
		if (item) providerArgs.item = item.id;
		if (args.text !== undefined) {
			const text = args.text.replace(/\s+/g, " ").trim();
			if (text.length === 0 || text.length > LISTS_LIMITS.text)
				throw new CommandError(
					"invalid-text",
					`Text must be 1 to ${LISTS_LIMITS.text} characters`,
				);
			providerArgs.text = text;
		}

		const reply = await this.host.command(
			list.instanceId,
			commandId,
			providerArgs,
		);
		if (reply.error) {
			const { message } = reply.error;
			const unavailable = [
				"not connected",
				"connection lost",
				"timeout",
				"unknown instance",
			].includes(message);
			this.log.warn("List change failed", {
				instanceId: list.instanceId,
				commandId,
				message,
			});
			if (unavailable)
				throw new CommandError(
					"unavailable",
					"The list's provider is unavailable",
				);
			if (message === "not supported")
				throw new CommandError("read-only", "That list cannot be changed here");
			const code = reply.error.data?.code;
			throw new CommandError(
				typeof code === "string" && /^[a-z][a-z-]{0,39}$/.test(code)
					? code
					: "provider-error",
				"The list's provider refused the change",
			);
		}
	}
}

/** What the Lists app is on (its snapshot, design 4.2). */
export interface ListsSnapshot {
	/** A list that it shows, else the first one. */
	list?: string;
}

export class ListsOpener implements OpenResolver {
	readonly takes = ["list"] as const;

	constructor(
		private readonly capabilities: CapabilityStore,
		/** The instances that an app takes a capability from, when it is not the default. */
		private readonly sourcesOf: (
			configured: string,
		) => Record<string, string[]> | undefined,
	) {}

	/** The lists that an app shows, in its order. */
	shownBy(configured: string): VoiceNamed[] {
		const sources = this.sourcesOf(configured)?.lists;
		return this.capabilities
			.shownEntries("lists", sources)
			.sort((a, b) => (a.provider < b.provider ? -1 : 1))
			.flatMap((entry) => (entry.data as ListsState).lists)
			.map(({ id, name }) => ({ id, name }));
	}

	resolve({
		configured,
		list,
	}: {
		configured: string;
		list?: string;
	}): Opening {
		const shown = this.shownBy(configured).find(({ id }) => id === list);
		if (!shown)
			throw new CommandError("unknown-list", "That list is not on this hub");
		return {
			name: shown.name,
			snapshot: () => ({ list: shown.id }) satisfies ListsSnapshot,
		};
	}
}
