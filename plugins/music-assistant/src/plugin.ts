/**
 * Music Assistant datasource plugin (docs/plugins/music-assistant.md). Provides `media.library`
 * (categories, browsing, search, artwork) and `media.players` (speakers and their state), and
 * carries out the `media.*` commands the core routes to a player (ADR-021). Built by a factory
 * so tests can run it against a fake server; its parts share one `Connection`.
 */
import {
	invalidSettings,
	type MediaQueries,
	type PluginDefinition,
	type ProbeParams,
	type ProbeResult,
	hubReasons,
} from "@skyhold/sdk";
import { DiskCache } from "@skyhold/sdk/disk-cache";
import { MaClient, MaError } from "./client";
import { Connection, wsUrl, type MaDeps } from "./connection";
import { createControl } from "./control";
import { createLibrary } from "./library";
import { createMediaHandler } from "./media-path";
import { Players } from "./players";
import { parseSettings } from "./settings";
import packageJson from "../package.json";

export type { MaDeps } from "./connection";

export const PLUGIN_ID = "music-assistant";
export const VERSION = packageJson.version;

export function createMusicAssistantPlugin(
	deps: MaDeps = {},
): PluginDefinition {
	const conn = new Connection(deps);
	const library = createLibrary(conn);
	const players = new Players(conn, () => void library.publish());
	const control = createControl(conn, players);
	let art: DiskCache | null = null;
	const media = createMediaHandler(conn, () => art);
	conn.onEvent = (e) => players.onEvent(e);
	conn.onOpen = async (c) => {
		await players.load(c);
		await library.publish();
	};

	/**
	 * Test connection (ADR-031): connect to the WebSocket API, check the schema version and
	 * authenticate with the token, then close.
	 */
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
		if (!credentials.token) return invalidSettings("No access token is set");
		const probeClient = new MaClient(
			wsUrl(url),
			credentials.token,
			deps.socket,
		);
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([
				probeClient.connect(),
				new Promise((_, reject) => {
					timer = setTimeout(
						() => reject(new MaError("timeout", "timeout")),
						10_000,
					);
				}),
			]);
			return { ok: true };
		} catch (error) {
			const e = error as MaError;
			if (e.kind === "auth")
				return {
					ok: false,
					code: "auth",
					message: "Music Assistant rejected the access token",
				};
			if (e.kind === "schema")
				return { ok: false, code: "invalid", message: e.message };
			if (e.kind === "timeout")
				return {
					ok: false,
					code: "timeout",
					message: "Music Assistant did not answer in time",
				};
			return {
				ok: false,
				code: "unreachable",
				message: "Music Assistant could not be reached",
			};
		} finally {
			clearTimeout(timer);
			probeClient.close();
		}
	};

	return {
		pluginId: PLUGIN_ID,
		probe,
		version: VERSION,
		provides: ["media.library", "media.players"],
		media,
		commands: control.commands,
		queries: {
			"media.list": (p) =>
				library.list(p as MediaQueries["media.list"]["params"]),
			"media.item": (p) =>
				library.item((p as MediaQueries["media.item"]["params"]).id),
			"media.search": (p) =>
				library.search(p as MediaQueries["media.search"]["params"]),
			"media.recent": (p) =>
				library.recent(p as MediaQueries["media.recent"]["params"]),
			"media.queue": (p) =>
				control.queue(p as MediaQueries["media.queue"]["params"]),
		},
		onHubDevices: (ids) => {
			players.hubDevices = ids;
			players.publish();
		},
		async start(context) {
			conn.ctx = context;
			try {
				conn.settings = parseSettings(context.settings);
			} catch (error) {
				context.health("down", hubReasons.settings((error as Error).message));
				return;
			}
			conn.token = context.credentials.token ?? "";
			if (!conn.token) {
				context.health("down", hubReasons.missing("accessToken"));
				return;
			}
			if (deps.cache !== false && context.dataDir)
				art = new DiskCache(
					`${context.dataDir}/artwork`,
					conn.settings.artCacheMb * 1024 * 1024,
				);
			await conn.connect();
		},
		stop() {
			conn.stop();
		},
	};
}
