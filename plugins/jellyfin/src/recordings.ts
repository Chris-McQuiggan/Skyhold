/**
 * Recordings (D8): what is scheduled, and the plugin's own commands to record a programme or a
 * series and to cancel one, for a user Jellyfin lets manage Live TV.
 */
import { PluginError, type VideoQueries } from "@skyhold/sdk";
import type { Connection } from "./connection";
import type { LiveTv } from "./live-tv";
import {
	normaliseId,
	seriesTimer,
	timer,
	type JItem,
	type JSeriesTimer,
	type JTimer,
} from "./mapping";

export function createRecordings(conn: Connection, tv: LiveTv) {
	async function recordings(): Promise<
		VideoQueries["tv.recordings"]["result"]
	> {
		if (!tv.available || conn.kids()) return { timers: [], series: [] };
		return conn.call("Reading recordings", async (a) => {
			const [t, s] = await Promise.all([
				a.get<{ Items?: JTimer[] }>("/LiveTv/Timers", {}),
				a.get<{ Items?: JSeriesTimer[] }>("/LiveTv/SeriesTimers", {}),
			]);
			return {
				timers: (t.Items ?? []).flatMap((x) => {
					const m = timer(x);
					return m && tv.visible(m.channelId) ? [m] : [];
				}),
				series: (s.Items ?? []).map(seriesTimer),
			};
		});
	}

	/** An id from a command: it must carry this instance's prefix (ADR-020). */
	function own(id: unknown): string {
		const raw = String(id ?? "");
		const at = raw.indexOf("/");
		if (at <= 0 || raw.slice(0, at) !== conn.ctx?.instanceId)
			throw new PluginError(
				"mixed-providers",
				"That id is not from this instance",
			);
		return raw.slice(at + 1);
	}

	function recordAllowed(): void {
		if (!tv.canRecord())
			throw new PluginError(
				"not-allowed",
				"This Jellyfin user may not manage recordings",
			);
	}

	async function record(args: unknown): Promise<void> {
		const a = args as { programme: string; series?: boolean };
		recordAllowed();
		const id = normaliseId(own(a.programme));
		await conn.call("Scheduling a recording", async (j) => {
			const raw = await j.get<JItem>(`/LiveTv/Programs/${id}`, {
				userId: conn.userId(),
			});
			if (raw.ChannelId && !tv.visible(raw.ChannelId))
				throw new PluginError("not-found", "No such programme");
			if (a.series && !raw.IsSeries)
				throw new PluginError(
					"not-series",
					"That programme is not part of a series",
				);
			// The server's defaults for this programme (new episodes, any time, the same channel).
			const defaults = await j.get<Record<string, unknown>>(
				"/LiveTv/Timers/Defaults",
				{
					programId: id,
				},
			);
			if (a.series) await j.send("/LiveTv/SeriesTimers", defaults);
			else await j.send("/LiveTv/Timers", { ...defaults, ProgramId: id });
		});
		await tv
			.refreshProgramme(id)
			.catch((e) => conn.logError("Refreshing a programme", e));
	}

	async function cancelRecording(args: unknown): Promise<void> {
		const a = args as { recording: string; series?: boolean };
		recordAllowed();
		const id = own(a.recording);
		if (!/^[A-Za-z0-9-]{1,100}$/.test(id))
			throw new PluginError("not-found", "No such recording");
		await conn.call("Cancelling a recording", (j) =>
			j.del(a.series ? `/LiveTv/SeriesTimers/${id}` : `/LiveTv/Timers/${id}`),
		);
		// The guide's marks change: refetch it.
		await tv
			.refreshGuide()
			.catch((e) => conn.logError("Refreshing the guide", e));
		tv.publish();
	}

	return { recordings, record, cancelRecording };
}
