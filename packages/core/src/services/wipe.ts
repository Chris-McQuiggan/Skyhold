/**
 * Wipe mode (design 7.3): a top-most overlay ignores all touch for a countdown (default 60 s) so
 * the panel can be cleaned. The renderer draws it from `display.wipe` and ends it only with a
 * two-finger hold on its control, which a cloth cannot do, or `+30 s` extends it. Alarms and
 * interrupts end wipe mode; other notifications wait until it ends.
 */
import type { Clock } from "../clock";
import { CommandError, type CommandRegistry } from "../commands/registry";
import type { EventBus } from "../events";
import type { DisplayService } from "./display";
import type { NotificationService } from "./notifications";

export const WIPE_DEFAULT_S = 60;
export const WIPE_MAX_S = 10 * 60;
export const WIPE_EXTEND_S = 30;

export class WipeService {
	private wipe: { startedAt: number; until: number } | null = null;
	private timer: unknown = null;

	constructor(
		private readonly clock: Clock,
		private readonly events: EventBus,
		private readonly display: DisplayService,
		private readonly notifications: NotificationService,
	) {
		this.events.on("notification.raised", (e) => {
			const urgency = (e.data as { urgency?: string }).urgency;
			if (urgency === "alarm" || urgency === "interrupt")
				this.end("notification");
		});
	}

	get active(): boolean {
		return this.wipe !== null;
	}

	start(seconds = WIPE_DEFAULT_S): void {
		const now = this.clock.now();
		this.set({ startedAt: now, until: now + seconds * 1000 });
		this.notifications.setHeld(true);
		this.events.emit("wipe.started", { until: this.wipe!.until });
	}

	extend(seconds = WIPE_EXTEND_S): void {
		if (!this.wipe) throw new CommandError("not-wiping", "Wipe mode is not on");
		const until = Math.min(
			this.wipe.until + seconds * 1000,
			this.clock.now() + WIPE_MAX_S * 1000,
		);
		this.set({ ...this.wipe, until });
	}

	end(reason: "finished" | "timeout" | "notification" = "finished"): void {
		if (!this.wipe) return;
		this.clock.clearTimeout(this.timer);
		this.timer = null;
		this.wipe = null;
		this.display.setWipe(null);
		this.notifications.setHeld(false);
		this.events.emit("wipe.ended", { reason });
	}

	dispose(): void {
		this.clock.clearTimeout(this.timer);
	}

	private set(wipe: { startedAt: number; until: number }): void {
		this.wipe = wipe;
		this.clock.clearTimeout(this.timer);
		this.timer = this.clock.setTimeout(
			() => this.end("timeout"),
			Math.max(0, wipe.until - this.clock.now()),
		);
		this.display.setWipe(wipe);
	}

	registerCommands(registry: CommandRegistry): void {
		registry.register<{ seconds?: number }, void>({
			commandId: "wipe.start",
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				properties: {
					seconds: { type: "integer", minimum: 10, maximum: WIPE_MAX_S },
				},
			},
			handler: ({ seconds }) => this.start(seconds),
		});
		registry.register<Record<string, never>, void>({
			commandId: "wipe.extend",
			exposure: ["ui"],
			args: { type: "object", additionalProperties: false, properties: {} },
			handler: () => this.extend(),
		});
		registry.register<Record<string, never>, void>({
			commandId: "wipe.end",
			exposure: ["ui"],
			args: { type: "object", additionalProperties: false, properties: {} },
			handler: () => this.end(),
		});
	}
}
