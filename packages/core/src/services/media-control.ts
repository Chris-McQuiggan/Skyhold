/**
 * Media commands and Now playing (design 4.6, ADR-021).
 *
 * Commands: `media.play`, `pause`, `stop` (`ui`, `mqtt`, `voice`), `seek` (`ui`, `mqtt`), `next`,
 * `previous`, `mute` (`ui`, `voice`), and `media.volume`, `enqueue`, `shuffle` and `repeat` (`ui`).
 * `media.volume` always names a player: the hub's own Media volume is `audio.volume` (ADR-036). With
 * a `player` argument (an instance-prefixed `media.players` id) the core routes the command to that
 * player's provider as `command.invoke` with the provider's own ids; a non-UI request with `player`
 * is refused (D3). Without `player` they act on what plays on the hub, else on what was paused last
 * (media-session.ts), and fail with `nothing-playing` when there is nothing.
 *
 * `media.play` with a `kind`, for "carry on with my book", plays what was paused here of that kind,
 * however long ago, unless it was cleared from Now playing. MQTT cannot ask for one: what it may
 * resume is held to a time (`remoteResumeMin`).
 *
 * `media.next` and `media.previous` without `player` go to what comes after or before what plays,
 * whatever that is, and fail without changing anything: `no-next` or `no-previous` when there is
 * none, `cannot-skip` when the hub cannot reach it. "Previous" is never the present one from its
 * start, which it may be for a player that is named. When another player's queue plays on the hub
 * (`media.castSource`), that queue goes on, for every speaker that plays it.
 *
 * `media.mute` turns off the sound of what plays on the hub, for as long as that plays: starting
 * something else, stopping, or setting the Media volume ends it, and the next track does not. It
 * never applies to alarms and notifications (ADR-036).
 *
 * Now playing (`media.nowPlaying`): the hub player's effective player when playing or paused,
 * else the room player's effective player. It never holds the view and is not mirrored to MQTT.
 * A player cleared from it (now-playing-clear.ts) is passed over.
 */
import {
	effectivePlayer,
	PLAYING_KINDS,
	type MediaPlayer,
	type MediaPlayersState,
	type PlayingKind,
} from "@skyhold/sdk";
import {
	CommandError,
	type CallContext,
	type CommandRegistry,
} from "../commands/registry";
import type { Logger } from "../log";
import type { CapabilityStore } from "../plugins/capability-store";
import type { PluginHost } from "../plugins/host";
import { splitId } from "../plugins/queries";
import type { JsonSchema } from "../schema";
import type { StateTree } from "../state";

export interface NowPlaying {
	/** The effective player shown (instance-prefixed), and the player it was found through. */
	player: string;
	via: string;
	name: string;
	/** Names of the room's players in a group shown, for "Downstairs · Kitchen speaker". */
	here: string[];
	state: MediaPlayer["state"];
	item?: MediaPlayer["item"];
	positionSec?: number;
	positionAt?: number;
	volume?: number;
	/** What the effective player's source accepts (absent: unknown, offer it). */
	controls?: MediaPlayer["controls"];
	source: "player";
}

/**
 * Whose stream the hub's audio cast is (`media.castSource`): a `media.players` provider that
 * says this hub's player plays its own queue. Any provider can say so, the default or not.
 */
export interface CastSource {
	/** The effective player (instance-prefixed): the hub's, or the group it plays in. */
	player: string;
	/** Its queue has an item after this one. */
	next: boolean;
	/** It can go back, to the start of this item or to the one before. */
	previous: boolean;
}

const PLAYER: JsonSchema = { type: "string", minLength: 3, maxLength: 500 };

interface Args {
	player?: string;
	kind?: PlayingKind;
	seconds?: number;
	level?: number;
	muted?: boolean;
	item?: string;
	mode?: string;
	startItem?: string;
	entry?: string;
	startSec?: number;
	on?: boolean;
}

