/**
 * Listening sessions (docs/plugins/audiobookshelf.md, D5 and Playback): one open Audiobookshelf
 * playback session at a time for this instance's person, opened by `spoken.play`, synced from the
 * hub player's `spoken.progress` (every 15 s while playing) and closed on pause, on stop, on the
 * end of the item, or when another item starts. Playing on after a pause opens another session
 * for the same tracks, which stay served while paused.
 *
 * Listening elsewhere is never overwritten by an old place. A position is sent only when the hub
 * has moved since the last one sent, and one that has waited (a close, or after a failure) only
 * when the server's has not been changed since by something more recent. `spoken.resume` says
 * where to play on from. The server's place "changed" when it is not the one last sent or read, so
 * the two clocks are compared only when both sides moved.
 *
 * Direct play only (D8): the plugin lists the types the hub plays and leaves the server to decide.
 * It does not send `forceDirectPlay`, which would skip that check; a session that comes back as a
 * transcode is closed again and the item "cannot play". Each track is served under an opaque ref
 * that never encodes the key and is forgotten when the session closes.
 */
import { randomBytes } from "node:crypto";
import {
	PluginError,
	type MediaContentType,
	failureFields,
	RestError,
	trimTrailingSlashes,
	type SpokenQueries,
} from "@skyhold/sdk";
import type { AbsApi } from "./api";
import { type History, JumpWatch } from "./history";
import {
	chaptersOf,
	SUPPORTED_MIME_TYPES,
	type AChapter,
	type AProgress,
} from "./mapping";

/** What `POST /api/items/{id}/play` answers (`PlaybackSession.toJSONForClient`). */
export interface ASession {
	id: string;
	playMethod?: number;
	duration?: number;
	startTime?: number;
	currentTime?: number;
	chapters?: AChapter[];
	audioTracks?: Array<{
		startOffset?: number;
		duration?: number;
		contentUrl?: string;
		mimeType?: string;
		codec?: string | null;
	}>;
}

const DIRECT_PLAY = 0;
/** Codecs the hub decodes inside the supported containers (an M4B may hold ALAC). */
const CODECS = new Set(["aac", "mp3", "opus", "vorbis", "flac"]);
const SYNC_EVERY_MS = 14_000;
/** Places this close together are the same place. */
const SAME_SEC = 1;

interface Track {
	ref: string;
	path: string;
	startSec: number;
	durationSec: number;
	contentType: MediaContentType;
}

interface Open {
	/** Audiobookshelf's session id. */
	absId: string;
	/** The plugin's item id: `<itemId>` or `<itemId>/<episodeId>`. */
	key: string;
	itemId: string;
	episodeId?: string;
	durationSec: number;
	tracks: Track[];
	positionSec: number;
	playing: boolean;
	/** When the last report arrived, and listening time not yet synced. */
	reportedAt: number;
	listenedSec: number;
	syncedAt: number;
	/** The server's place, as last sent or read. */
	syncedSec: number;
	/** The last position reported, to tell a move from a repeat. */
	reportedSec: number;
	/** When the hub last played or moved it. */
	heardAt: number;
	/** The last sync failed, so the server may have moved on before the next. */
	failed: boolean;
	/** The server was found further on, and the hub has not moved there yet. */
	elsewhere: boolean;
	watch: JumpWatch;
}

/** What a waiting write needs to know before it may change the server's place. */
interface Since {
	syncedSec: number | undefined;
	heardAt: number;
}

/** A close or progress write that failed while the server was away: retried on reconnect. */
type Pending =
	| {
			kind: "close";
			absId: string;
			key: string;
			body: SyncBody;
			since: Since;
	  }
	| {
			kind: "progress";
			key: string;
			body: Record<string, unknown>;
			since: Since;
	  };

interface SyncBody {
	currentTime: number;
	timeListened: number;
	duration: number;
}

export interface SessionDeps {
	api: () => AbsApi | null;
	now: () => number;
	deviceId: string;
	deviceName: string;
	version: string;
	log: (message: string, data?: unknown) => void;
	/** A write failed because the server was unreachable, or worked again. */
	reachable: (ok: boolean) => void;
	/** Places that moved from this hub (D10). */
	history: History;
}

