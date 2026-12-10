/**
 * `media.players` (docs/plugins/music-assistant.md): the speakers this instance shows, with their
 * queues, kept current from the server's events and published when they change.
 */
import { PluginError } from "@skyhold/sdk";
import type { MaClient, MaEvent } from "./client";
import type { Connection } from "./connection";
import {
	mediaPlayer,
	sourceQueueId,
	type MaPlayer,
	type MaQueue,
} from "./mapping";

/** Unchanged players are sent again after this long, so their age stays true. */
export const PLAYERS_REPEAT_MS = 60_000;

export class Players {
	readonly queues = new Map<string, MaQueue>();
	/** The hub's own cast targets (UDNs), as the core knows them. */
	hubDevices: string[] = [];
	private readonly players = new Map<string, MaPlayer>();
	private publishScheduled = false;
	// Every player and queue event republishes, including events for players not shown: send only
	// what changed, or again once a minute so its age stays true.
	private lastPlayers = "";
	private lastPlayersAt = 0;

	/** `libraryChanged` runs when the server says its library changed. */
	constructor(
		private readonly conn: Connection,
		private readonly libraryChanged: () => void,
	) {}

	/** Every player and queue the server has now, sent whether it changed or not. */
	async load(c: MaClient): Promise<void> {
		const [allPlayers, allQueues] = await Promise.all([
			c.command<MaPlayer[]>("players/all"),
			c.command<MaQueue[]>("player_queues/all"),
		]);
		this.players.clear();
		this.queues.clear();
		for (const p of allPlayers ?? []) this.players.set(p.player_id, p);
		for (const q of allQueues ?? []) this.queues.set(q.queue_id, q);
		this.lastPlayers = "";
		this.publish();
	}

	/** The player a command or query names: one this instance shows. */
	player(args: unknown): MaPlayer {
		const id = (args as { player: string }).player;
		const p = this.players.get(id);
		if (!p || !this.shown().some((s) => s.player_id === id))
			throw new PluginError("unknown-player", "No such player");
		return p;
	}

	onEvent(e: MaEvent): void {
		const { players, queues } = this;
		switch (e.event) {
			case "player_added":
			case "player_updated": {
				const p = e.data as MaPlayer | undefined;
				if (p?.player_id) players.set(p.player_id, p);
				break;
			}
			case "player_removed":
				if (e.object_id) players.delete(e.object_id);
				break;
			case "queue_added":
			case "queue_updated": {
				const q = e.data as MaQueue | undefined;
				if (q?.queue_id) queues.set(q.queue_id, q);
				break;
			}
			case "queue_time_updated": {
				const q = e.object_id ? queues.get(e.object_id) : undefined;
				if (q && typeof e.data === "number")
					queues.set(q.queue_id, {
						...q,
						elapsed_time: e.data,
						elapsed_time_last_updated: this.conn.now() / 1000,
					});
				break;
			}
			case "providers_updated":
			case "media_item_added":
			case "media_item_deleted":
				this.libraryChanged();
				return;
			default:
				return;
		}
		this.publish();
	}

	/** Publish `media.players` once the current task's changes are in. */
	publish(): void {
		if (this.publishScheduled) return;
		this.publishScheduled = true;
		queueMicrotask(() => {
			this.publishScheduled = false;
			const { ctx, settings } = this.conn;
			if (!ctx || !settings) return;
			const hub = this.hubPlayerId();
			const mediaPlayers = this.shown().map((p) =>
				mediaPlayer(p, this.queueOf(p), {
					...(hub ? { hubPlayer: hub } : {}),
					...(settings.roomPlayer ? { roomPlayer: settings.roomPlayer } : {}),
					maxVolume: settings.maxVolume,
				}),
			);
			const json = JSON.stringify(mediaPlayers);
			const at = this.conn.now();
			if (
				json === this.lastPlayers &&
				at - this.lastPlayersAt < PLAYERS_REPEAT_MS
			)
				return;
			this.lastPlayers = json;
			this.lastPlayersAt = at;
			ctx.publish("media.players", {
				version: 1,
				players: mediaPlayers,
				updatedAt: new Date(at).toISOString(),
			});
		});
	}

	/**
	 * The player that is this hub: the one chosen in the settings, else the one that plays through
	 * the hub's DLNA renderer. Music Assistant gives its universal player a random id, and lists
	 * the renderer's UDN among its output protocols (checked against the 2.10.13 source).
	 */
	private hubPlayerId(): string | undefined {
		const { hubDevices } = this;
		if (this.conn.settings?.hubPlayer) return this.conn.settings.hubPlayer;
		const matches = [...this.players.values()].filter(
			(p) =>
				p.enabled !== false &&
				!p.hide_in_ui &&
				(hubDevices.includes(p.player_id) ||
					(p.output_protocols ?? []).some((o) =>
						hubDevices.includes(o.output_protocol_id ?? ""),
					)),
		);
		// More than one is not known to be any of them.
		return matches.length === 1 ? matches[0]!.player_id : undefined;
	}

	private allowed(id: string): boolean {
		const chosen = this.conn.s.allowedPlayers;
		return !chosen || chosen.includes(id);
	}

	/** Allowed players, and groups an allowed player plays in (for Now playing). */
	private shown(): MaPlayer[] {
		const visible = [...this.players.values()].filter(
			(p) => p.enabled !== false && !p.hide_in_ui,
		);
		const base = visible.filter((p) => this.allowed(p.player_id));
		const groups = new Set(
			base
				.map((p) => p.active_group ?? p.synced_to)
				.filter((g): g is string => !!g),
		);
		return visible
			.filter((p) => this.allowed(p.player_id) || groups.has(p.player_id))
			.slice(0, 100);
	}

	private queueOf(p: MaPlayer): MaQueue | undefined {
		return (
			this.queues.get(sourceQueueId(p) ?? "") ?? this.queues.get(p.player_id)
		);
	}
}
