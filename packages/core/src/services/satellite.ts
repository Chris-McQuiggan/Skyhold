/**
 * The hub's own voice satellite (ADR-048): a microphone and a voice in the room for whatever assistant
 * Home Assistant has. The shell connects to it and to its sound, and says here what it does; this
 * decides what the hub makes of that.
 *
 * State: `presence.satellite`, null without one. What it does and what was heard and said go to the
 * assistant's own state (`assistant.ts`), as those of a voice plugin do.
 *
 * - The microphone switched off on the panel stays off, whatever the satellite or Home Assistant say,
 *   and over a restart: the hub itself stops passing on what it hears.
 * - A touch starts a request, or ends the one going on.
 * - After a reply the satellite may listen again, so that people can go on. The hub ends that when
 *   nobody begins to speak, and at once while it plays something itself, unless a question was asked:
 *   what plays stays low for the answer. An assistant's plugin may say how long to wait, which it does
 *   not for a question: that gets longer. The hub never cuts off someone who is speaking, or ends it
 *   when it cannot tell.
 * - The satellite rings its own timers. Where the hub shows the same ones, only the hub is heard, and
 *   "stop" said to the satellite, or a touch on the panel, ends both.
 *
 * `satellite.*` are for the panel only.
 */
import type { AssistantState } from "@skyhold/sdk";
import type { Clock } from "../clock";
import { CommandError, type CommandRegistry } from "../commands/registry";
import type { StateTree } from "../state";
import type { OwnSatellite } from "./assistant";

/** What the satellite does now, as the shell sees it. */
export interface SatelliteReport {
	/** It runs, and Home Assistant is connected to it. */
	ready: boolean;
	/** Its own microphone switch, which Home Assistant has too, is off. */
	muted: boolean;
	state: AssistantState;
	/** It listens again after a reply, without being woken. */
	again?: boolean;
	/** While it does: whether someone has begun to speak. Absent when that cannot be told. */
	speech?: boolean;
	/** What was heard and what is said in this exchange. */
	heard?: string;
	said?: string;
	/** It rings for a timer of its own. */
	ringing: boolean;
}

/** What the hub asks of it. Each is safe to ask at any time. */
export interface SatelliteLink {
	listen(): void;
	/** End what is going on: the request, or the reply. */
	stop(): void;
	/** Stop ringing. */
	hush(): void;
	/** Its own microphone switch. */
	mute(muted: boolean): void;
	/** The settings, or what the hub passes on, have changed. */
	apply(settings: SatelliteSettings): void;
}

export interface SatelliteSettings {
	/** The microphone to use, by its name in the sound service, or null for the usual one. */
	microphone: string | null;
	/** Take what the hub plays out of what it hears. */
	echoCancel: boolean;
	/** The microphone was switched off on the panel. */
	muted: boolean;
}

export const DEFAULT_SATELLITE_SETTINGS: SatelliteSettings = {
	microphone: null,
	echoCancel: true,
	muted: false,
};

export interface SatelliteView {
	/** It can be used now. */
	ready: boolean;
	/** The microphone is on. */
	microphone: boolean;
}

/** How long to wait for someone to go on after a reply. */
const GO_ON_MS = 5_000;
/** How long for someone to begin to answer a question. */
const ANSWER_MS = 10_000;
/** The longest that an assistant may have it wait. Home Assistant ends it sooner. */
const MAX_WAIT_MS = 60_000;

export interface SatelliteSources {
	state: StateTree;
	clock: Clock;
	/** What it does, for the assistant's state; null without one. */
	follow(satellite: OwnSatellite | null): void;
	/** Whether the hub plays something itself. */
	playing(): boolean;
	/** The satellite's voice is not to be heard now. */
	hush(hushed: boolean): void;
	wake(): void;
	dismiss(timerId: string): void;
}

export class SatelliteService {
	private report: SatelliteReport | null = null;
	private link: SatelliteLink | null = null;
	private settings: SatelliteSettings = DEFAULT_SATELLITE_SETTINGS;
	private wait: unknown = undefined;
	/** How long the assistant says to wait after the reply it gives now. */
	private told: number | undefined;
	/** The hub has timers that finished and that nobody has dismissed. */
	private rang = false;
	private onChange: (settings: SatelliteSettings) => void = () => {};
	private readonly unsubscribe: () => void;

	constructor(private readonly s: SatelliteSources) {
		s.state.set("presence.satellite", null);
		this.unsubscribe = s.state.subscribe("timers.items", () => this.rings());
	}

	/** The shell has a connection for a satellite that is installed here, or no longer. */
	attach(link: SatelliteLink | null): void {
		this.link = link;
		if (link) {
			link.apply(this.settings);
			this.tell({ ready: false, muted: false, state: "idle", ringing: false });
		} else this.tell(null);
	}

