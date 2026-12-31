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
import { acceptCapabilityData } from "@skyhold/sdk";
import type { Logger } from "../log";
import type { StateTree } from "../state";

export interface CapabilityEntry {
	provider: string;
	data: unknown;
	updatedAt: number;
	/** True while the provider, or this part of it, is not healthy: the data is last-known. */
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
	// Any provider's list may be the one that the hub's timers are on (ADR-049).
	"timers",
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

	/**
	 * Of a capability that shows its providers side by side, what an app shows: the entries of the
	 * instances it takes it from, or all but the restricted ones.
	 */
	shownEntries(capability: string, sources?: string[]): CapabilityEntry[] {
		const ids = sources ?? [...(this.entries.get(capability)?.keys() ?? [])];
		return ids.flatMap((id) =>
			sources || !this.restricted(id) ? (this.entry(capability, id) ?? []) : [],
		);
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

	/** Capabilities whose latest data from each instance was refused (ADR-041). */
	private readonly refused = new Map<string, Set<string>>();
	/** What is last-known of each instance that is not healthy: everything, or these capabilities. */
	private readonly unhealthy = new Map<string, true | ReadonlySet<string>>();

	/**
	 * Check and store a provider's capability data. Refused data leaves the last accepted data in
	 * place, marked stale, until the provider sends data that is accepted (design 9, ADR-041).
	 */
	update(instanceId: string, capability: string, raw: unknown): boolean {
		// Checked and projected by the capability's spec: unknown fields dropped, invalid optional
		// values dropped, text normalised (ADR-041).
		const accepted = acceptCapabilityData(capability, raw);
		if (!accepted.ok) {
			this.log.warn("Rejected capability data", {
				instanceId,
				capability,
				problem: accepted.problem,
			});
			let refused = this.refused.get(instanceId);
			if (!refused) this.refused.set(instanceId, (refused = new Set()));
			refused.add(capability);
			this.markStale(instanceId, capability);
			return false;
		}
		this.refused.get(instanceId)?.delete(capability);
		const { data, dropped } = accepted;
		if (dropped.length)
			this.log.warn("Dropped invalid optional capability fields", {
				instanceId,
				capability,
				fields: dropped.slice(0, 20),
			});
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

	/** The provider has nothing of a capability any more: forget what it had. */
	withdraw(instanceId: string, capability: string): void {
		this.refused.get(instanceId)?.delete(capability);
		if (!this.entries.get(capability)?.delete(instanceId)) return;
		this.state.set(`plugins.byInstance.${instanceId}.${capability}`, undefined);
		this.publish(capability);
	}

	/** The capabilities whose latest data from an instance was refused, sorted. */
	refusedCapabilities(instanceId: string): string[] {
		return [...(this.refused.get(instanceId) ?? [])].sort();
	}

	/**
	 * Mark a provider's data as last-known (provider degraded or down) or fresh again: all of it, or
	 * only some capabilities'. Data of a capability whose latest update was refused stays stale until
	 * an update is accepted.
	 */
	setStale(instanceId: string, stale: boolean | readonly string[]): void {
		if (stale === false) this.unhealthy.delete(instanceId);
		else this.unhealthy.set(instanceId, stale === true ? true : new Set(stale));
		for (const capability of this.entries.keys())
			this.markStale(instanceId, capability);
	}

	private markStale(instanceId: string, capability: string): void {
		const byProvider = this.entries.get(capability);
		const entry = byProvider?.get(instanceId);
		if (!byProvider || !entry) return;
		const unhealthy = this.unhealthy.get(instanceId);
		const stale =
			unhealthy === true ||
			!!unhealthy?.has(capability) ||
			!!this.refused.get(instanceId)?.has(capability);
		if (entry.stale !== stale) {
			byProvider.set(instanceId, { ...entry, stale });
			this.publish(capability);
		}
	}

	/** Forget an instance's data (instance removed). */
	remove(instanceId: string): void {
		this.refused.delete(instanceId);
		this.unhealthy.delete(instanceId);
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
