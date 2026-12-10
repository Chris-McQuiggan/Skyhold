/**
 * Takes paused media out of Now playing (ADR-021 D4): by itself after two hours paused, or when
 * someone clears it with the UI-only `media.clear`. What is cleared stays out, whatever plays and
 * ends meanwhile and across a restart, until it plays again or something else takes its place.
 *
 * Clearing the hub player's item, by hand or after two hours, ends it: its provider is sent the
 * place (a book's session closes) and the hub forgets the queue. Clearing a cast or a web app by
 * hand also stops it, as Stop does. `media.cleared` lists the hub
 * sources now cleared; a cleared player is left out of `media.nowPlaying` itself.
 */
import type { Clock } from "../clock";
import { CommandError, type CommandRegistry } from "../commands/registry";
import type { StateTree } from "../state";
import type { WebNowPlaying } from "../widgets/web";
import type { CastSession } from "./cast";
import type { HubPlayerState } from "./hub-player";

/** How long media stays in Now playing after it was paused. */
export const PAUSED_CLEAR_MS = 2 * 60 * 60_000;
/** Players come and go; only the most recently paused are remembered. */
const MAX_RECORDS = 50;

export type ClearableSource = "hub" | "cast" | "web";

interface PausedRecord {
	/** What was paused: another item is not cleared with it. */
	item: string;
	since: number;
	cleared?: boolean;
}

export interface NowPlayingClearDocument {
	paused: Record<string, PausedRecord>;
}

const playerKey = (id: string) => `player:${id}`;

export class NowPlayingClear {
	private paused = new Map<string, PausedRecord>();
	private timer: unknown = null;
	private published = "[]";
	private save: ((doc: NowPlayingClearDocument) => void) | null = null;
	/** Something was cleared: Now playing must be chosen again. Set by the core. */
	onCleared: () => void = () => {};
	/** Stop a source cleared by hand; set by the core. */
	stopCast: () => void = () => {};
	stopWeb: (widgetId: string) => void = () => {};
	/** End the hub player's item, by hand or after two hours paused; set by the core. */
	endHub: (item: string) => void = () => {};

	constructor(
		private readonly state: StateTree,
		private readonly clock: Clock,
	) {
		this.state.set("media.cleared", []);
		this.state.subscribe("media.hubPlayer", (value) => {
			const h = value as HubPlayerState | null | undefined;
			const item = h?.queue[h.index];
			if (h && item && h.state !== "idle")
				this.observe("hub", item.id, h.desired === "playing");
		});
		this.state.subscribe("media.cast", (value) => {
			const c = value as CastSession | null | undefined;
			if (c && c.desired !== "stopped")
				this.observe(
					"cast",
					`${c.instanceId}:${c.generation}`,
					c.desired === "playing",
				);
		});
		this.state.subscribe("media.web", (value) => {
			const w = value as WebNowPlaying | null | undefined;
			if (w)
				this.observe("web", `${w.widgetId}:${w.title}`, w.state === "playing");
		});
	}

	/** A player Now playing could show; true when it has been cleared. */
	observePlayer(id: string, item: string, playing: boolean): boolean {
		return this.observe(playerKey(id), item, playing);
	}

	/**
	 * Paused longer than `limitMs`, or cleared from Now playing: media commands that name no
	 * player (MQTT, Home Assistant) no longer reach it, so an old pause does not take a Play meant
	 * for something else. Its own app and Now playing still resume it.
	 */
	isStale(source: ClearableSource, limitMs: number): boolean {
		const r = this.paused.get(source);
		return !!r && (r.cleared === true || this.clock.now() - r.since >= limitMs);
	}

	isCleared(source: ClearableSource): boolean {
		return this.paused.get(source)?.cleared === true;
	}

	setPersistence(save: (doc: NowPlayingClearDocument) => void): void {
		this.save = save;
		// What was already paused when the hub started counts from then.
		this.persist();
	}

