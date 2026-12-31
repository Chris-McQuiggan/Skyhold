/**
 * Configured widgets and source mapping (ADR-029). A configured widget is a launchable widget
 * type set up for use: a name, an icon and, for each capability the type uses, where its data
 * comes from. The dock and Apps show configured widgets, `pinnedApps` names them and
 * `widget.open` opens them.
 *
 * Stored in core settings (`settings.core.widgets`): the owner's additions, and changes to the
 * default configured widgets (one per launchable type, whose id is the type id). Published in
 * full at `settings.widgets`, defaults first in catalog order, then additions in stored order.
 *
 * Mapping per capability:
 * - absent or `default`: the core's choice, as for every consumer without a mapping;
 * - `prefer`: the first listed instance that is not down. Never an instance it does not list;
 * - `all` (merged capabilities only): every listed instance, or every unrestricted instance
 *   when none is listed.
 */
import type { WidgetTemplate } from "@skyhold/sdk";
import { CommandError } from "../commands/registry";
import type { JsonSchema } from "../schema";
import type { StateTree } from "../state";
import type { Settings } from "../services/settings";
import {
	MERGED_CAPABILITIES,
	type CapabilityStore,
} from "../plugins/capability-store";
import { WEB_TYPE_PREFIX, type WidgetType } from "./catalog";

export type SourceMapping =
	| { mode: "default" }
	| { mode: "prefer"; instances: string[] }
	| { mode: "all"; instances: string[] };

/** One thing a source provides, such as a line or a departure board (ADR-034). */
export interface SourceItem {
	instance: string;
	/** The provider's own id. */
	id: string;
}

/** A configured widget as stored: changes to a default one, or one the owner or a plugin added. */
export interface StoredConfiguredWidget {
	id: string;
	type: string;
	/** Owner-chosen name. Absent: the type's own (translated) name. */
	name?: string;
	/** Icon name from the ui-kit icon set. Absent: the type's icon. */
	icon?: string;
	/** By capability id. A capability left out uses the core default. */
	sources?: Record<string, SourceMapping>;
	/** Glance-only types (ADR-034), by capability. Left out: everything. Empty: none. */
	items?: Record<string, SourceItem[]>;
	/** Not offered in the dock or Apps. Only default configured widgets are hidden; others are removed. */
	hidden?: boolean;
	/** Added from a plugin's template when the instance was created (ADR-029). */
	origin?: { instanceId: string; template: string };
}

/** A configured widget as published at `settings.widgets`. */
export interface ConfiguredWidget {
	id: string;
	type: string;
	name?: string;
	icon: string;
	sources: Record<string, SourceMapping>;
	/** Chosen items by capability; a capability left out shows everything (ADR-034). */
	items?: Record<string, SourceItem[]>;
	/** Only ever a home screen element: never in the dock, Apps or `widget.open` (ADR-034). */
	glanceOnly?: true;
	hidden: boolean;
	/** The type's default configured widget: its id is the type id; removing it hides it. */
	isDefault: boolean;
	origin?: { instanceId: string; template: string };
}

/** Most configured widgets stored, defaults' changes included. */
export const MAX_CONFIGURED_WIDGETS = 64;
/** Most instances one preference list or `all` mapping names. */
export const MAX_MAPPED_INSTANCES = 8;
/** Most items chosen for one capability. */
export const MAX_ITEMS = 100;

const ID_PATTERN = "^[a-z0-9][a-z0-9-]{0,63}$";
const INSTANCE_ID = { type: "string", minLength: 1, maxLength: 64 } as const;

const MAPPING_SCHEMA: JsonSchema = {
	oneOf: [
		{
			type: "object",
			additionalProperties: false,
			required: ["mode"],
			properties: { mode: { const: "default" } },
		},
		{
			type: "object",
			additionalProperties: false,
			required: ["mode", "instances"],
			properties: {
				mode: { const: "prefer" },
				instances: {
					type: "array",
					minItems: 1,
					maxItems: MAX_MAPPED_INSTANCES,
					items: INSTANCE_ID,
				},
			},
		},
		{
			type: "object",
			additionalProperties: false,
			required: ["mode", "instances"],
			properties: {
				mode: { const: "all" },
				instances: {
					type: "array",
					maxItems: MAX_MAPPED_INSTANCES,
					items: INSTANCE_ID,
				},
			},
		},
	],
};