export function splitKey(key: string): { itemId: string; episodeId?: string } {
	const at = key.indexOf("/");
	return at < 0
		? { itemId: key }
		: { itemId: key.slice(0, at), episodeId: key.slice(at + 1) };
}

const okId = (s: string | undefined) =>
	!!s && /^[A-Za-z0-9._~-]{1,200}$/.test(s);

/** The last session closed: its tracks stay served (a paused element may still buffer). */
interface Closed {
	key: string;
	tracks: Track[];
	durationSec: number;
	/** The place the server was last given, or read. */
	syncedSec: number | undefined;
	/** Skips while paused are still noted (D10). */
	watch: JumpWatch;
}

export class Sessions {
	private open: Open | null = null;
	private closed: Closed | null = null;
	private pending: Pending[] = [];
	private queue: Promise<unknown> = Promise.resolve();

	constructor(private readonly deps: SessionDeps) {}

	/** The item whose session is open, if any. */
	current(): string | null {
		return this.open?.key ?? null;
	}

	target(ref: string): Track | null {
		return (
			(this.open ?? this.closed)?.tracks.find((t) => t.ref === ref) ?? null
		);
	}

	/** `spoken.play`: open a session for `key`, closing any other first. */
	play(
		key: string,
		startSec: number | undefined,
		defaultRate: number,
	): Promise<SpokenQueries["spoken.play"]["result"]> {
		return this.inTurn(() => this.doPlay(key, startSec, defaultRate));
	}

	private async doPlay(
		key: string,
		startSec: number | undefined,
		defaultRate: number,
	): Promise<SpokenQueries["spoken.play"]["result"]> {
		const { itemId, episodeId } = splitKey(key);
		if (!okId(itemId) || (episodeId !== undefined && !okId(episodeId)))
			throw new PluginError("not-found", "No such item");
		await this.doClose();
		if (this.pending.length) await this.doFlush();
		const s = await this.start(itemId, episodeId);
		const tracks = this.tracksOf(s);
		if (!tracks) {
			await this.api()
				.post(`/api/session/${encodeURIComponent(s.id)}/close`)
				.catch(() => {});
			this.deps.log("An item needs a transcode; not played", { item: itemId });
			throw new PluginError("cannot-play", "Can't play this here");
		}
		const durationSec =
			Number(s.duration) ||
			tracks.reduce((n, t) => Math.max(n, t.startSec + t.durationSec), 0);
		const server = Math.max(0, Number(s.startTime ?? s.currentTime) || 0);
		const start = Math.min(startSec ?? server, durationSec);
		const now = this.deps.now();
		// Started from another place than the server's: that one can be gone back to.
		this.deps.history.note(key, server, start, "jump");
		const watch = new JumpWatch(this.deps.history, key);
		watch.settle(start, now);
		this.closed = null;
		this.open = {
			absId: s.id,
			key,
			itemId,
			...(episodeId ? { episodeId } : {}),
			durationSec,
			tracks,
			positionSec: start,
			playing: false,
			reportedAt: now,
			listenedSec: 0,
			syncedAt: now,
			syncedSec: server,
			reportedSec: start,
			heardAt: now,
			failed: false,
			elsewhere: false,
			watch,
		};
		const chapters = chaptersOf(s.chapters, durationSec);
		return {
			tracks: tracks.map((t) => ({
				ref: t.ref,
				startSec: t.startSec,
				durationSec: t.durationSec,
			})),
			...(chapters ? { chapters } : {}),
			durationSec,
			startSec: start,
			...(server > 0 && server !== start ? { serverPositionSec: server } : {}),
			...(defaultRate !== 1 ? { rate: defaultRate } : {}),
		};
	}

