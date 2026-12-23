/**
 * Jellyfin datasource plugin (docs/plugins/jellyfin.md). Provides `video.library` and `tv.live`
 * for the Watch widget, and `media.library` (music and audiobooks) for the hub player, signed in
 * as one Jellyfin user with that user's access token (D9). Writes back only playback progress and
 * watched state (D10), and recordings through its own commands (D8). The definition is built by a
 * factory so tests can run it in-process against a fake Jellyfin server; its parts share one
 * `Connection`.
 */
import { readFile, writeFile } from "node:fs/promises";
import {
	PluginError,
	RestError,
	invalidSettings,
	probeHttp,
	type PluginDefinition,
	type ProbeParams,
	type ProbeResult,
	type VideoQueries,
	type WidgetTemplate,
	hubReasons,
} from "@skyhold/sdk";
import { DiskCache } from "@skyhold/sdk/disk-cache";
import { authorization, jellyfinApi, supported } from "./api";
import { Connection, type JellyfinDeps } from "./connection";
import { LiveTv } from "./live-tv";
import {
	normaliseId,
	programme,
	type JAccessSchedule,
	type JItem,
	type JQueryResult,
	type JUser,
} from "./mapping";
import { createMediaHandler } from "./media-path";
import { createMusic } from "./music";
import { Playback } from "./playback";
import { createRecordings } from "./recordings";
import { parseSettings, type Settings } from "./settings";
import { deviceIdFor, signIn } from "./sign-in";
import { Updates } from "./updates";
import { createVideoLibrary } from "./video-library";
import packageJson from "../package.json";

export type { JellyfinDeps } from "./connection";

export const PLUGIN_ID = "jellyfin";
export const VERSION = packageJson.version;
export const RECORD_COMMAND = "plugin.jellyfin.record";
export const CANCEL_RECORDING_COMMAND = "plugin.jellyfin.cancel-recording";

const WIDGETS: WidgetTemplate[] = [
	{
		key: "watch",
		type: "watch",
		name: "Watch",
		icon: "tv",
		capabilities: ["video.library", "tv.live"],
		restricted: false,
	},
	{
		key: "kids",
		type: "watch",
		name: "Kids films",
		icon: "star",
		capabilities: ["video.library", "tv.live"],
		restricted: true,
	},
];

/** Audio and subtitle languages: the instance's settings, else the Jellyfin user's own. */
function languages(conn: Connection): {
	audioLanguage?: string;
	subtitleLanguage?: string;
} {
	const own = conn.user?.Configuration;
	const audio = conn.settings?.audioLanguage || own?.AudioLanguagePreference;
	const subtitle =
		conn.settings?.subtitleLanguage || own?.SubtitleLanguagePreference;
	return {
		...(audio ? { audioLanguage: audio } : {}),
		...(subtitle ? { subtitleLanguage: subtitle } : {}),
	};
}