	/** What the satellite does now. */
	tell(report: SatelliteReport | null): void {
		const before = this.report;
		this.report = this.link ? report : null;
		const now = this.report;
		this.publish();
		this.s.follow(
			now && {
				state: now.ready ? now.state : "idle",
				...(now.heard ? { heard: now.heard } : {}),
				...(now.said ? { said: now.said } : {}),
				...(now.ready ? {} : { lost: true }),
			},
		);
		if (now?.ready && !now.muted && this.settings.muted) {
			// Told once for each time it says that it is on.
			if (!before?.ready || before.muted) this.link?.mute(true);
		}
		if (now && now.state !== "idle" && before?.state === "idle") this.s.wake();
		this.goOn(before, now);
		this.rings();
	}

	/** The assistant's plugin says how long to wait for someone to go on after this reply. */
	waitFor(ms: unknown): void {
		if (typeof ms !== "number" || !(ms > 0)) return;
		this.told = Math.min(ms, MAX_WAIT_MS);
	}

	/** Someone said "stop" to it while it rang. */
	stopped(): void {
		for (const id of this.finished()) this.s.dismiss(id);
	}

	getSettings(): SatelliteSettings {
		return { ...this.settings };
	}

	configure(patch: Partial<SatelliteSettings>): void {
		this.settings = { ...this.settings, ...patch };
		this.onChange(this.settings);
		this.link?.apply(this.settings);
		this.publish();
	}

	restore(doc: Partial<SatelliteSettings>): void {
		this.settings = {
			microphone: typeof doc.microphone === "string" ? doc.microphone : null,
			echoCancel: doc.echoCancel !== false,
			muted: doc.muted === true,
		};
	}

	setPersistence(onChange: (settings: SatelliteSettings) => void): void {
		this.onChange = onChange;
	}

	registerCommands(registry: CommandRegistry): void {
		const none = {
			type: "object",
			additionalProperties: false,
			properties: {},
		} as const;
		registry.register<Record<string, never>, void>({
			commandId: "satellite.listen",
			exposure: ["ui"],
			args: none,
			handler: () => {
				const link = this.usable();
				if (!this.view()?.microphone)
					throw new CommandError("microphone-off", "The microphone is off");
				link.listen();
			},
		});
		registry.register<Record<string, never>, void>({
			commandId: "satellite.stop",
			exposure: ["ui"],
			args: none,
			handler: () => this.usable().stop(),
		});
		registry.register<{ on: boolean }, void>({
			commandId: "satellite.microphone",
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["on"],
				properties: { on: { type: "boolean" } },
			},
			handler: ({ on }) => {
				if (!this.link)
					throw new CommandError("unavailable", "There is no voice satellite");
				this.configure({ muted: !on });
				this.link.mute(!on);
			},
		});
	}

	dispose(): void {
		this.unsubscribe();
		this.s.clock.clearTimeout(this.wait);
	}

	private usable(): SatelliteLink {
		if (!this.link || !this.report?.ready)
			throw new CommandError(
				"unavailable",
				"The voice satellite cannot be used now",
			);
		return this.link;
	}

	private view(): SatelliteView | null {
		return (
			this.report && {
				ready: this.report.ready,
				microphone: !this.settings.muted && !this.report.muted,
			}
		);
	}

	private publish(): void {
		const view = this.view();
		if (
			JSON.stringify(view) !==
			JSON.stringify(this.s.state.get("presence.satellite"))
		)
			this.s.state.set("presence.satellite", view);
	}

	/** End a wait after a reply that nobody uses. */
	private goOn(
		before: SatelliteReport | null,
		now: SatelliteReport | null,
	): void {
		const waits =
			!!now?.ready &&
			now.state === "listening" &&
			now.again === true &&
			now.speech === false;
		// What was said of an earlier reply is not for this one.
		if (
			now?.state !== before?.state &&
			(now?.state === "idle" || (now?.state === "listening" && !now.again))
		)
			this.told = undefined;
		if (!waits) {
			this.s.clock.clearTimeout(this.wait);
			this.wait = undefined;
			return;
		}
		if (this.wait !== undefined) return;
		const asked =
			this.told === undefined &&
			/[?？]["”»')\]]*\s*$/u.test(before?.said ?? now.said ?? "");
		const ms = asked
			? ANSWER_MS
			: this.s.playing()
				? 0
				: (this.told ?? GO_ON_MS);
		this.wait = this.s.clock.setTimeout(() => this.link?.stop(), ms);
	}

	private finished(): string[] {
		return Object.values(this.s.state.get("timers.items") ?? {}).flatMap((t) =>
			t.state === "finished" ? [t.id] : [],
		);
	}

	/** Only one of the hub and the satellite is heard ringing, and both end together. */
	private rings(): void {
		const hub = this.finished().length > 0;
		const own = this.report?.ringing === true;
		if (this.rang && !hub && own) this.link?.hush();
		this.rang = hub;
		this.s.hush(own && hub && this.report?.state === "idle");
	}
}
