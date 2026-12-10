/**
 * Capability data from providers (design 5.3). The core validates each update, selects the
 * provider consumers see, and keeps last-known data when a provider is degraded or down, so
 * widgets can show it with its age (design 9).
 *
 * State:
 * - `plugins.capabilities.<capability>`: `{ provider, data, updatedAt, stale }`;
 * - `plugins.providers`: capability id to the instance ids that have provided data;
 * - `plugins.byInstance.<instanceId>.<capability>`: each provider's own entry (ADR-029);
 * - `presence.occupied`: from the `presence` capability, for display power (design 4.7);
 * - `plugins.merged.<capability>`: every provider's entry by instance id, for capabilities whose
 *   consumers show all providers side by side (`lists`: Mealie and Home Assistant lists in one
 *   Lists widget, design 8.4).
 */
import { checkCapabilityData } from "@skyhold/sdk";
import type { Logger } from "../log";
import type { StateTree } from "../state";

export interface CapabilityEntry {
	provider: string;
	data: unknown;
	updatedAt: number;
	/** True while the provider is not healthy: the data is last-known. */
	stale: boolean;
}

/** Rewrites validated data before it is stored, for example media refs to URLs (ADR-019). */
export type CapabilityTransform = (
	instanceId: string,
	capability: string,
	data: unknown,
) => unknown;

/** Capabilities whose consumers see every provider at once, not one selected provider. */
export const MERGED_CAPABILITIES: ReadonlySet<string> = new Set([
	"lists",
	// Commute pages show several sources together (ADR-034).
	"travel.time",
	"transit.status",
	"transit.departures",
]);

export class CapabilityStore {
	private readonly entries = new Map<string, Map<string, CapabilityEntry>>();
	private transform: CapabilityTransform = (_i, _c, data) => data;
	private restricted: (instanceId: string) => boolean = () => false;
	private mapped: (instanceId: string) => boolean = () => false;

	setTransform(transform: CapabilityTransform): void {
		this.transform = transform;
	}

	/**
	 * Restricted instances (ADR-029), such as an account limited for children: never the default
	 * provider, never in a merged view, and not reachable by id from default consumers.
	 */
	setRestriction(isRestricted: (instanceId: string) => boolean): void {
		this.restricted = isRestricted;
	}

	isRestricted(instanceId: string): boolean {
		return this.restricted(instanceId);
	}

	/** Instances some configured widget's source mapping names (ADR-029). */
	setMapped(isMapped: (instanceId: string) => boolean): void {
		this.mapped = isMapped;
	}

	/**
	 * Whether ids of an instance may be used at all: it is not restricted, or a configured
	 * widget's mapping names it, so the ids can only have come from that widget (ADR-029). A
	 * restricted instance is still never a default or merged source.
	 */
	isReachable(instanceId: string): boolean {
		return !this.restricted(instanceId) || this.mapped(instanceId);
	}

	/**
	 * A provider's entry for commands that act on its ids (lists, entities, players): none for a
	 * restricted instance that no configured widget maps.
	 */
	publicEntry(
		capability: string,
		instanceId: string,
	): CapabilityEntry | undefined {
		return this.isReachable(instanceId)
			? this.entry(capability, instanceId)
			: undefined;
	}

	/** Every provider's entry whose ids may be used (`isReachable`), not only the selected one. */
	reachableEntries(capability: string): CapabilityEntry[] {
		return [...(this.entries.get(capability)?.values() ?? [])].filter((e) =>
			this.isReachable(e.provider),
		);
	}

	/** One provider's current entry for a capability. */
	entry(capability: string, instanceId: string): CapabilityEntry | undefined {
		return this.entries.get(capability)?.get(instanceId);
	}

	/** The instance whose data consumers currently see for a capability. */
	selectedProvider(capability: string): string | undefined {
		return this.select(capability)?.provider;
	}

	constructor(
		private readonly state: StateTree,
		private readonly now: () => number,
		private readonly log: Logger,
	) {
		this.state.set("plugins.providers", {});
	}

	update(instanceId: string, capability: string, data: unknown): boolean {
		const problem = checkCapabilityData(capability, data);
		if (problem) {
			this.log.warn("Rejected capability data", {
				instanceId,
				capability,
				problem,
			});
			return false;
		}
		let byProvider = this.entries.get(capability);
		if (!byProvider) this.entries.set(capability, (byProvider = new Map()));
		byProvider.set(instanceId, {
			provider: instanceId,
			data: this.transform(instanceId, capability, data),
			updatedAt: this.now(),
			stale: false,
		});
		this.publish(capability);
		return true;
	}

	/** Mark a provider's data as last-known (provider degraded or down) or fresh again. */
	setStale(instanceId: string, stale: boolean): void {
		for (const [capability, byProvider] of this.entries) {
			const entry = byProvider.get(instanceId);
			if (entry && entry.stale !== stale) {
				byProvider.set(instanceId, { ...entry, stale });
				this.publish(capability);
			}
		}
	}

	/** Forget an instance's data (instance removed). */
	remove(instanceId: string): void {
		for (const [capability, byProvider] of this.entries) {
			if (byProvider.delete(instanceId)) this.publish(capability);
		}
		this.state.set(`plugins.byInstance.${instanceId}`, undefined);
	}

	private select(capability: string): CapabilityEntry | undefined {
		const all = [...(this.entries.get(capability)?.values() ?? [])].filter(
			(e) => !this.restricted(e.provider),
		);
		// Prefer fresh data, then the most recently updated.
		return all.sort(
			(a, b) => Number(a.stale) - Number(b.stale) || b.updatedAt - a.updatedAt,
		)[0];
	}

	private publish(capability: string): void {
		const selected = this.select(capability);
		this.state.batch(() => {
			this.state.set(
				`plugins.capabilities.${capability}`,
				selected ?? undefined,
			);
			this.state.set(
				"plugins.providers",
				Object.fromEntries(
					[...this.entries]
						.filter(([, m]) => m.size > 0)
						.map(([cap, m]) => [cap, [...m.keys()]]),
				),
			);
			if (MERGED_CAPABILITIES.has(capability))
				this.state.set(
					`plugins.merged.${capability}`,
					Object.fromEntries(
						[...(this.entries.get(capability) ?? [])].filter(
							([id]) => !this.restricted(id),
						),
					),
				);
			// Every provider's own entry (ADR-029), for widgets whose source mapping names it.
			for (const [id, entry] of this.entries.get(capability) ?? [])
				this.state.set(`plugins.byInstance.${id}.${capability}`, entry);
			if (capability === "presence") {
				const data = selected?.data as { occupied?: boolean } | undefined;
				this.state.set(
					"presence.occupied",
					selected && !selected.stale ? data?.occupied === true : undefined,
				);
			}
		});
	}
}
