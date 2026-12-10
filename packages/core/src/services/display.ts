/**
 * Display power and brightness (design 4.7). Requests route through the first available of:
 * a `display.control` provider, the platform adapter, then software dimming, which always
 * works. State is published at `display`.
 */

import type { CommandRegistry } from "../commands/registry";
import type { EventBus } from "../events";
import type { Logger } from "../log";
import type { PlatformAdapter } from "../platform";
import type { StateTree } from "../state";

export type DisplayPath = "provider" | "platform" | "software";

export interface DisplayState {
	power: "on" | "off";
	brightness: number;
	/** Which control path handled the last request. */
	path: DisplayPath;
	/** Software overlay darkness, 0 (none) to 1 (black). The renderer draws it. */
	softwareDim: number;
	/** Wipe mode (design 7.3): input is ignored until `until`, epoch ms. */
	wipe?: { startedAt: number; until: number } | null;
}

export class DisplayService {
	private latest: DisplayState = {
		power: "on",
		brightness: 100,
		path: "software",
		softwareDim: 0,
	};

	constructor(
		private readonly state: StateTree,
		private readonly events: EventBus,
		private readonly platform: PlatformAdapter,
		private readonly log: Logger,
	) {
		this.publish();
	}

	registerCommands(registry: CommandRegistry): void {
		const none = {
			type: "object",
			additionalProperties: false,
			properties: {},
		} as const;
		registry.register({
			commandId: "display.wake",
			exposure: ["ui", "mqtt"],
			args: none,
			handler: () => this.setPower(true),
		});
		registry.register({
			commandId: "display.sleep",
			exposure: ["ui", "mqtt"],
			args: none,
			handler: () => this.setPower(false),
		});
		registry.register<{ pct: number }, DisplayState>({
			commandId: "display.brightness",
			exposure: ["ui", "mqtt"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["pct"],
				properties: { pct: { type: "number", minimum: 0, maximum: 100 } },
			},
			handler: ({ pct }) => this.setBrightness(pct),
		});
	}

	current(): DisplayState {
		return this.latest;
	}

	async setPower(on: boolean): Promise<DisplayState> {
		const started = performance.now();
		const path = await this.attempt(() => this.platform.display.setPower(on));
		// Logged so a stall or a compositor error can be matched to a power change
		// (qualification check 12.6).
		this.log.info(on ? "Display turned on" : "Display turned off", {
			path,
			ms: Math.round(performance.now() - started),
		});
		this.latest = {
			...this.latest,
			power: on ? "on" : "off",
			path,
			softwareDim:
				path === "software"
					? on
						? this.dimFor(this.latest.brightness)
						: 1
					: 0,
		};
		this.publish();
		this.events.emit(on ? "display.woke" : "display.slept", { path });
		return this.latest;
	}

	async setBrightness(pct: number): Promise<DisplayState> {
		const brightness = Math.round(pct);
		const path = await this.attempt(() =>
			this.platform.display.setBrightness(brightness),
		);
		this.latest = {
			...this.latest,
			brightness,
			path,
			softwareDim:
				path === "software" && this.latest.power === "on"
					? this.dimFor(brightness)
					: this.latest.softwareDim,
		};
		this.publish();
		return this.latest;
	}

	/** Software dimming never goes fully black for a brightness above zero. */
	private dimFor(brightness: number): number {
		return Math.round((1 - brightness / 100) * 0.85 * 100) / 100;
	}

	private async attempt(fn: () => Promise<void>): Promise<DisplayPath> {
		try {
			await fn();
			return "platform";
		} catch (error) {
			this.log.debug(
				"Platform display control unavailable; using software dimming",
				{ error },
			);
			return "software";
		}
	}

	/** Wipe mode is drawn by the renderer over everything; set by the wipe service. */
	setWipe(wipe: { startedAt: number; until: number } | null): void {
		this.latest = { ...this.latest, wipe };
		this.publish();
	}

	private publish(): void {
		this.state.set("display", this.latest);
	}
}