	/**
	 * `spoken.progress` from the hub player. `online: false` only notes it. Answers with the
	 * server's place, as far as it is known.
	 */
	progress(
		p: SpokenQueries["spoken.progress"]["params"],
		online = true,
	): Promise<SpokenQueries["spoken.progress"]["result"]> {
		// When it happened, not when its turn came: a slow server must not make listening look odd.
		const at = this.deps.now();
		return this.inTurn(async () => {
			const o = this.open;
			if (!o || o.key !== p.id) return this.unopened(p, online, at);
			await this.doProgress(o, p, online, at);
			// Until the hub is there, it must still find out that someone listened elsewhere.
			return o.elsewhere ? {} : { syncedSec: o.syncedSec };
		});
	}

	private async doProgress(
		o: Open,
		p: SpokenQueries["spoken.progress"]["params"],
		online: boolean,
		now: number,
	): Promise<void> {
		// Listening time is wall-clock time spent playing, at most a minute per report.
		if (o.playing)
			o.listenedSec += Math.min(60, Math.max(0, (now - o.reportedAt) / 1000));
		const at = Math.min(p.positionSec, o.durationSec || p.positionSec);
		// Paused, the hub repeats its place: that is not listening, and must not undo what was.
		if (
			o.playing ||
			p.state === "playing" ||
			Math.abs(at - o.reportedSec) > 0.5
		) {
			o.positionSec = at;
			o.heardAt = now;
			o.elsewhere = false;
		}
		// Once it is where it was found elsewhere, that is no jump: it is noted already.
		if (o.elsewhere && Math.abs(at - o.positionSec) < 8)
			o.watch.settle(at, now, p.state === "playing");
		else if (p.state !== "ended")
			o.watch.report(at, now, p.state === "playing");
		o.reportedSec = at;
		o.reportedAt = now;
		o.playing = p.state === "playing";
		if (!online) {
			// It waits, so it is compared with the server before it is sent.
			o.failed = true;
			return;
		}
		switch (p.state) {
			case "playing":
				if (now - o.syncedAt >= SYNC_EVERY_MS) await this.sync(o);
				return;
			// A pause ends the session too: Play opens another (D5).
			case "paused":
				return this.doClose(true);
			case "stopped":
				return this.doClose();
			case "ended": {
				o.positionSec = o.durationSec;
				await this.doClose();
				// Finishing the last chapter marks it finished (D5), whatever the library's threshold.
				return this.writeProgress(
					o.key,
					{
						isFinished: true,
						currentTime: o.durationSec,
						duration: o.durationSec,
					},
					{ syncedSec: o.durationSec, heardAt: o.heardAt },
				);
			}
		}
	}

	/**
	 * `spoken.resume`: the hub's place, or the server's when someone listened elsewhere since. Both
	 * moved (the hub's could not be sent): the more recent.
	 */
	resume(
		p: SpokenQueries["spoken.resume"]["params"],
	): Promise<SpokenQueries["spoken.resume"]["result"]> {
		return this.inTurn(async () => {
			const o = this.open?.key === p.id ? this.open : null;
			const since: Since = {
				syncedSec: o?.syncedSec ?? p.syncedSec,
				heardAt: Math.max(o?.heardAt ?? 0, p.heardAt ?? 0),
			};
			let server: AProgress | null;
			try {
				server = await this.serverProgress(p.id);
			} catch (error) {
				// Not known, so what is sent next first looks at what it would replace.
				if (o) o.failed = true;
				throw error;
			}
			this.deps.reachable(true);
			const unsent =
				since.syncedSec !== undefined &&
				Math.abs(p.positionSec - since.syncedSec) > SAME_SEC;
			const elsewhere =
				server &&
				this.changed(server, since) &&
				!(unsent && since.heardAt > (server.lastUpdate ?? 0));
			// Found earlier, by a sync or by an answer that came too late.
			if (!elsewhere && o?.elsewhere)
				return { positionSec: o.positionSec, syncedSec: o.syncedSec };
			if (!elsewhere && o && server && this.changed(server, since))
				o.failed = true;
			if (!elsewhere || !server)
				return {
					positionSec: p.positionSec,
					...(since.syncedSec !== undefined
						? { syncedSec: since.syncedSec }
						: {}),
				};
			const there = Math.max(0, Number(server.currentTime) || 0);
			// Finished elsewhere: from the start, as Audiobookshelf's own apps do.
			const positionSec = server.isFinished ? 0 : there;
			this.deps.history.note(p.id, p.positionSec, positionSec, "elsewhere");
			this.pending = this.pending.filter((w) => w.key !== p.id);
			if (o) this.adopt(o, there, positionSec);
			return { positionSec, syncedSec: there };
		});
	}