/** `settings.update`'s `widgets` argument. */
export const CONFIGURED_WIDGETS_SCHEMA: JsonSchema = {
	type: "array",
	maxItems: MAX_CONFIGURED_WIDGETS,
	items: {
		type: "object",
		additionalProperties: false,
		required: ["id", "type"],
		properties: {
			id: { type: "string", pattern: ID_PATTERN },
			type: { type: "string", minLength: 1, maxLength: 64 },
			name: { type: "string", minLength: 1, maxLength: 60 },
			icon: { type: "string", minLength: 1, maxLength: 40 },
			sources: { type: "object", additionalProperties: MAPPING_SCHEMA },
			items: {
				type: "object",
				additionalProperties: {
					type: "array",
					maxItems: MAX_ITEMS,
					items: {
						type: "object",
						additionalProperties: false,
						required: ["instance", "id"],
						properties: {
							instance: INSTANCE_ID,
							id: { type: "string", minLength: 1, maxLength: 300 },
						},
					},
				},
			},
			hidden: { type: "boolean" },
			origin: {
				type: "object",
				additionalProperties: false,
				required: ["instanceId", "template"],
				properties: {
					instanceId: INSTANCE_ID,
					template: { type: "string", minLength: 1, maxLength: 64 },
				},
			},
		},
	},
};

/** What the service needs from the plugin side, as published at `plugins.instances`. */
interface InstanceInfo {
	status?: string;
	provides?: string[];
	widgets?: WidgetTemplate[];
}

/** Capabilities a widget type uses: required, then optional. */
export function typeCapabilities(type: WidgetType): string[] {
	return [...type.requires, ...(type.optional ?? [])];
}

/** Can be set up on the admin remote: opens as an app, or is glance only (ADR-034). */
export const isConfigurable = (type: WidgetType | undefined): boolean =>
	!!type && (type.launchable || type.configurable === true);

/** Separates instance and template key in `settings.core.widgetTemplatesApplied`. */
const templateKey = (instanceId: string, key: string) => `${instanceId}/${key}`;

export interface SettingsAccess {
	get(): Settings;
	/** Internal change, not through `settings.update`'s exposure or PIN. */
	update(patch: Partial<Settings>): Settings;
}

export class ConfiguredWidgets {
	private current: ConfiguredWidget[] = [];

	constructor(
		private readonly state: StateTree,
		private readonly settings: SettingsAccess,
		private readonly capabilities: CapabilityStore,
		private readonly types: () => Iterable<WidgetType>,
	) {
		this.capabilities.setMapped((id) => this.mappedInstances().has(id));
		this.state.subscribe("settings.core", () => this.publish(), {
			immediate: false,
		});
		this.state.subscribe("plugins.instances", () => this.applyTemplates(), {
			immediate: false,
		});
		this.publish();
	}

	/** Publish again: the widget types changed (a plugin declared web widgets, ADR-033). */
	refresh(): void {
		this.publish();
	}

	/** Every configured widget, hidden ones included. */
	all(): readonly ConfiguredWidget[] {
		return this.current;
	}

	get(id: string): ConfiguredWidget | undefined {
		return this.current.find((w) => w.id === id);
	}

	/** Instances named by any configured widget's mapping: a restricted one is reachable then. */
	mappedInstances(): Set<string> {
		const out = new Set<string>();
		for (const w of this.current)
			for (const m of Object.values(w.sources))
				if (m.mode !== "default") for (const id of m.instances) out.add(id);
		return out;
	}

