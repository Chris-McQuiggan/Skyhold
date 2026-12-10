/**
 * The app Now playing opens, in the element and in the dock: the one whose source is playing.
 *
 * Nothing here names an app or a plugin. An app fits when its type requires the capability the
 * media came from and its source mapping (ADR-029) resolves to the instance playing, so with
 * two music providers, or each person's own books, a tap opens the app mapped to the one
 * playing and never another. None fits: the tap goes nowhere. Of several that fit, the one open
 * comes first, then the one last used, then one mapped to that instance, then catalog order.
 */
import {
	splitId,
	type HubItem,
	type CastSource,
	type WebNowPlaying,
	type WidgetType,
	type WidgetInstance,
} from "@skyhold/core";
import { useCoreState, useInvoke } from "../../bridge/useCore";
import { configuredOf, useAppName, useApps } from "../../dock/apps";

export interface MediaApp {
	configured: string;
	name: string;
	/** The room player to show there. */
	player?: string;
}

export function useMediaApp() {
	const invoke = useInvoke();
	const { available } = useApps();
	const types = useCoreState<Record<string, WidgetType>>("widgets.types", {});
	const castSource = useCoreState<CastSource | null>("media.castSource", null);
	const appName = useAppName();
	const instances = useCoreState<Record<string, WidgetInstance>>(
		"widgets.instances",
		{},
	);
	const plugins = useCoreState<Record<string, { status?: string } | undefined>>(
		"plugins.instances",
		{},
	);
	const selected = {
		"media.library": useCoreState<{ provider: string } | null>(
			"plugins.capabilities.media.library",
			null,
		),
		"spoken.library": useCoreState<{ provider: string } | null>(
			"plugins.capabilities.spoken.library",
			null,
		),
	};

	/** An app's widgets, open or kept for resuming, the open and last used first. */
	const widgetsOf = (configured: string) =>
		Object.values(instances.value)
			.filter((w) => !w.element && configuredOf(w) === configured)
			.sort(
				(a, b) =>
					Number(b.status === "open") - Number(a.status === "open") ||
					b.lastUsedAt - a.lastUsedAt,
			);

	function find(
		capability: keyof typeof selected,
		id: string,
	): MediaApp | null {
		const instance = splitId(id)?.instanceId;
		if (!instance) return null;
		const fits = available.value
			.filter((a) => types.value[a.type]?.requires.includes(capability))
			.map((app) => {
				const m = app.sources[capability];
				const mapped = !!m && m.mode !== "default";
				const source = !mapped
					? selected[capability].value?.provider
					: m.instances.find(
							(i) => plugins.value[i] && plugins.value[i].status !== "down",
						);
				const widget = widgetsOf(app.id)[0];
				return {
					app,
					fits: source === instance,
					mapped,
					open: widget?.status === "open",
					usedAt: widget?.lastUsedAt ?? 0,
				};
			})
			.filter((c) => c.fits)
			.sort(
				(a, b) =>
					Number(b.open) - Number(a.open) ||
					b.usedAt - a.usedAt ||
					Number(b.mapped) - Number(a.mapped),
			);
		const app = fits[0]?.app;
		return app ? { configured: app.id, name: appName(app) } : null;
	}

	const appForWeb = (web: WebNowPlaying): MediaApp => ({
		configured: web.configured,
		name: web.name,
	});
	/** The hub player's item: from someone's spoken library, else from a music library. */
	const appForHub = (item: HubItem): MediaApp | null =>
		find(
			item.source === "spoken" ? "spoken.library" : "media.library",
			item.id,
		);
	/** A player's app: the one for its provider's library, showing that player. */
	function appForPlayer({ player }: { player: string }): MediaApp | null {
		const music = find("media.library", player);
		return music ? { ...music, player } : find("spoken.library", player);
	}
	/**
	 * A cast: the app of the provider streaming it to this hub (`media.castSource`). One from a
	 * phone or anything else has none.
	 */
	const appForCast = (): MediaApp | null =>
		castSource.value && appForPlayer(castSource.value);

	/** Go to the app: where it is when it is open, else in the adult zone. */
	async function openApp(app: MediaApp) {
		const open = widgetsOf(app.configured).find((w) => w.status === "open");
		let widgetId = open?.id;
		if (open) await invoke("widget.focus", { widgetId });
		else {
			const r = await invoke<{ widgetId: string }>("widget.open", {
				configured: app.configured,
				target: { zone: "adult" },
			});
			if (r.status === "ok") widgetId = r.value.widgetId;
		}
		if (!widgetId || !app.player) return;
		// Only the player changes: the app keeps its place.
		const snapshot = instances.value[widgetId]?.snapshot;
		await invoke("widget.snapshot", {
			widgetId,
			snapshot: { ...(snapshot as object | undefined), player: app.player },
		});
	}

	return { appForWeb, appForHub, appForPlayer, appForCast, openApp };
}
