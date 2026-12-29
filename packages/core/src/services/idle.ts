/**
 * Presence-aware return to the ambient view, and display dimming and sleep (design 4.7).
 *
 * - With no widget holding the view, return to the ambient view after `returnAfterMs` without
 *   touch. Opening an app, going to one that is open, or applying a layout, from any channel,
 *   starts the period again, so an app opened over MQTT long after the last touch stays for the
 *   full period.
 * - While a widget holds: with a presence provider, stay while presence continues and return
 *   after `holdReturnAfterMs` with neither touch nor presence; without one, hold for at most
 *   `holdLimitMs` since the last touch.
 * - While a video plays on screen (`watching`: a web widget's or the Watch widget's), the view
 *   never returns and the display neither dims nor turns off; one these rules dimmed or turned
 *   off wakes. Once it stops, the periods count from then. A display
 *   turned off by a command stays off.
 * - After an automatic return, the Resume chip is offered for `resumeForMs`.
 * - Display power, whether or not a widget holds: after a period without activity the display
 *   dims and then turns off, and activity wakes it. The administrator chooses what counts as
 *   activity (`activity`: presence, touch or both) and the periods, in config.jsonc. The display
 *   turns off after `presenceSleepAfterMs` when presence counts and a presence provider is
 *   available, otherwise after `sleepAfterMs` when touch counts. With no counted source available
 *   (presence only, and no provider or a stale one) it neither dims nor turns off, and wakes if it
 *   had: nothing could wake it again.
 * - A touch on a dimmed or sleeping display always wakes it, and so does `display.wake` from any
 *   channel; either starts the period again, whatever counts as activity.
 *
 * Touch activity is reported by the UI with the UI-only `presence.activity` command. Presence
 * is read from `presence.occupied`, written by the presence capability consumer; it is undefined
 * when no provider is available or its data is stale.
 */

import type { Clock } from "../clock";
import type { CommandRegistry } from "../commands/registry";
import type { EventBus } from "../events";
import type { StateTree } from "../state";
import type { WidgetService } from "../widgets/service";
import type { DisplayService } from "./display";

/** What keeps the display on and wakes it (display power, design 4.7). */
export type ActivitySource = "presence" | "touch";

export interface IdlePolicy {
	returnAfterMs: number;
	holdReturnAfterMs: number;
	holdLimitMs: number;
	resumeForMs: number;
	/** Turn the display off after this long without touch; null never. */
	sleepAfterMs: number | null;
	/** Turn the display off after this long without activity when presence counts; null never. */
	presenceSleepAfterMs: number | null;
	/** What counts as activity for dimming and display power. Presence also keeps holds. */
	activity: readonly ActivitySource[];
	/**
	 * Dim after this long without activity; null never. `auto`: a minute before the display turns
	 * off (at the earliest half way), or after 10 minutes when it never turns off.
	 */
	dimAfterMs: number | null | "auto";
	/** Brightness while dimmed, percent. */
	dimBrightnessPct: number;
	/**
	 * How long after the display turns on touches are still ignored, because a panel lights up
	 * after its touch controller answers; 0 for none. The renderer applies it.
	 */
	wakeGuardMs: number;
	/** How often the rules are evaluated. */
	checkEveryMs: number;
}

export const DEFAULT_IDLE_POLICY: IdlePolicy = {
	returnAfterMs: 2 * 60_000,
	holdReturnAfterMs: 5 * 60_000,
	holdLimitMs: 30 * 60_000,
	resumeForMs: 30 * 60_000,
	sleepAfterMs: 20 * 60_000,
	presenceSleepAfterMs: 5 * 60_000,
	activity: ["presence", "touch"],
	dimAfterMs: "auto",
	dimBrightnessPct: 30,
	wakeGuardMs: 2_500,
	checkEveryMs: 5_000,
};

/** The dimming and display-off periods a policy gives, with or without presence. */
export function displayTimings(
	policy: IdlePolicy,
	presenceAvailable: boolean,
): { dimAfterMs: number | null; offAfterMs: number | null } {
	const presence = policy.activity.includes("presence") && presenceAvailable;
	const touch = policy.activity.includes("touch");
	if (!presence && !touch) return { dimAfterMs: null, offAfterMs: null };
	const offAfterMs = presence
		? policy.presenceSleepAfterMs
		: policy.sleepAfterMs;
	const dimAfterMs =
		policy.dimAfterMs !== "auto"
			? policy.dimAfterMs
			: offAfterMs === null
				? 10 * 60_000
				: Math.max(offAfterMs / 2, offAfterMs - 60_000);
	return { dimAfterMs, offAfterMs };
}

export type HoldReason = "presence" | "time-limit" | "playing";