	/**
	 * The instances a configured widget's mapped capabilities resolve to now (ADR-029): for
	 * `prefer`, the first listed instance that is not down (none when all are down); for `all`,
	 * every listed instance that exists, or every unrestricted provider when none is listed.
	 * Capabilities on the core default are left out.
	 */
	resolve(id: string): Record<string, string[]> | undefined {
		const w = this.get(id);
		if (!w) return undefined;
		const instances = this.instances();
		const out: Record<string, string[]> = {};
		for (const [capability, m] of Object.entries(w.sources)) {
			if (m.mode === "prefer") {
				const first = m.instances.find(
					(i) => instances[i] && instances[i].status !== "down",
				);
				out[capability] = first ? [first] : [];
			} else if (m.mode === "all") {
				out[capability] = m.instances.length
					? m.instances.filter((i) => instances[i])
					: this.providers(capability).filter(
							(i) => !this.capabilities.isRestricted(i),
						);
			}
		}
		return out;
	}

	/**
	 * The household's own app that shows the same as a type's default app does now, unless they gave
	 * that one a name too. A plugin's template adds one, "Sam's books" beside "Listen": to someone who
	 * asks for the books, the two are one.
	 */
	ownAppFor(
		w: ConfiguredWidget,
		among: readonly ConfiguredWidget[],
	): string | undefined {
		const shown = w.isDefault && !w.name ? this.shows(w) : "";
		if (!shown) return undefined;
		return among.find(
			(o) => o.type === w.type && !o.isDefault && this.shows(o) === shown,
		)?.id;
	}

	/** Where an app has all that it requires from; empty for one that requires nothing. */
	private shows({ id, type }: ConfiguredWidget): string {
		const own = this.resolve(id) ?? {};
		return (this.typeOf(type)?.requires ?? [])
			.map((c) => `${c}:${(own[c] ?? this.byDefault(c)).join()}`)
			.join(" ");
	}

	/** The core's choice: every unrestricted provider of a merged capability, one of any other. */
	private byDefault(capability: string): string[] {
		if (MERGED_CAPABILITIES.has(capability))
			return this.providers(capability).filter(
				(i) => !this.capabilities.isRestricted(i),
			);
		return [this.capabilities.selectedProvider(capability) ?? ""];
	}

	/** Whether a page of a glance-only app has something to show, or could have (ADR-034). */
	hasSource(id: string, capability: string): boolean {
		const w = this.get(id);
		if (!w) return false;
		const items = w.items?.[capability];
		if (items) return items.length > 0;
		const m = w.sources[capability];
		if (m && m.mode !== "default" && m.instances.length) return true;
		const published = this.state.get("plugins.providers")?.[capability] ?? [];
		return published.some((i) => !this.capabilities.isRestricted(i));
	}

	/**
	 * Available (ADR-029): its type is set up (launchable, built), and every required capability
	 * resolves to at least one instance that exists. Hidden or not is the dock's business.
	 */
	isAvailable(id: string, showUnprovided = false): boolean {
		const w = this.get(id);
		const type = w ? this.typeOf(w.type) : undefined;
		if (!w || !type?.launchable) return false;
		if (showUnprovided) return true;
		const instances = this.instances();
		const published = this.state.get("plugins.providers") ?? {};
		return type.requires.every((capability) => {
			const m = w.sources[capability];
			const having = published[capability] ?? [];
			if (!m || m.mode === "default" || !m.instances.length)
				return (type.needsData ? having : this.providers(capability)).some(
					(i) => !this.capabilities.isRestricted(i),
				);
			return m.instances.some((i) =>
				type.needsData ? having.includes(i) : !!instances[i],
			);
		});
	}

