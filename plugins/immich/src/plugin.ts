/**
 * Immich datasource plugin (docs/plugins/immich.md). Provides `photos`: sources and features as
 * state, the schema's queries, and images and video through the media path. Read-only. The
 * definition is built by a factory so tests can run it in-process against a fake Immich server;
 * its parts share one `Connection`.
 */
import {
	RestError,
	failureFields,
	invalidSettings,
	probeHttp,
	type PhotosQueries,
	type PluginDefinition,
	type ProbeParams,
	type ProbeResult,
	hubReasons,
} from "@skyhold/sdk";
import { DiskCache } from "@skyhold/sdk/disk-cache";
import { immichApi, supported } from "./api";
import { Connection, type ImmichDeps } from "./connection";
import { createDetails } from "./details";
import { places } from "./mapping";
import { createMediaHandler } from "./media-path";
import { createSearch } from "./search";
import { parseSettings } from "./settings";
import { Sources } from "./sources";
import packageJson from "../package.json";

export type { ImmichDeps } from "./connection";

export const PLUGIN_ID = "immich";
export const VERSION = packageJson.version;

const RETRY_MS = 60_000;

export function createImmichPlugin(deps: ImmichDeps = {}): PluginDefinition {
	const every = deps.setInterval ?? ((fn, ms) => setInterval(fn, ms));
	const stopEvery =
		deps.clearInterval ??
		((h) => clearInterval(h as ReturnType<typeof setInterval>));
	const conn = new Connection(deps);
	const sources = new Sources(conn);
	const search = createSearch(conn, () => sources.features);
	let images: DiskCache | null = null;
	const media = createMediaHandler(conn, () => images);
	const details = createDetails(conn, () => images, media);
	let timers: unknown[] = [];
	conn.onKeyRejected = stopTimers;

	function stopTimers(): void {
		for (const t of timers) stopEvery(t);
		timers = [];
	}

	async function connect(): Promise<boolean> {
		const ctx = conn.ctx!;
		try {
			const v = await conn.api!.get<{
				major: number;
				minor: number;
				patch: number;
			}>("/server/version");
			if (!supported(v)) {
				conn.down = true;
				ctx.health(
					"down",
					hubReasons.unsupportedVersion(
						"Immich",
						`${v.major}.${v.minor}.${v.patch}`,
						"3.4",
					),
				);
				return false;
			}
			await sources.refresh();
			ctx.log("info", "Connected to Immich", {
				version: `${v.major}.${v.minor}.${v.patch}`,
			});
			return true;
		} catch (error) {
			if (error instanceof RestError && error.kind === "auth") {
				conn.down = true;
				ctx.health("down", hubReasons.rejected("Immich", "apiKey"));
			} else ctx.health("degraded", hubReasons.unavailable("Immich"));
			// The kind and status only: never the key, a URL with parameters or a response body.
			ctx.log("warn", "Connecting to Immich failed", {
				...failureFields(error),
				...(error instanceof RestError
					? {}
					: { name: String((error as Error)?.name) }),
				message: String((error as Error)?.message ?? error).slice(0, 200),
				...((error as { cause?: { code?: unknown } })?.cause?.code
					? {
							cause: String((error as { cause: { code: unknown } }).cause.code),
						}
					: {}),
			});
			return false;
		}
	}

	/** Test connection (ADR-031): GET /api/users/me with the API key. */
	const probe = async ({
		settings: raw,
		credentials,
	}: ProbeParams): Promise<ProbeResult> => {
		let url: string;
		try {
			url = parseSettings(raw).url;
		} catch (error) {
			return invalidSettings((error as Error).message);
		}
		const key = credentials.apiKey;
		if (!key) return invalidSettings("No API key is set");
		return probeHttp(
			`${url}/api/users/me`,
			{ "x-api-key": key, Accept: "application/json" },
			deps.fetch ? { fetch: deps.fetch } : {},
		);
	};

	return {
		pluginId: PLUGIN_ID,
		probe,
		version: VERSION,
		provides: ["photos"],
		media,
		queries: {
			"photos.list": (p) =>
				search.list(p as PhotosQueries["photos.list"]["params"]),
			"photos.deck": (p) =>
				search.deck(p as PhotosQueries["photos.deck"]["params"]),
			"photos.get": (p) =>
				details.get((p as PhotosQueries["photos.get"]["params"]).id),
			"photos.timeline": (p) =>
				search.timeline(p as PhotosQueries["photos.timeline"]["params"]),
			"photos.places": async () => ({
				places: places(await sources.allMarkers()),
			}),
			"photos.markers": async () => {
				const all = await sources.allMarkers();
				return {
					markers: all
						.slice(0, 50_000)
						.map((m) => ({ id: m.id, latitude: m.lat, longitude: m.lon })),
					truncated: all.length > 50_000,
				};
			},
		},
		async start(context) {
			conn.ctx = context;
			try {
				conn.settings = parseSettings(context.settings);
			} catch (error) {
				context.health("down", hubReasons.settings((error as Error).message));
				return;
			}
			const settings = conn.s;
			const key = context.credentials.apiKey;
			if (!key) {
				context.health("down", hubReasons.missing("apiKey"));
				return;
			}
			conn.api = immichApi(settings.url, key, deps.fetch);
			if (deps.cache !== false && context.dataDir)
				images = new DiskCache(
					`${context.dataDir}/images`,
					settings.imageCacheMb * 1024 * 1024,
				);
			const refresh = () =>
				void sources.refresh().catch((e) => {
					try {
						conn.fail(e, "Refreshing sources");
					} catch {
						// reported through health
					}
				});
			const refreshMs = settings.refreshMinutes * 60_000;
			if (await connect()) timers.push(every(refresh, refreshMs));
			else if (!conn.down) {
				const retry = every(async () => {
					if (conn.down || (await connect())) {
						stopEvery(retry);
						timers = timers.filter((t) => t !== retry);
						if (!conn.down) timers.push(every(refresh, refreshMs));
					}
				}, RETRY_MS);
				timers.push(retry);
			}
		},
		stop() {
			stopTimers();
		},
	};
}
