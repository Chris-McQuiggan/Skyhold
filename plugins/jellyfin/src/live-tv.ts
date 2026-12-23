/**
 * Live TV (`tv.live`, D7): the channels this instance shows, and the guide, cached on disk so it
 * shows while Jellyfin is away. The guide is fetched in the background, never inside a query.
 */
import { readFile, writeFile } from "node:fs/promises";
import {
	PluginError,
	RestError,
	type Programme,
	type TvLiveState,
	type VideoQueries,
	hubReasons,
} from "@skyhold/sdk";
import type { Connection } from "./connection";
import {
	channel,
	normaliseId,
	programme,
	type JItem,
	type JQueryResult,
} from "./mapping";

const GUIDE_HOURS = 24;
/** How often the guide is fetched again. */
export const GUIDE_REFRESH_MS = 30 * 60_000;
const GUIDE_PAGE = 2000;

interface GuideCache {
	fetchedAt: string;
	from: string;
	to: string;
	/** Programmes by channel id, in start order. */
	channels: Record<string, Programme[]>;
	/** The channels shown, so the guide survives a start without Jellyfin. */
	channelList?: JItem[];
}

export class LiveTv {
	/** Whether the user has Live TV with any channel this instance shows. */
	available = false;
	channels: JItem[] = [];
	private guide: GuideCache | null = null;
	private guideFailedAt: number | null = null;
	/** The guide refresh under way, so a second caller waits for it instead of starting another. */
	private guideRefresh: Promise<void> | null = null;
	/** Live TV loading in the background after connecting. */
	private loading: Promise<void> | null = null;

	/** `loaded` runs once Live TV has loaded: Recordings is a library while it is there. */
	constructor(
		private readonly conn: Connection,
		private readonly loaded: () => void,
	) {}

	/** Whether this instance shows the channel (its `channels` setting). */
	visible(id: string): boolean {
		const chosen = this.conn.s.channels;
		return chosen === null || chosen.includes(normaliseId(id));
	}

	/** Whether the user may schedule recordings here (D8). */
	canRecord(): boolean {
		return (
			!this.conn.kids() &&
			this.available &&
			this.conn.user?.Policy?.EnableLiveTvManagement === true
		);
	}

	/**
	 * Live TV loads in the background, so a slow channel list never holds up the libraries or
	 * fails the connection. Until it has loaded, the cached channel list and guide show.
	 */
	load(): Promise<void> {
		if (!this.loading) {
			if (!this.channels.length && this.guide?.channelList?.length) {
				this.channels = this.guide.channelList.filter((c) =>
					this.visible(c.Id),
				);
				this.available = this.channels.length > 0;
				this.publish();
			}
			this.loading = this.refresh()
				.then(this.loaded)
				.catch((e) => this.conn.logError("Loading Live TV", e))
				.finally(() => (this.loading = null));
		}
		return this.loading;
	}

	/** The cached guide's channels while Jellyfin cannot be reached: it shows, with its age. */
	showCached(): void {
		if (!this.guide?.channelList?.length) return;
		if (!this.channels.length)
			this.channels = this.guide.channelList.filter((c) => this.visible(c.Id));
		this.available = this.channels.length > 0;
		this.publish();
	}

	/** Refresh the guide, or wait for the refresh already under way. */
	refreshGuide(): Promise<void> {
		this.guideRefresh ??= this.fetchGuide().finally(
			() => (this.guideRefresh = null),
		);
		return this.guideRefresh;
	}

	/** The scheduled guide refresh: health follows whether it worked. */
	scheduledRefresh(): void {
		if (!this.available || this.conn.down || this.conn.notAllowed) return;
		void this.refreshGuide()
			.then(() => {
				this.publish();
				this.conn.ctx?.health("ok");
			})
			.catch((e) => {
				this.guideFailedAt = this.conn.now();
				this.conn.logError("Refreshing the guide", e);
				this.conn.ctx?.health("degraded", hubReasons.unavailable("Jellyfin"));
			});
	}

	/** The guide saved by an earlier run, until a fresh one arrives. */
	async loadCachedGuide(): Promise<void> {
		const { ctx, deps } = this.conn;
		if (deps.disk === false || !ctx?.dataDir || this.guide) return;
		try {
			this.guide = JSON.parse(
				await readFile(`${ctx.dataDir}/guide.json`, "utf8"),
			) as GuideCache;
		} catch {
			this.guide = null;
		}
	}

	publish(): void {
		const ctx = this.conn.ctx;
		if (!ctx) return;
		const state: TvLiveState = {
			version: 1,
			available: this.available,
			channels: this.available
				? this.channels.map((c) => ({
						...channel(c),
						...this.nowNext(normaliseId(c.Id)),
					}))
				: [],
			features: { record: this.canRecord() },
			updatedAt: new Date(this.conn.now()).toISOString(),
		};
		ctx.publish("tv.live", state);
	}

