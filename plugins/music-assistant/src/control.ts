/**
 * Carrying out the `media.*` commands the core routes to a player (ADR-021), on the player's
 * active queue, and reading that queue (`media.queue`).
 */
import {
	PluginError,
	type MediaQueries,
	type PluginDefinition,
} from "@skyhold/sdk";
import type { Connection } from "./connection";
import { mediaItem, type MaItem, type MaPlayer, type MaQueue } from "./mapping";
import type { Players } from "./players";

export function createControl(conn: Connection, players: Players) {
	/** The queue the player plays from: a group's or a source's, else its own. */
	async function queueId(p: MaPlayer): Promise<string> {
		const active = await conn
			.cmd<MaQueue | null>("player_queues/get_active_queue", {
				player_id: p.player_id,
			})
			.catch(() => null);
		return active?.queue_id ?? p.player_id;
	}

	const queueCommand =
		(
			command: string,
			extra: (
				args: Record<string, unknown>,
			) => Record<string, unknown> = () => ({}),
		) =>
		async (args: unknown) => {
			const p = players.player(args);
			await conn.cmd(command, {
				queue_id: await queueId(p),
				...extra(args as Record<string, unknown>),
			});
		};

	const previous = queueCommand("player_queues/previous");

	const commands: PluginDefinition["commands"] = {
		"media.play": queueCommand("player_queues/play"),
		"media.pause": queueCommand("player_queues/pause"),
		"media.stop": queueCommand("player_queues/stop"),
		"media.next": queueCommand("player_queues/next"),
		"media.previous": async (args) => {
			if ((args as { before?: boolean }).before !== true) return previous(args);
			// Once an item has played for some seconds, Music Assistant's own `previous` starts it
			// again, so the one before is asked for by its place in the queue.
			const queue_id = await queueId(players.player(args));
			const at = players.queues.get(queue_id)?.current_index;
			if (!at) throw new PluginError("no-previous", "Nothing came before this");
			await conn.cmd("player_queues/play_index", { queue_id, index: at - 1 });
		},
		"media.seek": queueCommand("player_queues/seek", (a) => ({
			position: Math.round(Number(a.seconds)),
		})),
		"media.shuffle": queueCommand("player_queues/shuffle", (a) => ({
			shuffle_enabled: a.on === true,
		})),
		"media.repeat": queueCommand("player_queues/repeat", (a) => ({
			repeat_mode: a.mode,
		})),
		"media.volume": async (args) => {
			const p = players.player(args);
			const a = args as { level?: number; muted?: boolean };
			const group = p.type === "group";
			if (a.level !== undefined) {
				const cap = conn.s.maxVolume[p.player_id];
				const level = cap !== undefined ? Math.min(cap, a.level) : a.level;
				await conn.cmd(
					group ? "players/cmd/group_volume" : "players/cmd/volume_set",
					{
						player_id: p.player_id,
						volume_level: level,
					},
				);
			}
			if (a.muted !== undefined)
				await conn.cmd(
					group ? "players/cmd/group_volume_mute" : "players/cmd/volume_mute",
					{
						player_id: p.player_id,
						muted: a.muted,
					},
				);
		},
		"media.queue-play": queueCommand("player_queues/play_index", (a) => ({
			index: a.entry,
		})),
		"media.queue-remove": queueCommand("player_queues/delete_item", (a) => ({
			item_id_or_index: a.entry,
		})),
		"media.enqueue": async (args) => {
			const p = players.player(args);
			const a = args as { item: string; mode?: string; startItem?: string };
			// `play` replaces the queue: Music Assistant's own `play` inserts at the current place.
			const option =
				a.mode === "next" ? "next" : a.mode === "add" ? "add" : "replace";
			await conn.cmd("player_queues/play_media", {
				queue_id: await queueId(p),
				media: a.item,
				option,
				...(a.startItem ? { start_item: a.startItem } : {}),
			});
		},
	};

	async function queue(a: MediaQueries["media.queue"]["params"]) {
		const id = await queueId(players.player(a));
		const offset = Number(a.cursor ?? 0) || 0;
		const limit = a.limit ?? 50;
		const rows = await conn.cmd<
			Array<{
				queue_item_id: string;
				media_item?: MaItem | null;
				name: string;
			}>
		>("player_queues/items", { queue_id: id, limit, offset });
		const entries = (rows ?? []).flatMap((r, i) => {
			const it = r.media_item ? mediaItem(r.media_item) : null;
			return it ? [{ id: r.queue_item_id, item: it, index: offset + i }] : [];
		});
		const q = players.queues.get(id);
		return {
			entries,
			...(typeof q?.current_index === "number"
				? { currentIndex: q.current_index }
				: {}),
			...((rows ?? []).length === limit
				? { next: String(offset + limit) }
				: {}),
		};
	}

	return { commands, queue };
}