	/** Checks `settings.update`'s `widgets` and `pinnedApps` together; throws CommandError. */
	validate(next: Settings, patch: Partial<Settings>): void {
		if (patch.widgets) {
			const ids = new Set<string>();
			const before = new Map(
				this.settings.get().widgets.map((w) => [w.id, JSON.stringify(w)]),
			);
			for (const w of next.widgets) {
				if (ids.has(w.id))
					throw invalid(`Two configured widgets are called ${w.id}`);
				ids.add(w.id);
				const type = this.typeOf(w.type);
				// Its plugin is not running, so its type is not known now: kept as it is stored, so it
				// neither stops other apps from being saved nor is lost while a plugin is off.
				if (!type && before.get(w.id) === JSON.stringify(w)) continue;
				if (!type || !isConfigurable(type))
					throw invalid(`Not a widget type that can be opened: ${w.type}`);
				if (!type.launchable && w.hidden)
					throw invalid("A glance-only app is not hidden");
				if (w.items && type.launchable)
					throw invalid("Only a glance-only app chooses items");
				const asDefault = this.typeOf(w.id);
				if (asDefault && w.id !== w.type)
					throw invalid(`${w.id} is the ${w.id} widget's own id`);
				if (w.hidden && w.id !== w.type)
					throw invalid("Only a type's own app is hidden; others are removed");
				const uses = new Set(typeCapabilities(type));
				for (const [capability, m] of Object.entries(w.sources ?? {})) {
					if (!uses.has(capability))
						throw invalid(`The ${w.type} widget does not use ${capability}`);
					if (m.mode === "all" && !MERGED_CAPABILITIES.has(capability))
						throw invalid(`${capability} shows one source at a time`);
					if (
						m.mode !== "default" &&
						new Set(m.instances).size !== m.instances.length
					)
						throw invalid("An instance is listed twice");
					if (m.mode === "prefer" && !type.launchable)
						throw invalid("A glance-only app shows its sources together");
				}
				for (const [capability, items] of Object.entries(w.items ?? {})) {
					if (!uses.has(capability))
						throw invalid(`The ${w.type} widget does not use ${capability}`);
					if (
						new Set(items.map((i) => `${i.instance}/${i.id}`)).size !==
						items.length
					)
						throw invalid("An item is listed twice");
				}
			}
		}
		if (patch.widgets || patch.pinnedApps) {
			const pinned = next.pinnedApps;
			if (new Set(pinned).size !== pinned.length)
				throw new CommandError("invalid-pinned-apps", "An app is pinned twice");
			const known = new Set(
				this.effective(next.widgets)
					.filter((w) => !w.glanceOnly)
					.map((w) => w.id),
			);
			// A pin of an app whose plugin is not running stays; it only cannot be new.
			const before = new Set(this.settings.get().pinnedApps);
			const unknown = pinned.find(
				(p) =>
					!known.has(p) &&
					!(
						before.has(p) &&
						!this.typeOf(p) &&
						(p.startsWith(WEB_TYPE_PREFIX) ||
							next.widgets.some((w) => w.id === p && !this.typeOf(w.type)))
					),
			);
			if (unknown)
				throw new CommandError(
					"invalid-pinned-apps",
					`Not an app that can be pinned: ${unknown}`,
				);
		}
	}

