/**
 * The hub's own voice satellite (ADR-048), as the shell runs it: while one is installed, the hub is
 * joined to its sound and its interface, and the core is told what it does. Installing, updating and
 * removing it go to the root helper, for the admin remote only.
 */
import { existsSync } from "node:fs";
import {
	CommandError,
	message,
	type Core,
	type HealthMessage,
	type Loudness,
	type SatelliteReport,
} from "@skyhold/core";
import type { SatelliteStatus } from "@skyhold/system/protocol";
import type { SatelliteChange, SatelliteInfo } from "../admin/contract";
import { HelperCallError, type HelperClient } from "../system/helper-client";
import { satelliteInterface, type SatelliteInterface } from "./interface";
import { isNewer, latestRelease, TESTED_RELEASE } from "./releases";
import { isMicrophone, satelliteSound, type SatelliteSound } from "./sound";

/** The satellite's sound service, and the hub's way to its interface (packaging/satellite). */
export const SATELLITE_SOUND = "/run/skyhold-satellite/hub/sound";
export const SATELLITE_PANEL = "/run/skyhold-satellite-panel.sock";

const DAY_MS = 24 * 60 * 60_000;
/** Debian's packages, the release and what it depends on, on a slow connection. */
const INSTALL_MS = 45 * 60_000;
/** It may take this long to start before anything is said to be wrong. */
const AWAY_MS = 60_000;

export interface SatelliteDeps {
	core: Core;
	helper: HelperClient;
	/** A folder of the hub's own for this run. */
	dir: string;
	soundPath?: string;
	panelPath?: string;
	connect?: typeof satelliteInterface;
	sound?: typeof satelliteSound;
	fetch?: typeof fetch;
	now?: () => number;
}

export interface HubSatellite {
	start(): Promise<void>;
	read(): Promise<SatelliteInfo>;
	check(): Promise<SatelliteInfo>;
	/** Begins it, and answers at once: how it goes is in what `read` gives. */
	install(release: string, name?: string): Promise<SatelliteInfo>;
	change(change: SatelliteChange): Promise<SatelliteInfo>;
	key(): Promise<{ key: string }>;
	remove(): Promise<SatelliteInfo>;
	stop(): void;
}

