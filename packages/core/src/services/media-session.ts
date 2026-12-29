/**
 * The hub's media session (ADR-022, design 4.7): one audible source at a time, which source a
 * media command that names no player acts on, what keeps the display on, and the
 * `media.session` the panel and MQTT show.
 */
import type { CastMediaClass, PlayingKind } from "@skyhold/sdk";
import type { StateTree } from "../state";
import type { WebWidgetService } from "../widgets/web";
import type { AlarmRinger } from "./alarm-ringer";
import type { CastService } from "./cast";
import type { HubPlayerService } from "./hub-player";
import type { IdleService } from "./idle";
import type { MediaControlService } from "./media-control";
import type { NowPlayingClear } from "./now-playing-clear";
import type { SettingsService } from "./settings";
import type { VideoService } from "./video";

/** The services that play on the hub, and those that follow what plays. */
export interface MediaSources {
	state: StateTree;
	settings: SettingsService;
	idle: IdleService;
	mediaControl: MediaControlService;
	nowPlayingClear: NowPlayingClear;
	hubPlayer: HubPlayerService;
	cast: CastService;
	video: VideoService;
	web: WebWidgetService;
	alarmRinger: AlarmRinger;
}

/** The hub's sources; of several paused, the first is meant when it is not known which was last. */
const SOURCES = ["video", "cast", "hub", "web"] as const;
type Source = (typeof SOURCES)[number];

/** What the hub itself plays, whatever the source. */
export interface HubMedia {
	playing(): boolean;
	/** Something is paused here that `media.play` can carry on with, by its kind at least. */
	paused(): boolean;
	muted(): boolean;
}