	/**
	 * An instance is gone from the host configuration (not merely stopped, disabled or
	 * restarted): drop it from every mapping. A configured widget left with a required
	 * capability mapped to nothing is removed and unpinned; a default one goes back to the
	 * core default for that capability. Its templates may apply again if it comes back.
	 */
	forgetInstance(instanceId: string): void {
		const s = this.settings.get();
		const widgets: StoredConfiguredWidget[] = [];
		const removed = new Set<string>();
		let changed = false;
		for (const stored of s.widgets) {
			const type = this.typeOf(stored.type);
			const sources: Record<string, SourceMapping> = {};
			let orphaned = false;
			for (const [capability, m] of Object.entries(stored.sources ?? {})) {
				if (m.mode === "default" || !m.instances.includes(instanceId)) {
					sources[capability] = m;
					continue;
				}
				const rest = m.instances.filter((i) => i !== instanceId);
				if (rest.length) {
					changed = true;
					sources[capability] = { ...m, instances: rest };
				} else if (type?.configurable) {
					// A glance-only page with no chosen source left shows nothing: it must not
					// go back to every source (ADR-034). It stays mapped to the missing one.
					sources[capability] = m;
				} else if (stored.id === stored.type) {
					// A type's own app cannot be removed: back to the core default.
					changed = true;
				} else if (
					(type?.requires as string[] | undefined)?.includes(capability)
				) {
					changed = true;
					orphaned = true;
				} else {
					// Optional: still mapped to nothing, never falling back to the default.
					sources[capability] = m;
				}
			}
			if (orphaned) {
				removed.add(stored.id);
				continue;
			}
			const { sources: _old, ...rest } = stored;
			if (rest.items) {
				rest.items = Object.fromEntries(
					Object.entries(rest.items).map(([c, list]) => {
						const kept = list.filter((i) => i.instance !== instanceId);
						if (kept.length !== list.length) changed = true;
						return [c, kept];
					}),
				);
			}
			widgets.push(Object.keys(sources).length ? { ...rest, sources } : rest);
		}
		const prefix = `${instanceId}/`;
		const applied = s.widgetTemplatesApplied.filter(
			(k) => !k.startsWith(prefix),
		);
		if (!changed && applied.length === s.widgetTemplatesApplied.length) return;
		this.settings.update({
			widgets,
			pinnedApps: s.pinnedApps.filter((p) => !removed.has(p)),
			widgetTemplatesApplied: applied,
		});
	}

	/** Whether an app shows what a restricted instance has, such as the children's library. */
	isRestricted({ type, sources }: ConfiguredWidget): boolean {
		const page = this.typeOf(type)?.web?.instanceId;
		return [
			...Object.values(sources).flatMap((m) =>
				m.mode === "default" ? [] : m.instances,
			),
			...(page ? [page] : []),
		].some((id) => this.capabilities.isRestricted(id));
	}

	/** Forget every instance the host configuration no longer has (at start-up). */
	forgetMissing(configured: Iterable<string>): void {
		const keep = new Set(configured);
		const named = new Set<string>(this.mappedInstances());
		for (const k of this.settings.get().widgetTemplatesApplied)
			named.add(k.slice(0, k.indexOf("/")));
		for (const w of this.settings.get().widgets)
			for (const list of Object.values(w.items ?? {}))
				for (const i of list) named.add(i.instance);
		for (const id of named) if (!keep.has(id)) this.forgetInstance(id);
		this.forgetWebApps([...keep]);
	}

	/**
	 * Apps of web widget types (ADR-033) go with their instance. Its type is not known any more,
	 * so the instance is told from the type's id. One that could be a configured instance's stays:
	 * ids may hold dashes, and a plugin that is off has not declared its types.
	 */
	private forgetWebApps(configured: string[]): void {
		const gone = (type: string) =>
			type.startsWith(WEB_TYPE_PREFIX) &&
			!this.typeOf(type) &&
			!configured.some((id) => type.startsWith(`${WEB_TYPE_PREFIX}${id}-`));
		const s = this.settings.get();
		const removed = new Set(
			s.widgets.filter((w) => gone(w.type)).map((w) => w.id),
		);
		const pinnedApps = s.pinnedApps.filter((p) => !removed.has(p) && !gone(p));
		if (!removed.size && pinnedApps.length === s.pinnedApps.length) return;
		this.settings.update({
			widgets: s.widgets.filter((w) => !removed.has(w.id)),
			pinnedApps,
		});
	}