	/** Mark finished, or clear progress so it starts over (D9: `set-finished`). */
	setFinished(key: string, finished: boolean): Promise<void> {
		return this.inTurn(() => this.doSetFinished(key, finished));
	}

	private async doSetFinished(key: string, finished: boolean): Promise<void> {
		const { itemId, episodeId } = splitKey(key);
		if (!okId(itemId) || (episodeId !== undefined && !okId(episodeId)))
			throw new PluginError("not-found", "No such item");
		if (this.open?.key === key) await this.doClose();
		if (!finished) {
			const was = await this.serverProgress(key);
			this.deps.history.note(
				key,
				Math.max(0, Number(was?.currentTime) || 0),
				0,
				"cleared",
			);
		}
		await this.api().patch(
			progressPath(key),
			finished
				? { isFinished: true }
				: { isFinished: false, currentTime: 0, progress: 0 },
		);
	}

	/**
	 * Put the place back to one from the history (D10). The place it replaces joins the history, so
	 * that can be undone too.
	 */
	setPosition(key: string, positionSec: number): Promise<void> {
		return this.inTurn(async () => {
			const { itemId, episodeId } = splitKey(key);
			if (!okId(itemId) || (episodeId !== undefined && !okId(episodeId)))
				throw new PluginError("not-found", "No such item");
			const was = await this.serverProgress(key);
			const duration = Number(was?.duration) || this.durationOf(key);
			const to = duration ? Math.min(positionSec, duration) : positionSec;
			// `isFinished` is left out: with it, Audiobookshelf would clear the place instead. A
			// finished item is no longer finished once its place changes.
			await this.api().patch(progressPath(key), {
				currentTime: to,
				...(duration ? { duration, progress: Math.min(1, to / duration) } : {}),
			});
			this.deps.history.note(
				key,
				Math.max(0, Number(was?.currentTime) || 0),
				to,
				"restored",
				5,
			);
			this.pending = this.pending.filter((w) => w.key !== key);
			const o = this.open?.key === key ? this.open : null;
			if (!o) return;
			const { listenedSec } = o;
			this.adopt(o, to);
			// What was listened to still counts, whatever the place.
			o.listenedSec = o.playing ? listenedSec : 0;
			o.heardAt = this.deps.now();
		});
	}

	private durationOf(key: string): number {
		return this.open?.key === key ? this.open.durationSec : 0;
	}

	/** Close the open session (sending its place if that is news) and retry earlier writes. */
	closeOpen(): Promise<void> {
		return this.inTurn(() => this.doClose());
	}

	/** `paused`: its tracks stay served until the next Play or stop, for a paused element. */
	private async doClose(paused = false): Promise<void> {
		const o = this.open;
		if (!o) return;
		this.open = null;
		const closed: Closed = {
			key: o.key,
			tracks: paused ? o.tracks : [],
			durationSec: o.durationSec,
			syncedSec: o.syncedSec,
			watch: o.watch,
		};
		this.closed = closed;
		const { syncedSec, heardAt } = o;
		if (!this.dirty(o)) {
			// Nothing to tell: without a body, Audiobookshelf leaves the person's place alone.
			try {
				await this.api().post(
					`/api/session/${encodeURIComponent(o.absId)}/close`,
				);
			} catch {
				// Nothing is lost with it.
			}
			return;
		}
		const body = this.body(o);
		await this.close(o.absId, o.key, body, { syncedSec, heardAt });
		o.syncedSec = body.currentTime;
		closed.syncedSec = body.currentTime;
	}

