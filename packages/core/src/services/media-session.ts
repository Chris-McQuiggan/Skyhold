/**
 * The hub's media session (ADR-022, design 4.7): one audible source at a time, which source a
 * media command that names no player acts on, what keeps the display on, and the
 * `media.session` the panel and MQTT show.
 */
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

/** Connect the hub's media sources to each other and to the session the hub shows. */
export function connectMediaSession(s: MediaSources): void {
	// One audible hub source at a time (ADR-022). The last to play keeps the commands that name
	// no player once it is paused, so a remote pause then play resumes it, not an older source.
	let lastPlayed: "hub" | "cast" | "video" | "web" | undefined;
	s.hubPlayer.onPlaying = () => {
		lastPlayed = "hub";
		s.cast.pauseFor("other-source");
		s.video.pauseFor("other-source");
		s.web.pauseFor("other-source");
	};
	s.cast.onPlaying = () => {
		lastPlayed = "cast";
		s.hubPlayer.pause("other-source");
		s.video.pauseFor("other-source");
		s.web.pauseFor("other-source");
	};
	s.video.onPlaying = () => {
		lastPlayed = "video";
		s.hubPlayer.pause("other-source");
		s.cast.pauseFor("other-source");
		s.web.pauseFor("other-source");
	};
	s.web.onPlaying = () => {
		lastPlayed = "web";
		s.hubPlayer.pause("other-source");
		s.cast.pauseFor("other-source");
		s.video.pauseFor("other-source");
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
	s.mediaControl.hubPlayer = (commandId, args) =>
		s.hubPlayer.userCommand(commandId, args);
	// Without a player, media commands act on the hub's session: a web widget with sound, one
	// playing without sound while no other source plays, native video, a cast, else the hub
	// player. A paused source never takes them from a page that plays, nor once it has been
	// paused longer than `remoteResumeMin` or cleared from Now playing.
	const fresh = (source: "hub" | "cast" | "web") =>
		!s.nowPlayingClear.isStale(
			source,
			s.settings.get().remoteResumeMin * 60_000,
		);
	const webSession = () =>
		s.web.active() ||
		(s.web.engagedNow() &&
			!s.video.playing() &&
			!s.cast.playing() &&
			!s.hubPlayer.playing());
	s.mediaControl.session = async (commandId, args) => {
		if (webSession()) return s.web.handleMediaCommand(commandId, args);
		// A page paused last, with nothing else playing, before an older paused source.
		if (
			lastPlayed === "web" &&
			!s.video.playing() &&
			!s.cast.playing() &&
			!s.hubPlayer.playing() &&
			fresh("web") &&
			s.web.handleMediaCommand(commandId, args)
		)
			return true;
		if (s.video.active()) return s.video.handleMediaCommand(commandId, args);
		if (
			(s.cast.active() || (!s.hubPlayer.active() && s.cast.current())) &&
			(s.cast.playing() || fresh("cast"))
		)
			return s.cast.handleMediaCommand(commandId, args);
		if (s.hubPlayer.active() && (s.hubPlayer.playing() || fresh("hub"))) {
			await s.hubPlayer.command(commandId, args);
			return true;
		}
		// A web widget the core or Now playing paused, playing in the background or not.
		return fresh("web") && s.web.handleMediaCommand(commandId, args);
	};
	const session = () => {
		const cast = s.cast.current();
		const video = s.video.current();
		const web = s.web.nowPlaying();
		s.state.set(
			"media.session",
			web && webSession()
				? { active: true, source: "web", title: web.title }
				: video && s.video.active()
					? {
							active: true,
							source: "video",
							title: video.title,
						}
					: cast &&
						  cast.desired !== "stopped" &&
						  !s.nowPlayingClear.isCleared("cast")
						? {
								active: true,
								source: "cast",
								title: cast.title ?? null,
							}
						: s.hubPlayer.active() && !s.nowPlayingClear.isCleared("hub")
							? {
									active: true,
									source: "hub",
									title: s.hubPlayer.current()?.title ?? null,
								}
							: { active: false },
		);
	};
	s.state.subscribe("media.cleared", session, { immediate: false });
	s.state.subscribe("media.cast", session, { immediate: false });
	s.state.subscribe("media.hubPlayer", session, { immediate: false });
	s.state.subscribe("media.video", session, { immediate: false });
	s.state.subscribe("widgets.webStatus", session, { immediate: false });
	session();
}