export interface IdleState {
	lastTouchAt: number;
	lastPresenceAt: number | null;
	/** Why the view is being held open, for the status strip; null when not holding. */
	holding: { widgetId: string; reason: HoldReason } | null;
	dimmed: boolean;
	asleep: boolean;
	/** The display-off period in force, ms; null when the display does not turn off. */
	offAfterMs: number | null;
	/** How long touches are ignored after the display turns on, ms (`IdlePolicy.wakeGuardMs`). */
	wakeGuardMs: number;
}

export class IdleService {
	private lastTouchAt: number;
	private lastPresenceAt: number | null = null;
	/** The last wake by touch, presence or command: always activity. */
	private lastWakeAt: number;
	private dimmedFrom: number | null = null;
	private asleep = false;
	/** The display was turned off by these rules, not by a command. */
	private sleptByIdle = false;
	private offAfterMs: number | null = null;
	private timer: unknown = null;
	private holding: IdleState["holding"] = null;
	private policy: IdlePolicy;
	/** When a video last played on screen; the periods count from its end. */
	private lastWatchingAt = 0;
	/**
	 * When an app last opened or a layout was applied, from any channel. An open over MQTT has
	 * had no touch yet, so the return period counts from the open, not from the last touch.
	 */
	private lastOpenAt = 0;
	/** The widget playing a video on screen, if any; set by the core. */
	watching: () => string | null = () => null;
	/**
	 * Media plays on the hub, in front or not (the hub player, a cast, a web app, native video),
	 * or an alarm rings; set by the core. The display stays on while it plays, since a panel's audio may go with it.
	 * It does not hold the view.
	 */
	playing: () => boolean = () => false;
	/** When media last played; the display-off period counts from its end. */
	private lastPlayingAt = 0;
	private wasPlaying = false;

	constructor(
		private readonly state: StateTree,
		private readonly clock: Clock,
		private readonly widgets: WidgetService,
		private readonly display: DisplayService,
		events: EventBus,
		policy: IdlePolicy = DEFAULT_IDLE_POLICY,
	) {
		this.policy = policy;
		this.lastTouchAt = clock.now();
		this.lastWakeAt = clock.now();
		// An explicit wake (for example by an automation over MQTT) counts as activity, so the
		// display does not go straight back to sleep.
		events.on("display.woke", () => {
			this.lastWakeAt = this.clock.now();
		});
		const opened = () => {
			this.lastOpenAt = this.clock.now();
		};
		events.on("widget.opened", opened);
		events.on("widget.focused", opened);
		events.on("layout.applied", opened);
		state.subscribe("presence.occupied", (occupied) => {
			if (occupied !== true || !this.policy.activity.includes("presence"))
				return;
			this.lastPresenceAt = this.clock.now();
			void this.wake();
		});
		this.publish();
	}

	/**
	 * Change the policy while running (the administrator saved config.jsonc). A dimmed or sleeping
	 * display wakes, and the new periods start now.
	 */
	async setPolicy(policy: IdlePolicy): Promise<void> {
		this.policy = policy;
		this.lastWakeAt = this.clock.now();
		await this.wake();
		await this.check();
	}

	registerCommands(registry: CommandRegistry): void {
		registry.register<Record<string, never>, void>({
			commandId: "presence.activity",
			// Reported by the UI on touch; not in the v1 table, so UI-only.
			exposure: ["ui"],
			args: { type: "object", additionalProperties: false, properties: {} },
			handler: () => this.touch(),
		});
	}

	start(): void {
		const loop = () => {
			void this.check();
			this.timer = this.clock.setTimeout(loop, this.policy.checkEveryMs);
		};
		this.timer = this.clock.setTimeout(loop, this.policy.checkEveryMs);
	}

	dispose(): void {
		this.clock.clearTimeout(this.timer);
	}

	async touch(): Promise<void> {
		this.lastTouchAt = this.clock.now();
		// A touch on a dimmed or sleeping display wakes it even when touch does not count.
		await this.wake();
		this.publish();
	}