	/**
	 * Playing on after a pause, which ended the session (D5): open another for the same tracks,
	 * so the hub plays on without reloading. It syncs as usual from there.
	 */
	private async reopen(
		c: Closed,
		p: SpokenQueries["spoken.progress"]["params"],
		now: number,
	): Promise<SpokenQueries["spoken.progress"]["result"]> {
		const { itemId, episodeId } = splitKey(c.key);
		let s: ASession;
		try {
			s = await this.start(itemId, episodeId);
		} catch (error) {
			// The next report tries again.
			this.deps.log(
				"Opening a session to play on failed",
				failureFields(error),
			);
			if (isUnreachable(error)) this.deps.reachable(false);
			return {};
		}
		const at = Math.min(p.positionSec, c.durationSec || p.positionSec);
		this.closed = null;
		const o: Open = {
			absId: s.id,
			key: c.key,
			itemId,
			...(episodeId ? { episodeId } : {}),
			durationSec: c.durationSec,
			tracks: c.tracks,
			positionSec: at,
			playing: false,
			reportedAt: now,
			listenedSec: 0,
			syncedAt: now,
			syncedSec: Math.max(0, Number(s.startTime ?? s.currentTime) || 0),
			reportedSec: at,
			heardAt: now,
			failed: false,
			elsewhere: false,
			watch: c.watch,
		};
		this.open = o;
		await this.doProgress(o, p, true, now);
		return o.elsewhere ? {} : { syncedSec: o.syncedSec };
	}

	/**
	 * A report for an item with no session open: the exact place after a pause closed it, or a
	 * stop after the session was lost (the plugin restarted). A place that moved is written to
	 * the person's progress, so a phone carries on from it; playing waits for Play's session.
	 */
	private async unopened(
		p: SpokenQueries["spoken.progress"]["params"],
		online: boolean,
		now: number,
	): Promise<SpokenQueries["spoken.progress"]["result"]> {
		const c = this.closed?.key === p.id ? this.closed : null;
		if (p.state === "playing")
			return c?.tracks.length && online ? this.reopen(c, p, now) : {};
		if (c && p.state !== "paused") c.tracks = [];
		const durationSec = p.durationSec ?? c?.durationSec ?? 0;
		const at = durationSec
			? Math.min(p.positionSec, durationSec)
			: p.positionSec;
		if (c && p.state !== "ended") c.watch.report(at, now, false);
		if (p.state === "ended") {
			if (!online) return {};
			await this.writeProgress(
				p.id,
				{
					isFinished: true,
					currentTime: durationSec || at,
					duration: durationSec,
				},
				{ syncedSec: c?.syncedSec, heardAt: now },
			);
			return {};
		}
		if (c?.syncedSec !== undefined && Math.abs(at - c.syncedSec) <= 0.05)
			return { syncedSec: c.syncedSec };
		const since = { syncedSec: c?.syncedSec, heardAt: now };
		const body = {
			currentTime: at,
			...(durationSec ? { duration: durationSec } : {}),
		};
		if (!online) {
			this.later({ kind: "progress", key: p.id, body, since });
			return {};
		}
		// Without a record of what was sent, someone may have listened elsewhere since.
		await this.writeProgress(p.id, body, since, !c);
		if (c) c.syncedSec = at;
		return { syncedSec: at };
	}

	/** Send what could not be sent while the server was away. */
	flush(): Promise<void> {
		return this.inTurn(() => this.doFlush());
	}

	private async doFlush(): Promise<void> {
		const list = this.pending;
		this.pending = [];
		for (const p of list)
			if (p.kind === "close") await this.close(p.absId, p.key, p.body, p.since);
			else await this.writeProgress(p.key, p.body, p.since, true);
		const o = this.open;
		if (o?.failed && this.dirty(o)) await this.sync(o);
		else if (o && !o.playing && this.dirty(o)) {
			o.failed = true;
			await this.sync(o);
		}
	}

	hasPending(): boolean {
		const o = this.open;
		return this.pending.length > 0 || (!!o && !o.playing && this.dirty(o));
	}