export function hubSatellite(d: SatelliteDeps): HubSatellite {
	const { core, helper } = d;
	const now = d.now ?? Date.now;
	const log = core.log.child("satellite");
	let status: SatelliteStatus | null = null;
	let link: { face: SatelliteInterface; sound: SatelliteSound } | null = null;
	let offs: Array<() => void> = [];
	let working: SatelliteInfo["working"] = null;
	let problem: HealthMessage | null = null;
	let latest: string | null = null;
	let checkedAt: number | null = null;
	let daily: ReturnType<typeof setInterval> | undefined;
	let away: ReturnType<typeof setTimeout> | undefined;

	const refresh = async () => {
		status = await helper.call<SatelliteStatus>("satellite.status");
		if (status.release && !link) join();
		else if (!status.release && link) part();
	};

	/** Something is wrong only once it has been away for a while, and not while it is changed. */
	function here(is: boolean): void {
		clearTimeout(away);
		if (is) core.health.report("satellite", "adapter", "ok");
		else
			away = setTimeout(() => {
				if (!working)
					core.health.report("satellite", "adapter", "degraded", [
						message("problems.satellite.away"),
					]);
			}, AWAY_MS);
	}

	function join(): void {
		const sound = (d.sound ?? satelliteSound)({
			server: d.soundPath ?? SATELLITE_SOUND,
			dir: d.dir,
			log: (m) => log.warn(m),
		});
		let listening: (() => void) | null = null;
		/** Said once: it goes on trying. */
		let gone = true;
		const deaf = () => {
			listening?.();
			listening = null;
		};
		const report = (r: SatelliteReport) => {
			// Only while it waits for someone to go on is it of use whether they speak.
			const waits = r.state === "listening" && r.again === true;
			if (waits && !listening) {
				listening = sound.listenForSpeech({
					began: () => face.speech(true),
					ended: () => face.speech(undefined),
				});
				// Told apart from not being known: nobody has spoken so far.
				queueMicrotask(() => listening && face.speech(false));
			} else if (!waits) deaf();
			core.satellite.tell(r);
		};
		const face = (d.connect ?? satelliteInterface)(
			d.panelPath ?? SATELLITE_PANEL,
			{
				report,
				stopped: () => core.satellite.stopped(),
				connected: () => {
					gone = false;
					here(true);
					sound.rejoin();
				},
				lost: () => {
					if (!gone) here(false);
					gone = true;
				},
			},
			(m) => log.info(m),
		);
		link = { face, sound };
		here(false);
		core.satellite.attach({
			listen: () => face.listen(),
			stop: () => face.send("stop_pipeline"),
			hush: () => face.send("stop_timer_ringing"),
			mute: (muted) => face.mute(muted),
			apply: (settings) => sound.apply(settings),
		});
		offs = [
			core.state.subscribe("settings.loudness", (loudness) =>
				sound.volume((loudness as Loudness | undefined)?.assistant ?? 1),
			),
			deaf,
		];
		log.info("The hub has a voice satellite");
	}

	function part(): void {
		for (const off of offs) off();
		offs = [];
		link?.face.close();
		link?.sound.close();
		link = null;
		clearTimeout(away);
		core.health.clear("satellite");
		core.satellite.attach(null);
	}

	async function look(): Promise<void> {
		try {
			latest = await latestRelease(d.fetch);
			checkedAt = now();
		} catch (error) {
			log.warn("Could not look for a new release of the voice satellite", {
				error: (error as Error).message,
			});
			throw error;
		}
	}

	async function read(): Promise<SatelliteInfo> {
		await refresh();
		const view = core.state.get("presence.satellite");
		const { microphone, echoCancel } = core.satellite.getSettings();
		const s = status!;
		return {
			release: s.release,
			previous: s.previous,
			name: s.name,
			running: s.running,
			connected: view?.ready === true,
			microphoneOn: view?.microphone === true,
			working: working ?? (s.busy ? "changing" : null),
			problem,
			tested: TESTED_RELEASE,
			latest,
			newer: latest && s.release && isNewer(latest, s.release) ? latest : null,
			checkedAt,
			microphone,
			echoCancel,
			volume: core.audioOutput.current().volumes.assistant,
			microphones: link ? await link.sound.microphones().catch(() => []) : [],
		};
	}

	const idle = () => {
		if (working)
			throw new CommandError("busy", "The satellite is being changed");
	};

	return {
		start: async () => {
			try {
				await refresh();
			} catch (error) {
				log.warn("The voice satellite's state could not be read", {
					error: (error as Error).message,
				});
			}
			daily = setInterval(() => {
				if (status?.release) void look().catch(() => {});
			}, DAY_MS);
			daily.unref();
			if (status?.release) void look().catch(() => {});
		},
		read,
		check: async () => {
			await look();
			return read();
		},
		install: async (release, name) => {
			idle();
			// The panel comes first: an alarm is not disturbed.
			if (core.state.get("notifications.ringing"))
				throw new CommandError("alarm-ringing", "An alarm is ringing");
			working = "installing";
			problem = null;
			log.info("Installing the voice satellite", { release });
			void helper
				.call(
					"satellite.install",
					{ release, ...(name ? { name } : {}) },
					INSTALL_MS,
				)
				.then(
					() => log.info("The voice satellite is installed", { release }),
					(error: HelperCallError) => {
						problem = error.says ?? message("problems.satellite.installFailed");
						log.warn("The voice satellite could not be installed", {
							release,
							code: error.code,
							error: error.message,
						});
					},
				)
				.then(() => refresh())
				.catch(() => {})
				.finally(() => {
					working = null;
					if (link) here(core.state.get("presence.satellite")?.ready === true);
					// New packages may have touched the sound service.
					void core.audioOutput.refresh();
				});
			return read();
		},
		change: async ({ name, microphone, echoCancel, volume }) => {
			if (microphone && !isMicrophone(microphone))
				throw new CommandError("unknown-microphone", "No such microphone");
			if (name !== undefined) {
				idle();
				await helper.call("satellite.rename", { name }, 2 * 60_000);
			}
			if (microphone !== undefined || echoCancel !== undefined)
				core.satellite.configure({
					...(microphone !== undefined ? { microphone } : {}),
					...(echoCancel !== undefined ? { echoCancel } : {}),
				});
			if (volume !== undefined)
				core.audioOutput.setCategory("assistant", volume);
			return read();
		},
		key: () => helper.call<{ key: string }>("satellite.key"),
		remove: async () => {
			idle();
			working = "removing";
			problem = null;
			try {
				part();
				await helper.call("satellite.remove", {}, 5 * 60_000);
				log.info("The voice satellite was removed");
			} finally {
				working = null;
			}
			return read();
		},
		stop: () => {
			clearInterval(daily);
			if (link) part();
		},
	};
}

/** Whether this hub's helper can have one: one from before it cannot. */
export const canHaveSatellite = () =>
	existsSync("/usr/libexec/skyhold/skyhold-satellite-install");