export function createJellyfinPlugin(
	deps: JellyfinDeps = {},
): PluginDefinition {
	const conn = new Connection(deps);
	// Once Live TV has loaded, Recordings is a library.
	const tv = new LiveTv(conn, () => library.publish());
	const library = createVideoLibrary(conn, tv);
	const recordings = createRecordings(conn, tv);
	let images: DiskCache | null = null;
	let playback: Playback | null = null;
	let publishSoon: ReturnType<typeof setTimeout> | null = null;
	const music = createMusic(conn, () => playback!);
	const media = createMediaHandler(conn, () => ({ images, playback }));
	const updates = new Updates(conn, tv, {
		changed: changedSoon,
		refreshUser,
		connect,
	});
	conn.onNotAllowed = () => library.publish();
	conn.onTokenRefused = () => updates.stop();

	/** Republish shortly: library or user data changed elsewhere (widgets refetch). */
	function changedSoon(): void {
		if (publishSoon) return;
		publishSoon = setTimeout(() => {
			publishSoon = null;
			library.publish();
		}, 2000);
		(publishSoon as { unref?: () => void }).unref?.();
	}

	async function refreshUser(): Promise<void> {
		const a = conn.api!;
		const user = await a.get<JUser>("/Users/Me");
		conn.user = user;
		if (user.Policy?.IsDisabled)
			throw new RestError("auth", "The Jellyfin user is disabled", 401);
		conn.views =
			(await a.get<JQueryResult>("/UserViews", { userId: user.Id })).Items ??
			[];
		const dataDir = conn.ctx?.dataDir;
		if (deps.disk !== false && dataDir)
			await writeFile(
				`${dataDir}/user.json`,
				// Only the access schedule: so a refused request outside it is recognised later.
				JSON.stringify({ AccessSchedules: user.Policy?.AccessSchedules ?? [] }),
			).catch(() => {});
		void tv.load();
		library.publish();
	}

	/** The access schedule saved by an earlier run, for a refusal before connecting. */
	async function loadSchedule(): Promise<void> {
		const dataDir = conn.ctx?.dataDir;
		if (deps.disk === false || !dataDir || conn.user) return;
		try {
			const saved = JSON.parse(
				await readFile(`${dataDir}/user.json`, "utf8"),
			) as { AccessSchedules?: JAccessSchedule[] };
			conn.user = {
				Id: "",
				Policy: { AccessSchedules: saved.AccessSchedules ?? [] },
			};
		} catch {
			// none saved
		}
	}

	async function connect(): Promise<boolean> {
		const a = conn.api!;
		const ctx = conn.ctx!;
		try {
			const info = await a.get<{ Version?: string }>("/System/Info/Public");
			if (!supported(info.Version)) {
				conn.down = true;
				ctx.health(
					"down",
					hubReasons.unsupportedVersion(
						"Jellyfin",
						info.Version ?? "(unknown version)",
						"12.4",
					),
				);
				return false;
			}
			await refreshUser();
			conn.notAllowed = false;
			ctx.health("ok");
			library.publish();
			updates.openSocket();
			ctx.log("info", "Connected to Jellyfin", { version: info.Version });
			return true;
		} catch (error) {
			if (error instanceof RestError && error.kind === "auth")
				conn.authFailed();
			else ctx.health("degraded", hubReasons.unavailable("Jellyfin"));
			conn.logError("Connecting to Jellyfin", error);
			// The cached guide still shows, with its age.
			if (!conn.down && !conn.notAllowed) tv.showCached();
			return false;
		}
	}

	/** Test connection (ADR-031): GET /Users/Me with the token. */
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
		const token = credentials.accessToken;
		if (!token) return invalidSettings("Not signed in: no access token is set");
		return probeHttp(
			`${s.url}/Users/Me`,
			{
				Authorization: authorization(
					{
						client: "Skyhold",
						device: s.deviceName,
						deviceId: s.deviceId ?? "skyhold-probe",
						version: VERSION,
					},
					token,
				),
				Accept: "application/json",
			},
			deps.fetch ? { fetch: deps.fetch } : {},
		);
	};

	return {
		pluginId: PLUGIN_ID,
		version: VERSION,
		provides: ["video.library", "tv.live", "media.library"],
		widgets: WIDGETS,
		// The `jellyfin` web widget (D1, D7): Jellyfin's own web client, for books and the rest.
		// Not for a kids instance: its web UI lets a child sign out and pick another user (D4).
		webWidgets: (raw) => {
			const s = parseSettings(raw);
			if (s.presentation === "kids") return [];
			return [
				{
					key: "jellyfin",
					name: "Jellyfin",
					icon: "tv",
					startUrl: `${s.url}/web/`,
					scope: { kind: "domain", host: new URL(s.url).hostname },
					media: true,
					holdWhileOpen: true,
					resumeWindowMs: 24 * 3_600_000,
				},
			];
		},
		signIn: (params) =>
			signIn(params, { client: "Skyhold", version: VERSION }, deps.fetch),
		probe,
		media,
		queries: {
			"video.home": (p) =>
				library.home(p as VideoQueries["video.home"]["params"]),
			"video.list": (p) =>
				library.list(p as VideoQueries["video.list"]["params"]),
			"video.item": (p) =>
				library.item(p as VideoQueries["video.item"]["params"]),
			"video.search": (p) =>
				library.search(p as VideoQueries["video.search"]["params"]),
			"video.playback": (p) => {
				const q = p as VideoQueries["video.playback"]["params"];
				return conn.call("Starting video", () =>
					playback!.video(normaliseId(q.id), {
						...(q.startSec !== undefined ? { startSec: q.startSec } : {}),
						...(q.audioTrack !== undefined ? { audioTrack: q.audioTrack } : {}),
						...(q.subtitle !== undefined ? { subtitle: q.subtitle } : {}),
					}),
				);
			},
			"tv.guide": (p) => tv.guideQuery(p as VideoQueries["tv.guide"]["params"]),
			"tv.programme": async (p) => {
				const q = p as VideoQueries["tv.programme"]["params"];
				const id = normaliseId(q.id);
				const found = await conn.call("Reading a programme", (a) =>
					a.get<JItem>(`/LiveTv/Programs/${id}`, { userId: conn.userId() }),
				);
				const m = programme(found);
				if (!m || !tv.visible(m.channelId))
					throw new PluginError("not-found", "No such programme");
				return { programme: m };
			},
			"tv.recordings": () => recordings.recordings(),
			"tv.playback": (p) => {
				const q = p as VideoQueries["tv.playback"]["params"];
				const id = normaliseId(q.channel);
				if (!tv.available || !tv.visible(id))
					throw new PluginError("not-found", "No such channel");
				return conn.call("Starting live TV", () =>
					playback!.video(id, {
						live: true,
						...(q.audioTrack !== undefined ? { audioTrack: q.audioTrack } : {}),
					}),
				);
			},
			...music,
		},
		commands: {
			[RECORD_COMMAND]: (args) => recordings.record(args),
			[CANCEL_RECORDING_COMMAND]: (args) => recordings.cancelRecording(args),
		},
		commandDecls: [
			{
				commandId: RECORD_COMMAND,
				args: {
					type: "object",
					additionalProperties: false,
					required: ["programme"],
					properties: {
						programme: { type: "string", minLength: 3, maxLength: 500 },
						series: { type: "boolean" },
					},
				},
			},
			{
				commandId: CANCEL_RECORDING_COMMAND,
				args: {
					type: "object",
					additionalProperties: false,
					required: ["recording"],
					properties: {
						recording: { type: "string", minLength: 3, maxLength: 500 },
						series: { type: "boolean" },
					},
				},
			},
		],
		onProgress(p) {
			void playback?.progress(p.id, p.state, p.positionSec);
			// Watched state changed here: home lists refetch.
			if (p.state === "stopped" || p.state === "ended") changedSoon();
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
			const token = context.credentials.accessToken;
			if (!token) {
				context.health("down", hubReasons.missing("accessToken"));
				return;
			}
			const disk = deps.disk !== false && !!context.dataDir;
			const deviceId = disk
				? await deviceIdFor(settings, context.dataDir)
				: (settings.deviceId ?? `skyhold-${context.instanceId}`);
			conn.api = jellyfinApi(
				settings.url,
				{
					client: "Skyhold",
					device: settings.deviceName,
					deviceId,
					version: VERSION,
				},
				token,
				deps.fetch,
				// Connecting, Live TV and the guide; queries use queryTimeoutSec (Connection.call).
				settings.backgroundTimeoutSec * 1000,
			);
			if (disk)
				images = new DiskCache(
					`${context.dataDir}/images`,
					settings.imageCacheMb * 1024 * 1024,
				);
			playback = new Playback(
				() => (conn.down ? null : conn.api),
				() => conn.s,
				() => conn.userId(),
				deviceId,
				() => languages(conn),
				(message, data) => context.log("warn", message, data),
			);
			await tv.loadCachedGuide();
			await loadSchedule();
			if (await connect()) updates.schedule();
			else if (!conn.down) {
				updates.schedule();
				updates.retry();
			}
		},
		async stop() {
			updates.stop();
			if (publishSoon) clearTimeout(publishSoon);
			await playback?.stopAll();
		},
	};
}
