/**
 * Where the person is in a book or episode: the history of their sessions (D10), from this hub
 * and from Audiobookshelf, and the plugin's own commands to put a place back and to mark an item
 * finished or not (D9).
 */
import type { SpokenHistoryEntry, SpokenQueries } from "@skyhold/sdk";
import type { Connection } from "./connection";
import { sessionEntry, type AListening } from "./mapping";
import { splitKey } from "./sessions";

/** Audiobookshelf's own sessions shown in an item's history. */
const SESSIONS = 30;

export function createPlaces(conn: Connection) {
	async function history(
		q: SpokenQueries["spoken.history"]["params"],
	): Promise<SpokenQueries["spoken.history"]["result"]> {
		const { itemId, episodeId } = splitKey(q.id);
		const entries: SpokenHistoryEntry[] = (
			conn.user ? (conn.history?.of(q.id) ?? []) : []
		).map((c) => ({
			at: new Date(c.at).toISOString(),
			fromSec: c.fromSec,
			toSec: c.toSec,
			here: true,
			reason: c.reason,
		}));
		let partial = false;
		try {
			const r = await conn.call("Reading the history", (a) =>
				a.get<{ sessions?: AListening[] }>(
					`/api/me/item/listening-sessions/${encodeURIComponent(itemId)}${
						episodeId ? `/${encodeURIComponent(episodeId)}` : ""
					}`,
					{ itemsPerPage: SESSIONS, page: 0 },
				),
			);
			for (const s of (Array.isArray(r.sessions) ? r.sessions : []).slice(
				0,
				SESSIONS,
			)) {
				const entry = s && sessionEntry(s, `skyhold-${conn.ctx!.instanceId}`);
				if (entry) entries.push(entry);
			}
		} catch {
			// What moved here is still worth showing.
			partial = true;
		}
		entries.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
		return { entries, ...(partial ? { partial } : {}) };
	}

	async function setPosition(args: unknown): Promise<void> {
		const a = args as { item: string; positionSec: number };
		const item = conn.own(a.item);
		await conn.call("Putting a place back", () =>
			conn.sessions!.setPosition(item, a.positionSec),
		);
		await conn.refreshMe().catch(() => {});
	}

	async function setFinished(args: unknown): Promise<void> {
		const a = args as { item: string; finished: boolean };
		const item = conn.own(a.item);
		await conn.call("Marking an item", () =>
			conn.sessions!.setFinished(item, a.finished === true),
		);
		await conn.refreshMe().catch(() => {});
	}

	return { history, setPosition, setFinished };
}