export class MediaControlService {
	/**
	 * The hub's own session (a cast): handles a media command without a player, returning true
	 * when it did (DLNA plugin "Commands").
	 */
	session:
		| ((
				commandId: string,
				args: Record<string, unknown>,
		  ) => boolean | Promise<boolean>)
		| null = null;
	/** Commands for the hub player (`player: "hub"`, ADR-030). */
	hubPlayer:
		| ((commandId: string, args: Record<string, unknown>) => Promise<void>)
		| null = null;
	/** Mute what plays on the hub, or end every mute there. False with nothing to mute. */
	mute: (muted: boolean) => boolean = () => false;

	/** Notes a player's state; true when it is cleared from Now playing. Set by the core. */
	cleared: (id: string, item: string, playing: boolean) => boolean = () =>
		false;

	constructor(
		private readonly state: StateTree,
		private readonly host: PluginHost,
		private readonly capabilities: CapabilityStore,
		private readonly log: Logger,
	) {
		this.state.subscribe(
			"plugins.capabilities.media.players",
			() => this.publish(),
			{ immediate: false },
		);
		for (const path of ["media.cast", "plugins.byInstance", "settings.widgets"])
			this.state.subscribe(path, () => this.publishCastSource(), {
				immediate: false,
			});
		this.publish();
		this.publishCastSource();
	}

	private players(): { instanceId: string; players: MediaPlayer[] } | null {
		const instanceId = this.capabilities.selectedProvider("media.players");
		const entry = instanceId
			? this.capabilities.entry("media.players", instanceId)
			: undefined;
		const data = entry?.data as MediaPlayersState | undefined;
		return instanceId && data && !entry?.stale
			? { instanceId, players: data.players }
			: null;
	}

	/** The Now playing choice (ADR-021, D4). */
	nowPlaying(): NowPlaying | null {
		const found = this.players();
		if (!found) return null;
		const { players } = found;
		const active = (p: MediaPlayer) =>
			p.available && (p.state === "playing" || p.state === "paused");
		for (const flag of ["hub", "room"] as const) {
			const base = players.find((p) => p[flag]);
			if (!base) continue;
			const shown = effectivePlayer(players, base);
			if (!active(shown)) continue;
			if (
				this.cleared(
					shown.id,
					shown.item?.title ?? "",
					shown.state === "playing",
				)
			)
				continue;
			const here = players
				.filter(
					(p) =>
						(p.hub || p.room) && effectivePlayer(players, p).id === shown.id,
				)
				.map((p) => p.name);
			return {
				player: shown.id,
				via: base.id,
				name: shown.name,
				here: shown.id === base.id ? [] : here,
				state: shown.state,
				...(shown.item ? { item: shown.item } : {}),
				...(shown.positionSec !== undefined
					? { positionSec: shown.positionSec }
					: {}),
				...(shown.positionAt !== undefined
					? { positionAt: shown.positionAt }
					: {}),
				...(shown.volume !== undefined ? { volume: shown.volume } : {}),
				...(shown.controls ? { controls: shown.controls } : {}),
				source: "player",
			};
		}
		return null;
	}

	/**
	 * Null when no provider claims the cast, or more than one does: then it is not known whose
	 * it is. While the cast plays, so must the player; a paused hub in a group may have the rest
	 * of the group play on.
	 */
	private castSource(): CastSource | null {
		const cast = this.state.get("media.cast");
		if (!cast || cast.mediaClass !== "audio" || cast.desired === "stopped")
			return null;
		const found: CastSource[] = [];
		for (const entry of this.capabilities.reachableEntries("media.players")) {
			if (entry.stale) continue;
			const { players } = entry.data as MediaPlayersState;
			const hub = players.find((p) => p.hub);
			if (!hub) continue;
			const shown = effectivePlayer(players, hub);
			if (
				shown.available &&
				shown.ownSource &&
				(shown.state === "playing" ||
					(shown.state === "paused" && cast.desired === "paused"))
			)
				found.push({
					player: shown.id,
					next: shown.controls?.next !== false,
					previous: shown.controls?.previous !== false,
				});
		}
		return found.length === 1 ? found[0]! : null;
	}