	async guideQuery(
		p: VideoQueries["tv.guide"]["params"],
	): Promise<VideoQueries["tv.guide"]["result"]> {
		if (!this.available) return { rows: [] };
		const guide = this.guide;
		if (!guide) {
			// Never inside a query: the guide can take longer than the core waits. Start it, and
			// say so; the widget asks again.
			if (!this.conn.down)
				void this.refreshGuide().catch((e) =>
					this.conn.logError("Refreshing the guide", e),
				);
			throw new PluginError("unavailable", "The TV guide is still loading");
		}
		const from = Date.parse(p.from);
		const to = Date.parse(p.to);
		const ordered = this.channels.map((c) => normaliseId(c.Id));
		const offset = p.cursor ? Number(p.cursor) || 0 : 0;
		const limit = p.limit ?? 50;
		const page = ordered.slice(offset, offset + limit);
		const rows = page.map((channelId) => ({
			channelId,
			programmes: (guide.channels[channelId] ?? []).filter(
				(x) => Date.parse(x.end) > from && Date.parse(x.start) < to,
			),
		}));
		return {
			rows,
			...(offset + limit < ordered.length
				? { next: String(offset + limit) }
				: {}),
			...(this.guideStale() ? { cachedAt: guide.fetchedAt } : {}),
		};
	}

	/** Refresh one programme in the cache after a recording change. */
	async refreshProgramme(id: string): Promise<Programme | null> {
		const raw = await this.conn.api!.get<JItem>(`/LiveTv/Programs/${id}`, {
			userId: this.conn.userId(),
		});
		const p = programme(raw);
		if (p && this.guide) {
			const programmes = this.guide.channels[p.channelId];
			const i = programmes?.findIndex((x) => x.id === p.id) ?? -1;
			if (programmes && i >= 0) programmes[i] = p;
		}
		this.publish();
		return p;
	}

	private async refresh(): Promise<void> {
		const { api, user } = this.conn;
		const a = api!;
		const allowed = user?.Policy?.EnableLiveTvAccess !== false;
		if (!allowed || this.conn.s.channels?.length === 0) {
			this.available = false;
			this.channels = [];
			this.publish();
			return;
		}
		try {
			const info = await a.get<{ IsEnabled?: boolean }>("/LiveTv/Info");
			if (info.IsEnabled === false) throw new RestError("not-found", "off");
			const r = await a.get<JQueryResult>("/LiveTv/Channels", {
				userId: this.conn.userId(),
				// What is on now comes from the guide; asking Jellyfin for it here is slow.
				addCurrentProgram: false,
				enableTotalRecordCount: false,
				enableFavoriteSorting: true,
				enableUserData: true,
				imageTypeLimit: 1,
				enableImageTypes: "Primary",
				sortBy: "SortName",
			});
			this.channels = (r.Items ?? [])
				.filter((c) => this.visible(c.Id))
				.slice(0, 1000);
			this.available = this.channels.length > 0;
		} catch (error) {
			if (
				error instanceof RestError &&
				(error.kind === "not-found" || error.kind === "forbidden")
			) {
				this.available = false;
				this.channels = [];
			} else throw error;
		}
		if (this.available)
			await this.refreshGuide().catch((e) =>
				this.conn.logError("Refreshing the guide", e),
			);
		this.publish();
	}

	private async fetchGuide(): Promise<void> {
		const { api, ctx, deps } = this.conn;
		if (!this.available || !api) return;
		const now = this.conn.now();
		const from = new Date(now - 2 * 3_600_000).toISOString();
		const to = new Date(now + GUIDE_HOURS * 3_600_000).toISOString();
		const byChannel: Record<string, Programme[]> = {};
		const ids = this.channels.map((c) => normaliseId(c.Id));
		for (let chunk = 0; chunk < ids.length; chunk += 100) {
			let start = 0;
			for (;;) {
				const r = await api.get<JQueryResult>("/LiveTv/Programs", {
					userId: this.conn.userId(),
					enableTotalRecordCount: false,
					channelIds: ids.slice(chunk, chunk + 100).join(","),
					minEndDate: from,
					maxStartDate: to,
					sortBy: "StartDate",
					sortOrder: "Ascending",
					enableImages: true,
					imageTypeLimit: 1,
					enableImageTypes: "Primary,Thumb",
					enableUserData: false,
					fields: "Overview",
					startIndex: start,
					limit: GUIDE_PAGE,
				});
				for (const raw of r.Items ?? []) {
					const p = programme(raw);
					if (p) (byChannel[p.channelId] ??= []).push(p);
				}
				start += GUIDE_PAGE;
				if ((r.Items ?? []).length < GUIDE_PAGE) break;
				if (start > 50_000) break;
			}
		}
		this.guide = {
			fetchedAt: new Date(this.conn.now()).toISOString(),
			from,
			to,
			channels: byChannel,
			channelList: this.channels.map((c) => ({
				Id: c.Id,
				Name: c.Name,
				ChannelNumber: c.ChannelNumber,
				ImageTags: c.ImageTags,
				UserData: c.UserData?.IsFavorite ? { IsFavorite: true } : undefined,
			})),
		};
		this.guideFailedAt = null;
		if (deps.disk !== false && ctx?.dataDir)
			await writeFile(
				`${ctx.dataDir}/guide.json`,
				JSON.stringify(this.guide),
			).catch(() => {});
	}

	private nowNext(channelId: string): { now?: Programme; next?: Programme } {
		const programmes = this.guide?.channels[channelId] ?? [];
		const t = this.conn.now();
		const at = programmes.findIndex((p) => Date.parse(p.end) > t);
		if (at < 0) return {};
		const first = programmes[at]!;
		const current = Date.parse(first.start) <= t ? first : undefined;
		const next = current ? programmes[at + 1] : first;
		return { ...(current ? { now: current } : {}), ...(next ? { next } : {}) };
	}

	private guideStale(): boolean {
		return (
			!this.guide ||
			this.guideFailedAt !== null ||
			this.conn.now() - Date.parse(this.guide.fetchedAt) > 2 * GUIDE_REFRESH_MS
		);
	}
}