	/** Evaluate the rules now (also called on a timer). */
	async check(): Promise<void> {
		const now = this.clock.now();
		// The display may have been woken or slept by a command since the last check.
		const off = this.display.current().power === "off";
		if (!off) this.sleptByIdle = false;
		this.asleep = off;
		this.widgets.expireResume();
		const presenceCounts = this.policy.activity.includes("presence");
		const touchCounts = this.policy.activity.includes("touch");
		const hasPresence =
			presenceCounts &&
			(this.state.get("plugins.providers")?.presence?.length ?? 0) > 0;
		const occupied = this.state.get("presence.occupied");
		const present = hasPresence && occupied === true;
		if (present) this.lastPresenceAt = now;
		const watching = this.watching();
		if (watching) this.lastWatchingAt = now;
		const playing = this.playing();
		const startedPlaying = playing && !this.wasPlaying;
		this.wasPlaying = playing;
		if (playing) this.lastPlayingAt = now;
		// The end of a video, and an open from any channel, count like a touch: the periods
		// start from there.
		const lastUse = Math.max(
			this.lastTouchAt,
			this.lastWatchingAt,
			this.lastOpenAt,
		);
		const lastActivity = hasPresence
			? Math.max(lastUse, this.lastPresenceAt ?? 0)
			: lastUse;
		const sinceTouch = now - lastUse;
		const holder = this.widgets.holdingWidget();

		this.holding = null;
		if (!this.widgets.isAmbient()) {
			let shouldReturn: boolean;
			if (watching) {
				// A playing video never goes away.
				shouldReturn = false;
				if (now - this.lastTouchAt >= this.policy.returnAfterMs)
					this.holding = { widgetId: watching, reason: "playing" };
			} else if (!holder)
				shouldReturn = sinceTouch >= this.policy.returnAfterMs;
			else if (hasPresence) {
				shouldReturn = now - lastActivity >= this.policy.holdReturnAfterMs;
				if (!shouldReturn && sinceTouch >= this.policy.returnAfterMs)
					this.holding = { widgetId: holder.id, reason: "presence" };
			} else {
				shouldReturn = sinceTouch >= this.policy.holdLimitMs;
				if (!shouldReturn && sinceTouch >= this.policy.returnAfterMs)
					this.holding = { widgetId: holder.id, reason: "time-limit" };
			}
			if (shouldReturn) {
				this.widgets.returnToAmbient(this.policy.resumeForMs);
				this.holding = null;
			}
		}

		// Display power: a stale provider (occupied undefined) is no presence information at all.
		const presenceAvailable = hasPresence && occupied !== undefined;
		const { dimAfterMs, offAfterMs } = displayTimings(
			this.policy,
			presenceAvailable,
		);
		this.offAfterMs = offAfterMs;
		const idleFor =
			now -
			Math.max(
				this.lastWakeAt,
				this.lastWatchingAt,
				touchCounts ? this.lastTouchAt : 0,
				presenceAvailable ? (this.lastPresenceAt ?? 0) : 0,
			);
		if (watching) {
			// Nothing dims or turns off under a playing video; what these rules did is undone. A
			// display turned off by a command stays off.
			if (this.sleptByIdle || (!this.asleep && this.dimmedFrom !== null))
				await this.wake();
		} else if (startedPlaying && this.asleep) {
			// Media starting wakes the display, even one turned off by a command: without it a
			// panel's audio may have nowhere to play. A later command to turn it off is obeyed.
			await this.wake();
		} else if (playing && this.sleptByIdle) {
			await this.wake();
		} else if (
			!this.asleep &&
			offAfterMs !== null &&
			idleFor >= offAfterMs &&
			now - this.lastPlayingAt < offAfterMs
		) {
			// Media played within the period: the display stays on, dimmed if it is due.
			if (
				this.dimmedFrom === null &&
				dimAfterMs !== null &&
				idleFor >= dimAfterMs
			) {
				this.dimmedFrom = this.display.current().brightness;
				await this.display.setBrightness(
					Math.min(this.dimmedFrom, this.policy.dimBrightnessPct),
				);
			}
		} else if (this.sleptByIdle && offAfterMs === null) {
			// Nothing counted could wake it any more (or the administrator turned this off).
			await this.wake();
		} else if (!this.asleep && offAfterMs !== null && idleFor >= offAfterMs) {
			this.asleep = true;
			this.sleptByIdle = true;
			await this.display.setPower(false);
		} else if (
			!this.asleep &&
			this.dimmedFrom !== null &&
			dimAfterMs === null
		) {
			await this.wake();
		} else if (
			!this.asleep &&
			this.dimmedFrom === null &&
			dimAfterMs !== null &&
			idleFor >= dimAfterMs
		) {
			this.dimmedFrom = this.display.current().brightness;
			await this.display.setBrightness(
				Math.min(this.dimmedFrom, this.policy.dimBrightnessPct),
			);
		}
		this.publish();
	}

	private async wake(): Promise<void> {
		if (this.asleep) {
			this.asleep = false;
			this.sleptByIdle = false;
			await this.display.setPower(true);
		}
		if (this.dimmedFrom !== null) {
			const restore = this.dimmedFrom;
			this.dimmedFrom = null;
			this.lastWakeAt = this.clock.now();
			await this.display.setBrightness(restore);
		}
	}

	private publish(): void {
		const s: IdleState = {
			lastTouchAt: this.lastTouchAt,
			lastPresenceAt: this.lastPresenceAt,
			holding: this.holding,
			dimmed: this.dimmedFrom !== null,
			asleep: this.asleep,
			offAfterMs: this.offAfterMs,
			wakeGuardMs: this.policy.wakeGuardMs,
		};
		this.state.set("presence.idle", s);
	}
}
