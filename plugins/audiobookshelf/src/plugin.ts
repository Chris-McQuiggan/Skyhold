/**
 * Audiobookshelf datasource plugin (docs/plugins/audiobookshelf.md). One instance per person
 * (D3), acting as that person's Audiobookshelf user with their own API key (D6). Provides
 * `spoken.library` for the Listen widget and the hub player (D2, D4); writes back only listening
 * sessions and finished state (D9). The definition is built by a factory so tests can run it
 * in-process against a fake Audiobookshelf server; its parts share one `Connection`.
 */
import {
	invalidSettings,
	probeHttp,
	type PluginDefinition,
	type ProbeParams,
	type ProbeResult,
	type SpokenQueries,
	healthReason,
	hubReasons,
} from "@skyhold/sdk";
import { DiskCache } from "@skyhold/sdk/disk-cache";
import { absApi } from "./api";
import { Connection, type AudiobookshelfDeps } from "./connection";
import { History } from "./history";
import { createLibrary } from "./library";
import { createMediaHandler } from "./media-path";
import { createPlaces } from "./places";
import { Sessions } from "./sessions";
import { parseSettings, type Settings } from "./settings";
import { Updates } from "./updates";
import packageJson from "../package.json";

export type { AudiobookshelfDeps } from "./connection";

export const PLUGIN_ID = "audiobookshelf";
export const VERSION = packageJson.version;
export const SET_POSITION_COMMAND = "plugin.audiobookshelf.set-position";
export const SET_FINISHED_COMMAND = "plugin.audiobookshelf.set-finished";

/** While the server is unreachable, positions are tried this often and otherwise kept. */
const SYNC_RETRY_MS = 30_000;