	restore(doc: NowPlayingClearDocument): void {
		const now = this.clock.now();
		for (const [key, r] of Object.entries(doc.paused)) {
			// A cast or web page does not outlive a restart.
			if (key === "cast" || key === "web") continue;
			if (typeof r?.item !== "string" || !Number.isFinite(r.since)) continue;
			this.paused.set(key, {
				item: r.item,
				// A clock that was wrong then must not keep it for longer than two hours.
				since: Math.min(r.since, now),
				...(r.cleared === true ? { cleared: true } : {}),
			});
		}
		this.sweep();
	}

	dispose(): void {
		this.clock.clearTimeout(this.timer);
		this.timer = null;
	}

	registerCommands(registry: CommandRegistry): void {
		registry.register<{ source: ClearableSource | "player" }, void>({
			commandId: "media.clear",
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["source"],
				properties: {
					source: { type: "string", enum: ["hub", "cast", "web", "player"] },
				},
			},
			handler: ({ source }) => this.clear(source),
		});
	}

	private clear(source: ClearableSource | "player"): void {
		const player =
			source === "player"
				? this.state.get("media.nowPlaying")?.player
				: source === "cast"
					? this.state.get("media.castSource")?.player
					: undefined;
		const own = this.paused.get(
			source === "player" ? playerKey(player ?? "") : source,
		);
		if (!own)
			throw new CommandError("not-paused", "Only what is paused is cleared");
		own.cleared = true;
		// The player a cast came from is the same music: it must not take the cast's place.
		const behind = player ? this.paused.get(playerKey(player)) : undefined;
		if (behind) behind.cleared = true;
		this.changed();
		if (source === "hub") this.endHub(own.item);
		if (source === "cast") this.stopCast();
		const web = this.state.get("media.web");
		if (source === "web" && web) this.stopWeb(web.widgetId);
	}

	/** Note what a source is doing; true when it has been cleared. */
	private observe(key: string, item: string, playing: boolean): boolean {
		const known = this.paused.get(key);
		if (playing) {
			if (known) {
				this.paused.delete(key);
				this.publish();
			}
			return false;
		}
		if (known?.item === item) return known.cleared === true;
		this.paused.delete(key);
		this.paused.set(key, { item, since: this.clock.now() });
		for (const old of this.paused.keys()) {
			if (this.paused.size <= MAX_RECORDS) break;
			this.paused.delete(old);
		}
		this.publish();
		return false;
	}

	/** Clear what has been paused for two hours. */
	private sweep(): void {
		const now = this.clock.now();
		const ended: string[] = [];
		for (const [key, r] of this.paused)
			if (!r.cleared && now - r.since >= PAUSED_CLEAR_MS) {
				r.cleared = true;
				if (key === "hub") ended.push(r.item);
			}
		this.changed();
		// The hub player's item ends too: its provider keeps the place (ADR-021 D4).
		for (const item of ended) this.endHub(item);
	}

	private changed(): void {
		this.publish();
		this.onCleared();
	}

	private publish(): void {
		this.schedule();
		this.persist();
		const cleared = (["hub", "cast", "web"] as const).filter((s) =>
			this.isCleared(s),
		);
		const text = JSON.stringify(cleared);
		if (text === this.published) return;
		this.published = text;
		this.state.set("media.cleared", cleared);
	}

	private schedule(): void {
		this.dispose();
		const waiting = [...this.paused.values()].filter((r) => !r.cleared);
		if (!waiting.length) return;
		const due =
			Math.min(...waiting.map((r) => r.since)) +
			PAUSED_CLEAR_MS -
			this.clock.now();
		this.timer = this.clock.setTimeout(
			() => this.sweep(),
			// Never longer than two hours, even if the clock was set back.
			Math.min(PAUSED_CLEAR_MS, Math.max(0, due)),
		);
	}

	private persist(): void {
		this.save?.({ paused: Object.fromEntries(this.paused) });
	}
}