	/** Add a configured widget from each template of a started instance not applied before. */
	private applyTemplates(): void {
		const s = this.settings.get();
		const applied = new Set(s.widgetTemplatesApplied);
		const added: StoredConfiguredWidget[] = [];
		const ids = new Set(this.effective(s.widgets).map((w) => w.id));
		for (const [instanceId, info] of Object.entries(this.instances())) {
			for (const t of info.widgets ?? []) {
				const key = templateKey(instanceId, t.key);
				if (applied.has(key)) continue;
				const restricted = this.capabilities.isRestricted(instanceId);
				if (t.restricted !== undefined && t.restricted !== restricted) continue;
				applied.add(key);
				const type = this.typeOf(t.type);
				if (!type?.launchable) continue;
				const uses = new Set(typeCapabilities(type));
				const sources: Record<string, SourceMapping> = {};
				for (const c of t.capabilities)
					if (uses.has(c))
						sources[c] = MERGED_CAPABILITIES.has(c)
							? { mode: "all", instances: [instanceId] }
							: { mode: "prefer", instances: [instanceId] };
				const id = uniqueId(
					slug(`${instanceId}-${t.key}`),
					(candidate) => ids.has(candidate) || !!this.typeOf(candidate),
				);
				ids.add(id);
				added.push({
					id,
					type: t.type,
					name: t.name,
					...(t.icon ? { icon: t.icon } : {}),
					sources,
					origin: { instanceId, template: t.key },
				});
			}
		}
		if (applied.size === s.widgetTemplatesApplied.length) return;
		const widgets = [...s.widgets, ...added].slice(0, MAX_CONFIGURED_WIDGETS);
		this.settings.update({
			widgets,
			widgetTemplatesApplied: [...applied],
		});
	}

	private effective(
		stored: readonly StoredConfiguredWidget[],
	): ConfiguredWidget[] {
		const byId = new Map(stored.map((w) => [w.id, w]));
		const out: ConfiguredWidget[] = [];
		for (const type of this.types()) {
			if (!isConfigurable(type)) continue;
			const own = byId.get(type.type);
			out.push(
				this.build({ ...own, id: type.type, type: type.type }, type, true),
			);
		}
		for (const w of stored) {
			if (this.typeOf(w.id)) continue;
			const type = this.typeOf(w.type);
			if (type && isConfigurable(type)) out.push(this.build(w, type, false));
		}
		return out;
	}

	private build(
		w: StoredConfiguredWidget,
		type: WidgetType,
		isDefault: boolean,
	): ConfiguredWidget {
		const uses = new Set(typeCapabilities(type));
		const sources = Object.fromEntries(
			Object.entries(w.sources ?? {}).filter(
				([c, m]) => uses.has(c) && m.mode !== "default",
			),
		);
		return {
			id: w.id,
			type: type.type,
			...(w.name ? { name: w.name } : type.name ? { name: type.name } : {}),
			icon: w.icon ?? type.icon,
			sources,
			...(w.items && !type.launchable
				? {
						items: Object.fromEntries(
							Object.entries(w.items).filter(([c]) => uses.has(c)),
						),
					}
				: {}),
			...(type.launchable ? {} : { glanceOnly: true as const }),
			hidden: isDefault && w.hidden === true,
			isDefault,
			...(w.origin ? { origin: w.origin } : {}),
		};
	}

	private typeOf(type: string): WidgetType | undefined {
		for (const t of this.types()) if (t.type === type) return t;
		return undefined;
	}

	private instances(): Record<string, InstanceInfo> {
		return this.state.get("plugins.instances") ?? {};
	}

	/** Instances that provide a capability: declared at their last start, or have provided data. */
	private providers(capability: string): string[] {
		const out = new Set(
			this.state.get("plugins.providers")?.[capability] ?? [],
		);
		for (const [id, info] of Object.entries(this.instances()))
			if (info.provides?.includes(capability)) out.add(id);
		return [...out];
	}

	private publish(): void {
		this.current = this.effective(this.settings.get().widgets);
		this.state.set(
			"settings.widgets",
			Object.fromEntries(this.current.map((w) => [w.id, w])),
		);
	}
}

const invalid = (message: string) =>
	new CommandError("invalid-widgets", message);

function slug(text: string): string {
	return (
		text
			.toLowerCase()
			.replace(/[^a-z0-9-]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 56) || "app"
	);
}

function uniqueId(base: string, taken: (id: string) => boolean): string {
	if (!taken(base)) return base;
	for (let n = 2; ; n++) if (!taken(`${base}-${n}`)) return `${base}-${n}`;
}