	private castSourceText = "";
	private publishCastSource(): void {
		const source = this.castSource();
		const text = JSON.stringify(source);
		if (text === this.castSourceText) return;
		this.castSourceText = text;
		this.state.set("media.castSource", source);
	}

	/** Choose Now playing again, after something was cleared from it. */
	refresh(): void {
		this.publish();
	}

	private publish(): void {
		this.state.set("media.nowPlaying", this.nowPlaying());
	}

	registerCommands(registry: CommandRegistry): void {
		const reg = (
			commandId: string,
			exposure: Array<"ui" | "mqtt" | "voice">,
			properties: Record<string, JsonSchema>,
			required: string[] = [],
		) =>
			registry.register<Args, void>({
				commandId,
				exposure,
				args: {
					type: "object",
					additionalProperties: false,
					required,
					properties: { player: PLAYER, ...properties },
				},
				handler: (args, ctx) => this.route(commandId, args, ctx),
			});
		reg("media.play", ["ui", "mqtt", "voice"], {
			kind: { type: "string", enum: [...PLAYING_KINDS] },
		});
		reg("media.pause", ["ui", "mqtt", "voice"], {});
		reg("media.stop", ["ui", "mqtt", "voice"], {});
		reg(
			"media.seek",
			["ui", "mqtt"],
			// Up to a week: audiobooks run longer than a day.
			{
				seconds: { type: "number", minimum: 0, maximum: 7 * 86_400 },
				// The hub player only: a place named for itself (a chapter), or a skip's length.
				exact: { type: "boolean" },
				relative: { type: "number", minimum: -86_400, maximum: 86_400 },
			},
			["seconds"],
		);
		// A speaker's own volume (ADR-021); the hub's Media volume is `audio.volume` (ADR-036).
		reg(
			"media.volume",
			["ui"],
			{
				level: { type: "integer", minimum: 0, maximum: 100 },
				muted: { type: "boolean" },
			},
			["player"],
		);
		reg("media.next", ["ui", "voice"], {});
		reg("media.previous", ["ui", "voice"], {});
		// What plays on the hub; a speaker's own mute is `media.volume`.
		registry.register<{ muted: boolean }, void>({
			commandId: "media.mute",
			exposure: ["ui", "voice"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["muted"],
				properties: { muted: { type: "boolean" } },
			},
			handler: ({ muted }) => {
				if (!this.mute(muted)) throw nothingPlaying();
			},
		});
		reg(
			"media.enqueue",
			["ui"],
			{
				item: { type: "string", minLength: 3, maxLength: 500 },
				mode: { type: "string", enum: ["play", "next", "add"] },
				startItem: { type: "string", minLength: 3, maxLength: 500 },
				// The hub player only: where to start a spoken item (its provider's place otherwise).
				startSec: { type: "number", minimum: 0, maximum: 7 * 86_400 },
			},
			["player", "item"],
		);
		// One entry of the player's queue (ADR-021): play it now, or take it out.
		for (const id of ["media.queue-play", "media.queue-remove"])
			reg(
				id,
				["ui"],
				{ entry: { type: "string", minLength: 3, maxLength: 600 } },
				["player", "entry"],
			);
		reg("media.shuffle", ["ui"], { on: { type: "boolean" } }, ["player", "on"]);
		reg(
			"media.repeat",
			["ui"],
			{ mode: { type: "string", enum: ["off", "one", "all"] } },
			["player", "mode"],
		);
	}