	// ---- Internals ------------------------------------------------------------------------

	/** One at a time, so an older position never reaches the server after a newer one. */
	private inTurn<T>(run: () => Promise<T>): Promise<T> {
		const result = this.queue.then(run);
		this.queue = result.catch(() => {});
		return result;
	}

	/** Has the hub listened, or moved, since the server last had its place? */
	private dirty(o: Open): boolean {
		return o.listenedSec > 0 || Math.abs(o.positionSec - o.syncedSec) > 0.05;
	}

	private async serverProgress(key: string): Promise<AProgress | null> {
		try {
			return await this.api().get<AProgress>(progressPath(key));
		} catch (error) {
			if (error instanceof RestError && error.kind === "not-found") return null;
			throw error;
		}
	}

	private changed(server: AProgress, since: Since): boolean {
		return (
			since.syncedSec === undefined ||
			Math.abs((Number(server.currentTime) || 0) - since.syncedSec) > SAME_SEC
		);
	}

	/** The server's progress when it is more recent than a write that has waited, else null. */
	private async newer(
		key: string,
		since: Since,
		sending: number,
	): Promise<AProgress | null> {
		const server = await this.serverProgress(key);
		if (!server || !this.changed(server, since)) return null;
		if ((server.lastUpdate ?? 0) > since.heardAt) return server;
		// The hub's is more recent and replaces it, so it can be gone back to.
		this.deps.history.note(
			key,
			Math.max(0, Number(server.currentTime) || 0),
			sending,
			"replaced",
		);
		return null;
	}

	/** Take the server's place as this session's, with nothing left to send. */
	private adopt(o: Open, there: number, positionSec = there): void {
		o.syncedSec = there;
		o.positionSec = positionSec;
		o.listenedSec = 0;
		o.failed = false;
		o.elsewhere = true;
	}

	private api(): AbsApi {
		const a = this.deps.api();
		if (!a)
			throw new PluginError("unavailable", "Audiobookshelf is not connected");
		return a;
	}

	private async start(itemId: string, episodeId?: string): Promise<ASession> {
		const path = `/api/items/${encodeURIComponent(itemId)}/play${
			episodeId ? `/${encodeURIComponent(episodeId)}` : ""
		}`;
		const s = await this.api().post<ASession>(path, {
			deviceInfo: {
				deviceId: this.deps.deviceId,
				clientName: "Skyhold",
				clientVersion: this.deps.version,
				manufacturer: "Skyhold",
				model: this.deps.deviceName,
			},
			mediaPlayer: "skyhold",
			supportedMimeTypes: [...SUPPORTED_MIME_TYPES],
			forceTranscode: false,
		});
		if (!s || typeof s.id !== "string" || !s.id)
			throw new RestError("http", "Audiobookshelf did not open a session");
		return s;
	}

	/** The session's tracks, or null when any of them is not direct play of a type the hub plays. */
	private tracksOf(s: ASession): Track[] | null {
		if (s.playMethod !== DIRECT_PLAY) return null;
		const base = trimTrailingSlashes(new URL(this.api().baseUrl).pathname);
		const out: Track[] = [];
		for (const t of s.audioTracks ?? []) {
			let path = String(t.contentUrl ?? "");
			if (base && path.startsWith(`${base}/`)) path = path.slice(base.length);
			const type = t.mimeType as MediaContentType | undefined;
			if (
				!/^\/api\/items\/[A-Za-z0-9._~-]{1,200}\/file\/[A-Za-z0-9._~-]{1,200}$/.test(
					path,
				) ||
				!type ||
				!(SUPPORTED_MIME_TYPES as readonly string[]).includes(type) ||
				(t.codec && !CODECS.has(t.codec.toLowerCase()))
			)
				return null;
			out.push({
				ref: `a-${randomBytes(12).toString("hex")}`,
				path,
				startSec: Math.max(0, Number(t.startOffset) || 0),
				durationSec: Math.max(0, Number(t.duration) || 0),
				contentType: type,
			});
		}
		return out.length ? out.slice(0, 1000) : null;
	}

