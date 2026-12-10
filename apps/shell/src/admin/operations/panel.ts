import {
	CONFIGURED_WIDGETS_SCHEMA,
	DEFAULT_TEMPLATES,
	MERGED_CAPABILITIES,
	SETTINGS_PATCH_SCHEMA,
	type Settings,
	type StoredConfiguredWidget,
} from "@skyhold/core";
import { AdminError } from "../errors";
import {
	NONE,
	obj,
	stoppedInstances,
	type OperationDeps,
	type OperationTable,
} from "./common";

const LAYOUT_ID = obj(
	{ layoutId: { type: "string", enum: DEFAULT_TEMPLATES.map((t) => t.id) } },
	["layoutId"],
);

/** The core's layout errors (`unknown-layout`) as admin errors. */
function layoutError<T>(fn: () => T): T {
	try {
		return fn();
	} catch (error) {
		throw new AdminError(
			(error as { code?: string }).code ?? "invalid-layout",
			(error as Error).message,
		);
	}
}

/** A reach zone boundary in canvas px, as the panel's `layout.fit-zones` takes it. */
const ZONE_PX = { type: "integer", minimum: 0, maximum: 4096 } as const;

/** What the panel also changes in its own Settings: display, sound, apps, layouts, mounting and PIN. */
export function panelOperations({ services }: OperationDeps) {
	return {
		// --- Display settings (settings.core), without the settings PIN --------------------
		"settings.read": {
			args: NONE,
			audit: false,
			run: () => services.settings.get(),
		},
		"settings.update": {
			args: SETTINGS_PATCH_SCHEMA,
			run: (patch: Partial<Settings>, ctx) => {
				ctx.detail = Object.keys(patch).join(", ");
				try {
					return services.settings.update(patch);
				} catch (error) {
					const code = (error as { code?: string }).code;
					throw new AdminError(
						code ?? "invalid-settings",
						(error as Error).message,
					);
				}
			},
		},
		// --- Sound output (design 4.5): the admin chooses it; the panel sets the volume ---------
		"audio.read": {
			args: NONE,
			audit: false,
			run: () => services.audio.read(),
		},
		"audio.select": {
			args: obj(
				{
					id: {
						oneOf: [
							{ type: "null" },
							{ type: "string", minLength: 1, maxLength: 256 },
						],
					},
				},
				["id"],
			),
			run: async ({ id }: { id: string | null }, ctx) => {
				ctx.detail = id ?? "automatic";
				try {
					return await services.audio.select(id);
				} catch (error) {
					const code = (error as { code?: string }).code;
					throw new AdminError(code ?? "unavailable", (error as Error).message);
				}
			},
		},
		// --- Apps: configured widgets and their sources (ADR-029) ---------------
		"widgets.read": {
			args: NONE,
			audit: false,
			run: () => ({
				...services.widgets.read(),
				stored: services.settings.get().widgets,
				pinned: services.settings.get().pinnedApps,
				instances: services.plugins.statuses().map((i) => ({
					instanceId: i.instanceId,
					pluginId: i.pluginId,
					status: i.status,
					provides: i.provides,
					...(i.restricted ? { restricted: true } : {}),
				})),
				stopped: stoppedInstances(services),
				// Capabilities whose apps show every listed source together (`all`).
				merged: [...MERGED_CAPABILITIES],
			}),
		},
		"widgets.update": {
			args: obj({ widgets: CONFIGURED_WIDGETS_SCHEMA }, ["widgets"]),
			run: ({ widgets }: { widgets: StoredConfiguredWidget[] }, ctx) => {
				const before = services.settings.get();
				// An app that is removed also leaves the dock, as on the panel before: an added app
				// is dropped, and a type's own app is kept as hidden so it can be added back.
				const kept = new Set(widgets.map((w) => w.id));
				const wasHidden = new Set(
					before.widgets.filter((w) => w.hidden).map((w) => w.id),
				);
				const removed = new Set([
					...before.widgets
						.filter((w) => w.id !== w.type && !kept.has(w.id))
						.map((w) => w.id),
					...widgets
						.filter((w) => w.hidden && !wasHidden.has(w.id))
						.map((w) => w.id),
				]);
				const pinnedApps = before.pinnedApps.filter((id) => !removed.has(id));
				const changed = [
					...new Set([
						...widgets.map((w) => w.id),
						...before.widgets.map((w) => w.id),
					]),
				].filter(
					(id) =>
						JSON.stringify(widgets.find((w) => w.id === id)) !==
						JSON.stringify(before.widgets.find((w) => w.id === id)),
				);
				ctx.detail = changed.join(", ") || "no changes";
				try {
					services.settings.update({
						widgets,
						...(pinnedApps.length !== before.pinnedApps.length
							? { pinnedApps }
							: {}),
					});
				} catch (error) {
					const code = (error as { code?: string }).code;
					throw new AdminError(
						code ?? "invalid-widgets",
						(error as Error).message,
					);
				}
				return { changed };
			},
		},
		// --- Default layouts: what the panel's Reset to default puts back -------------------
		"layouts.read": {
			args: NONE,
			audit: false,
			run: () => ({ layouts: services.layouts.layoutDefaults() }),
		},
		"layouts.setDefault": {
			args: LAYOUT_ID,
			run: ({ layoutId }: { layoutId: string }, ctx) => {
				ctx.detail = layoutId;
				return layoutError(() => services.layouts.setLayoutDefault(layoutId));
			},
		},
		"layouts.resetDefault": {
			args: LAYOUT_ID,
			run: ({ layoutId }: { layoutId: string }, ctx) => {
				ctx.detail = layoutId;
				return layoutError(() => services.layouts.resetLayoutDefault(layoutId));
			},
		},
		// Custom reach zones that a layout fits only with scrolling: turn it on, then save them.
		"layouts.fitZones": {
			args: obj({ stretchBottomPx: ZONE_PX, adultBottomPx: ZONE_PX }, [
				"stretchBottomPx",
				"adultBottomPx",
			]),
			run: (
				boundaries: { stretchBottomPx: number; adultBottomPx: number },
				ctx,
			) => {
				ctx.detail = `${boundaries.stretchBottomPx}, ${boundaries.adultBottomPx}`;
				return layoutError(() => services.layouts.fitZones(boundaries));
			},
		},
		// --- The panel: mounting, zones and sound files, for its settings (read only) --------
		"panel.read": {
			args: NONE,
			audit: false,
			run: () => services.panel.read(),
		},
		// --- Settings PIN (R8) ---------------------------------------------------------------
		"pin.status": {
			args: NONE,
			audit: false,
			run: () => services.pin.adminStatus(),
		},
		"pin.set": {
			args: obj({ pin: { type: "string", pattern: "^[0-9]{4,8}$" } }, ["pin"]),
			reauth: true,
			run: async ({ pin }: { pin: string }) => {
				await services.pin.adminSet(pin);
			},
		},
		"pin.remove": {
			args: NONE,
			reauth: true,
			run: () => services.pin.reset("admin remote"),
		},
		"pin.clearLockout": {
			args: NONE,
			run: () => services.pin.clearLockout(),
		},
	} satisfies Partial<OperationTable>;
}