/** Connect the hub's media sources to each other and to the session the hub shows. */
export function connectMediaSession(s: MediaSources): HubMedia {
	const services = {
		video: s.video,
		cast: s.cast,
		hub: s.hubPlayer,
		web: s.web,
	};
	// One audible hub source at a time (ADR-022). The last to play keeps the commands that name
	// no player once it is paused, so a remote pause then play resumes it, not an older source.
	let lastPlayed: Source | undefined;
	for (const source of SOURCES)
		services[source].onPlaying = () => {
			lastPlayed = source;
			for (const other of SOURCES) {
				if (other === source) continue;
				services[other].pauseFor("other-source");
				// It was muted for what it played then.
				services[other].setMuted(false);
			}
		};
	// A playing video never goes away, and keeps the display on (design 4.7).
	s.idle.watching = () => s.web.watching() ?? s.video.watching();
	// Any media playing keeps the display on, and wakes it as it starts: a panel with no other
	// speaker plays through the display (design 4.7). The Photos slideshow is not media here. An
	// alarm keeps it on while it rings for the same reason: nobody would hear it otherwise.
	s.idle.playing = () =>
		s.alarmRinger.ringing() ||
		s.hubPlayer.playing() ||
		s.cast.playing() ||
		s.web.engagedNow() ||
		s.video.playing();
	// Checked after the change has settled, not inside the service's own update.
	for (const path of [
		"media.hubPlayer",
		"media.cast",
		"media.web",
		"media.video",
	])
		s.state.subscribe(path, () => {
			if (s.idle.playing()) void Promise.resolve().then(() => s.idle.check());
		});

	/**
	 * What plays: a web widget with sound first, and one that plays without sound only while no
	 * other source plays.
	 */
	const playing = (): Source | undefined => {
		if (s.web.active()) return "web";
		if (s.video.playing()) return "video";
		if (s.cast.playing()) return "cast";
		if (s.hubPlayer.playing()) return "hub";
		return s.web.engagedNow() ? "web" : undefined;
	};
	/** Loaded, so that it could play on. */
	const loaded: Record<Source, () => boolean> = {
		video: () => s.video.active(),
		cast: () => s.cast.active(),
		hub: () => s.hubPlayer.active(),
		web: () => s.web.current() !== undefined,
	};
	const plays: Record<Source, () => boolean> = {
		video: () => s.video.playing(),
		cast: () => s.cast.playing(),
		hub: () => s.hubPlayer.playing(),
		web: () => s.web.engagedNow(),
	};
	/** What it is, as someone would say; undefined for a picture. */
	const kindOf: Record<Source, () => PlayingKind | undefined> = {
		video: () => "video",
		cast: () => CAST_KINDS[s.cast.current()?.mediaClass ?? "image"],
		hub: () => s.hubPlayer.current()?.kind,
		web: () => s.web.playingKind(),
	};
	/** Of the paused sources that `counts` allows, the last one that played. */
	const paused = (counts: (source: Source) => boolean) =>
		[...(lastPlayed ? [lastPlayed] : []), ...SOURCES].find(
			(source) => loaded[source]() && counts(source),
		);
	// A paused source keeps the commands for `remoteResumeMin`, unless it is cleared from Now
	// playing. A video is on screen in front of people, so it always does.
	const fresh = (source: Source) =>
		source === "video" ||
		!s.nowPlayingClear.isStale(
			source,
			s.settings.get().remoteResumeMin * 60_000,
		);
	/** Not taken out of Now playing. A video is on screen for as long as it is there. */
	const kept = (source: Source) =>
		source === "video" || !s.nowPlayingClear.isCleared(source);
	/** For "carry on with my book": the one of that kind, however long ago it was paused. */
	const ofKind = (kind: PlayingKind): Source | undefined => {
		const now = playing();
		return now && kindOf[now]() === kind
			? now
			: paused((source) => kindOf[source]() === kind && kept(source));
	};
	/** The source a command that names no player acts on: what plays, else the last one paused. */
	const sourceFor = (commandId?: string): Source | undefined => {
		const now = playing();
		if (now) return now;
		// A video that ended or failed is still on screen: it can be closed, or left for the one
		// beside it.
		if (
			lastPlayed === "video" &&
			s.video.onScreen() &&
			(commandId === "media.stop" || stepOf(commandId))
		)
			return "video";
		const last = paused(fresh);
		if (last && last !== "web") return last;
		// A cast that ended can be played again, unless a page was paused since.
		if (
			commandId === "media.play" &&
			!(last && lastPlayed === "web") &&
			!s.hubPlayer.active() &&
			s.cast.current() &&
			fresh("cast")
		)
			return "cast";
		return last;
	};

	s.mediaControl.hubPlayer = (commandId, args) =>
		s.hubPlayer.userCommand(commandId, args);
	s.mediaControl.session = async (commandId, args) => {
		const step = stepOf(commandId);
		const kind = args.kind as PlayingKind | undefined;
		const source = kind ? ofKind(kind) : sourceFor(commandId);
		// It plays already: starting it again could move it.
		if (kind && source && plays[source]()) return true;
		switch (source) {
			case "web":
				return s.web.handleMediaCommand(commandId, args);
			case "video":
				return s.video.handleMediaCommand(commandId, args);
			case "cast":
				if (!step) return s.cast.handleMediaCommand(commandId, args);
				// From another player's queue, which plays on every speaker of its group (ADR-021).
				if (!(await s.mediaControl.skipCastQueue(step))) s.cast.skip(step);
				return true;
			case "hub":
				await (step
					? s.hubPlayer.skip(step)
					: s.hubPlayer.command(commandId, args));
				return true;
			case undefined:
				return false;
		}
	};
	s.mediaControl.mute = (muted) => {
		if (!muted) {
			for (const source of SOURCES) services[source].setMuted(false);
			return true;
		}
		const source = sourceFor();
		if (source) services[source].setMuted(true);
		return source !== undefined;
	};

	const session = () => {
		// As for commands, but what is paused shows until it is cleared, and a paused page does not.
		const source =
			playing() ??
			paused(
				(x) =>
					x === "video" || (x !== "web" && !s.nowPlayingClear.isCleared(x)),
			);
		const title = {
			video: s.video.current()?.title,
			cast: s.cast.current()?.title,
			hub: s.hubPlayer.current()?.title,
			web: s.web.nowPlaying()?.title,
		};
		s.state.set(
			"media.session",
			source
				? { active: true, source, title: title[source] ?? null }
				: { active: false },
		);
	};
	s.state.subscribe("media.cleared", session, { immediate: false });
	s.state.subscribe("media.cast", session, { immediate: false });
	s.state.subscribe("media.hubPlayer", session, { immediate: false });
	s.state.subscribe("media.video", session, { immediate: false });
	s.state.subscribe("widgets.webStatus", session, { immediate: false });
	session();
	return {
		playing: () => playing() !== undefined,
		paused: () => SOURCES.some((x) => loaded[x]() && !plays[x]() && kept(x)),
		muted: () => SOURCES.some((x) => services[x].muted()),
	};
}

const CAST_KINDS: Record<CastMediaClass, PlayingKind | undefined> = {
	audio: "music",
	video: "video",
	image: undefined,
};

/** Which way a command skips: 1 to the next, -1 to the previous, 0 when it does not. */
function stepOf(commandId: string | undefined): 1 | -1 | 0 {
	return commandId === "media.next"
		? 1
		: commandId === "media.previous"
			? -1
			: 0;
}