	private async route(
		commandId: string,
		args: Args,
		ctx: CallContext,
	): Promise<void> {
		if (
			args.kind !== undefined &&
			(args.player !== undefined || ctx.channel === "mqtt")
		)
			throw new CommandError(
				"invalid-args",
				"A kind is for what the hub paused, from the hub or by voice",
			);
		if (
			args.player === undefined &&
			(await this.session?.(
				commandId,
				args as unknown as Record<string, unknown>,
			))
		)
			return;
		// The hub player (ADR-030): its reserved id, from the screen only (ADR-021 D3).
		if (args.player === "hub") {
			if (ctx.channel !== "ui")
				throw new CommandError(
					"not-allowed",
					"Speakers can only be controlled from the screen",
				);
			if (!this.hubPlayer)
				throw new CommandError("unknown-player", "No such player");
			return this.hubPlayer(
				commandId,
				args as unknown as Record<string, unknown>,
			);
		}
		if (args.player === undefined) throw nothingPlaying();
		// D3: speakers are controlled from the screen only.
		if (ctx.channel !== "ui")
			throw new CommandError(
				"not-allowed",
				"Speakers can only be controlled from the screen",
			);
		if (
			commandId === "media.volume" &&
			args.level === undefined &&
			args.muted === undefined
		)
			throw new CommandError("invalid-args", "Give a level or muted");
		return this.toProvider(commandId, { ...args, player: args.player });
	}

	/**
	 * Go on to the next item of the queue that the hub's cast comes from, or back to the one
	 * before, for every speaker that plays it. False when it is not known whose the cast is.
	 */
	async skipCastQueue(step: 1 | -1): Promise<boolean> {
		const source = this.castSource();
		if (!source) return false;
		if (step > 0 && !source.next)
			throw new CommandError("no-next", "Nothing comes after this");
		await this.toProvider(
			step > 0 ? "media.next" : "media.previous",
			{ player: source.player },
			step < 0 ? { before: true } : {},
		);
		return true;
	}

	/** Send a command to the provider of the player it names, with the provider's own ids. */
	private async toProvider(
		commandId: string,
		args: Args & { player: string },
		more: Record<string, unknown> = {},
	): Promise<void> {
		const player = splitId(args.player);
		if (!player) throw new CommandError("unknown-player", "No such player");
		const ids: Record<string, string> = { player: player.id };
		for (const key of ["item", "startItem", "entry"] as const) {
			const value = args[key];
			if (value === undefined) continue;
			const parts = splitId(value);
			if (!parts)
				throw new CommandError(
					"unknown-item",
					"That item is not from this hub",
				);
			if (parts.instanceId !== player.instanceId)
				throw new CommandError(
					"mixed-providers",
					"Ids from different providers cannot be mixed",
				);
			ids[key] = parts.id;
		}
		const entry = this.capabilities.publicEntry(
			"media.players",
			player.instanceId,
		);
		const shown = (entry?.data as MediaPlayersState | undefined)?.players.find(
			(p) => p.id === args.player,
		);
		if (!shown) throw new CommandError("unknown-player", "No such player");
		if (!shown.available)
			throw new CommandError(
				"unavailable",
				shown.unavailableReason ?? "That player is unavailable",
			);
		const level =
			args.level !== undefined && shown.maxVolume !== undefined
				? Math.min(args.level, shown.maxVolume)
				: args.level;
		const providerArgs = {
			...(args.seconds !== undefined ? { seconds: args.seconds } : {}),
			...(level !== undefined ? { level } : {}),
			...(args.muted !== undefined ? { muted: args.muted } : {}),
			...(args.mode !== undefined ? { mode: args.mode } : {}),
			...(args.on !== undefined ? { on: args.on } : {}),
			...(commandId === "media.enqueue" && args.mode === undefined
				? { mode: "play" }
				: {}),
			...more,
			...ids,
		};
		const reply = await this.host.command(
			player.instanceId,
			commandId,
			providerArgs,
		);
		if (reply.error) {
			const { message } = reply.error;
			this.log.warn("Player command failed", { commandId, message });
			if (
				[
					"not connected",
					"connection lost",
					"timeout",
					"unknown instance",
				].includes(message)
			)
				throw new CommandError(
					"unavailable",
					"The player's provider is unavailable",
				);
			if (message === "not supported")
				throw new CommandError("not-supported", "That player cannot do that");
			const code = reply.error.data?.code;
			throw new CommandError(
				typeof code === "string" && /^[a-z][a-z-]{0,39}$/.test(code)
					? code
					: "provider-error",
				"The player did not accept that",
			);
		}
	}
}

function nothingPlaying(): CommandError {
	return new CommandError("nothing-playing", "Nothing is playing on the hub");
}