	private body(o: Open): SyncBody {
		const listened = o.listenedSec;
		o.listenedSec = 0;
		return {
			currentTime: o.positionSec,
			timeListened: Math.round(listened * 10) / 10,
			duration: o.durationSec,
		};
	}

	private async sync(o: Open): Promise<void> {
		o.syncedAt = this.deps.now();
		const body = this.body(o);
		try {
			// It has waited: someone may have listened elsewhere meanwhile.
			const newer = o.failed
				? await this.newer(o.key, o, body.currentTime)
				: null;
			if (newer) {
				this.deps.reachable(true);
				return this.adopt(o, Math.max(0, Number(newer.currentTime) || 0));
			}
			await this.api().post(
				`/api/session/${encodeURIComponent(o.absId)}/sync`,
				body,
			);
			this.sent(o, body);
			this.deps.reachable(true);
		} catch (error) {
			if (error instanceof RestError && error.kind === "not-found") {
				// The session has gone (a server restart): open another at this place.
				try {
					const newer = await this.newer(o.key, o, body.currentTime);
					if (newer)
						return this.adopt(o, Math.max(0, Number(newer.currentTime) || 0));
					const fresh = await this.start(o.itemId, o.episodeId);
					if (this.open === o) o.absId = fresh.id;
					await this.api().post(
						`/api/session/${encodeURIComponent(fresh.id)}/sync`,
						body,
					);
					this.sent(o, body);
					return;
				} catch (again) {
					return this.syncFailed(o, body, again);
				}
			}
			return this.syncFailed(o, body, error);
		}
	}

	private sent(o: Open, body: SyncBody): void {
		o.syncedSec = body.currentTime;
		o.failed = false;
	}

	private syncFailed(o: Open, body: SyncBody, error: unknown): void {
		// Kept in memory: the next sync carries the position and this listening time.
		o.listenedSec += body.timeListened;
		o.failed = true;
		this.deps.log("A session sync failed", failureFields(error));
		if (isUnreachable(error)) this.deps.reachable(false);
	}

	private async close(
		absId: string,
		key: string,
		body: SyncBody,
		since: Since,
	): Promise<void> {
		const path = `/api/session/${encodeURIComponent(absId)}/close`;
		try {
			if (await this.newer(key, since, body.currentTime))
				await this.api().post(path);
			else await this.api().post(path, body);
			this.deps.reachable(true);
		} catch (error) {
			if (error instanceof RestError && error.kind === "not-found")
				// The session has gone; keep the place anyway.
				return this.writeProgress(
					key,
					{ currentTime: body.currentTime, duration: body.duration },
					since,
					true,
				);
			this.deps.log("Closing a session failed", failureFields(error));
			if (isUnreachable(error)) {
				this.deps.reachable(false);
				this.later({ kind: "close", absId, key, body, since });
			}
		}
	}

	/** `waited`: not if the server has a more recent place by now. */
	private async writeProgress(
		key: string,
		body: Record<string, unknown>,
		since: Since,
		waited = false,
	): Promise<void> {
		try {
			if (
				waited &&
				(await this.newer(key, since, Number(body.currentTime) || 0))
			)
				return;
			await this.api().patch(progressPath(key), body);
		} catch (error) {
			this.deps.log("Saving progress failed", failureFields(error));
			if (isUnreachable(error)) {
				this.deps.reachable(false);
				this.later({ kind: "progress", key, body, since });
			}
		}
	}

	private later(write: Pending): void {
		this.pending = [...this.pending, write].slice(-20);
	}
}

function progressPath(key: string): string {
	const { itemId, episodeId } = splitKey(key);
	return `/api/me/progress/${encodeURIComponent(itemId)}${
		episodeId ? `/${encodeURIComponent(episodeId)}` : ""
	}`;
}

const isUnreachable = (error: unknown) =>
	error instanceof PluginError ||
	(error instanceof RestError &&
		["network", "timeout", "unavailable"].includes(error.kind));