export function createAudiobookshelfPlugin(
	deps: AudiobookshelfDeps = {},
): PluginDefinition {
	const conn = new Connection(deps);
	const updates = new Updates(conn);
	const library = createLibrary(conn);
	const places = createPlaces(conn);
	let covers: DiskCache | null = null;
	const media = createMediaHandler(conn, () => covers);
	let syncTriedAt = 0;
	conn.onUnreachable = () => updates.scheduleRetry();
	conn.onKeyRejected = () => updates.stop();

	/** Test connection (ADR-031): GET /api/me with the key. */
	const probe = async ({
		settings: raw,
		credentials,
	}: ProbeParams): Promise<ProbeResult> => {
		let s: Settings;
		try {
			s = parseSettings(raw);
		} catch (error) {
			return invalidSettings((error as Error).message);
		}
		const apiKey = credentials.apiKey;
		if (!apiKey) return invalidSettings("No API key is set");
		return probeHttp(
			`${s.url}/api/me`,
			{ Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
			deps.fetch ? { fetch: deps.fetch } : {},
		);
	};

	return {
		pluginId: PLUGIN_ID,
		version: VERSION,
		provides: ["spoken.library"],
		// One configured widget per person (D3), named in the instance's settings.
		widgets: (raw) => {
			const s = parseSettings(raw);
			return [
				{
					key: "listen",
					type: "listen",
					name: s.widgetName,
					icon: "headphones",
					capabilities: ["spoken.library"],
				},
			];
		},
		// The `audiobookshelf` web widget: Audiobookshelf's own web UI, for adding podcasts and the
		// rest. Not for a child's instance, so a child cannot sign into another account there.
		webWidgets: (raw) => {
			const s = parseSettings(raw);
			if (s.child) return [];
			return [
				{
					key: "audiobookshelf",
					name: "Audiobookshelf",
					icon: "headphones",
					startUrl: `${s.url}/`,
					scope: { kind: "domain", host: new URL(s.url).hostname },
					media: true,
					resumeWindowMs: 30 * 60_000,
				},
			];
		},
		probe,
		media,
		queries: {
			"spoken.home": (p) =>
				library.home(p as SpokenQueries["spoken.home"]["params"]),
			"spoken.list": (p) =>
				library.list(p as SpokenQueries["spoken.list"]["params"]),
			"spoken.item": (p) =>
				library.item(p as SpokenQueries["spoken.item"]["params"]),
			"spoken.search": (p) =>
				library.search(p as SpokenQueries["spoken.search"]["params"]),
			"spoken.play": (p) => {
				const q = p as SpokenQueries["spoken.play"]["params"];
				return conn.call("Starting a session", () =>
					conn.sessions!.play(q.id, q.startSec, conn.s.defaultRate),
				);
			},
			"spoken.history": (p) =>
				places.history(p as SpokenQueries["spoken.history"]["params"]),
			"spoken.resume": (p) =>
				conn.call("Checking where to resume", () =>
					conn.sessions!.resume(p as SpokenQueries["spoken.resume"]["params"]),
				),
			"spoken.progress": async (p) => {
				// Never fails the hub player: a failed sync is kept and retried (Failure behaviour).
				// Attempts that time out must not queue up in front of a question (`spoken.resume`).
				const q = p as SpokenQueries["spoken.progress"]["params"];
				const ending = q.state === "stopped" || q.state === "ended";
				const due =
					ending ||
					!conn.unreachable ||
					conn.now() - syncTriedAt >= SYNC_RETRY_MS;
				if (due) syncTriedAt = conn.now();
				try {
					return (
						(await conn.sessions?.progress(
							q,
							!!conn.api && !conn.down && due,
						)) ?? {}
					);
				} catch (error) {
					conn.logError("Syncing progress", error);
					return {};
				}
			},
		},
		commands: {
			[SET_FINISHED_COMMAND]: (args) => places.setFinished(args),
			[SET_POSITION_COMMAND]: (args) => places.setPosition(args),
		},
		commandDecls: [
			{
				commandId: SET_FINISHED_COMMAND,
				args: {
					type: "object",
					additionalProperties: false,
					required: ["item", "finished"],
					properties: {
						item: { type: "string", minLength: 3, maxLength: 500 },
						finished: { type: "boolean" },
					},
				},
			},
			{
				commandId: SET_POSITION_COMMAND,
				args: {
					type: "object",
					additionalProperties: false,
					required: ["item", "positionSec"],
					properties: {
						item: { type: "string", minLength: 3, maxLength: 500 },
						positionSec: { type: "number", minimum: 0, maximum: 7 * 86_400 },
					},
				},
			},
		],
		async start(context) {
			conn.ctx = context;
			try {
				conn.settings = parseSettings(context.settings);
			} catch (error) {
				context.health("down", hubReasons.settings((error as Error).message));
				return;
			}
			const settings = conn.s;
			conn.key = context.credentials.apiKey ?? "";
			if (!conn.key) {
				context.health(
					"down",
					healthReason(
						"noKey",
						"No Audiobookshelf API key is set: add this person's key on the admin remote",
					),
				);
				return;
			}
			conn.api = absApi(settings.url, conn.key, deps.fetch);
			const dataDir =
				deps.disk !== false && context.dataDir ? context.dataDir : null;
			if (dataDir)
				covers = new DiskCache(
					`${dataDir}/covers`,
					settings.coverCacheMb * 1024 * 1024,
				);
			const history = new History(dataDir, conn.now, (message) =>
				context.log("warn", message),
			);
			conn.history = history;
			conn.sessions = new Sessions({
				history,
				api: () => (conn.down ? null : conn.api),
				now: conn.now,
				deviceId: `skyhold-${context.instanceId}`,
				deviceName: settings.deviceName,
				version: VERSION,
				log: (message, data) => context.log("warn", message, data),
				reachable: (ok) => conn.setReachable(ok),
			});
			if (await updates.connect()) updates.schedule();
			else if (!conn.down) {
				updates.schedule();
				updates.scheduleRetry();
			}
		},
		async stop() {
			updates.stop();
			await conn.sessions?.closeOpen().catch(() => {});
		},
	};
}
