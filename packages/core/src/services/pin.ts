/**
 * Settings PIN (design 8): optional and off by default. When set, it gates settings, layout
 * editing and element settings: those commands fail with `pin-required` until the PIN is entered
 * on the device, which unlocks them for a few minutes. It is a gate, not a profile.
 *
 * Only a salted PBKDF2-SHA-256 hash is stored (WebCrypto, so it works in the shell and the
 * browser harness). Wrong entries back off: after 3, each try waits 30 s, doubling to 15 minutes.
 * Every PIN command is UI-only; a forgotten PIN is reset from the host machine (`reset()`, which
 * the shell calls for `SKYHOLD_RESET_PIN=1`), never over MQTT or from a plugin.
 */
import type { Clock } from "../clock";
import {
	CommandError,
	type CallContext,
	type CommandRegistry,
} from "../commands/registry";
import type { Logger } from "../log";
import type { StateTree } from "../state";

export interface PinDocument {
	salt: string;
	hash: string;
	iterations: number;
}

export interface PinState {
	set: boolean;
	/** Protected commands run until then (epoch ms); null when locked. */
	unlockedUntil: number | null;
	/** After repeated wrong entries, the next try is allowed at this time. */
	retryAt: number | null;
}

export const PIN_UNLOCK_MS = 5 * 60_000;
const ITERATIONS = 210_000;
const FREE_TRIES = 3;
const BACKOFF_MS = 30_000;
const BACKOFF_MAX_MS = 15 * 60_000;

/**
 * Commands the PIN gates. `layout.edit` only when entering edit mode; `audio.volume` for every
 * category but Media (ADR-036).
 */
const PROTECTED = new Set([
	"settings.update",
	"layout.edit",
	"photos.configure",
	"audio.volume",
	// Installing, skipping or rolling back a Skyhold version (ADR-026, ADR-045).
	"system.update",
	"system.skip-update",
	"system.rollback",
]);

const b64 = (bytes: ArrayBuffer | Uint8Array) =>
	btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function derive(
	pin: string,
	salt: Uint8Array,
	iterations: number,
): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(pin),
		"PBKDF2",
		false,
		["deriveBits"],
	);
	const bits = await crypto.subtle.deriveBits(
		{
			name: "PBKDF2",
			hash: "SHA-256",
			salt: salt as Uint8Array<ArrayBuffer>,
			iterations,
		},
		key,
		256,
	);
	return b64(bits);
}

/** Compare without stopping at the first difference. */
function same(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}

const PIN_ARG = { type: "string", pattern: "^[0-9]{4,8}$" } as const;

export class PinService {
	private doc: PinDocument | null = null;
	private unlockedUntil: number | null = null;
	private failures = 0;
	private retryAt: number | null = null;
	private onChange: ((doc: PinDocument | null) => void) | null = null;

	constructor(
		private readonly state: StateTree,
		private readonly clock: Clock,
		private readonly log: Logger,
	) {
		this.publish();
	}

	setPersistence(onChange: (doc: PinDocument | null) => void): void {
		this.onChange = onChange;
	}

	restore(doc: PinDocument): void {
		if (doc && typeof doc.hash === "string" && typeof doc.salt === "string")
			this.doc = { ...doc };
		this.publish();
	}

	get isSet(): boolean {
		return this.doc !== null;
	}

	unlocked(): boolean {
		return (
			!this.doc ||
			(this.unlockedUntil !== null && this.unlockedUntil > this.clock.now())
		);
	}

	/** From the host machine, or the admin remote (ADR-031): forget the PIN. */
	reset(by: "host" | "admin remote" = "host"): void {
		this.doc = null;
		this.unlockedUntil = null;
		this.failures = 0;
		this.retryAt = null;
		this.onChange?.(null);
		this.log.warn(`Settings PIN removed from the ${by}`);
		this.publish();
	}

	/** Admin remote only (ADR-031): set or replace the PIN without the current one. */
	async adminSet(pin: string): Promise<void> {
		if (!/^[0-9]{4,8}$/.test(pin))
			throw new CommandError("invalid-pin", "A PIN has 4 to 8 digits");
		await this.store(pin);
		this.unlockedUntil = null;
		this.failures = 0;
		this.retryAt = null;
		this.log.info("Settings PIN set from the admin remote");
		this.publish();
	}

	/** Admin remote only (ADR-031): end a wrong-entry backoff without changing the PIN. */
	clearLockout(): void {
		this.failures = 0;
		this.retryAt = null;
		this.publish();
	}

	/** For the admin remote: whether a PIN is set and whether entries are backing off. */
	adminStatus(): {
		set: boolean;
		lockedOutUntil: number | null;
		failures: number;
	} {
		const now = this.clock.now();
		return {
			set: this.doc !== null,
			lockedOutUntil:
				this.retryAt !== null && this.retryAt > now ? this.retryAt : null,
			failures: this.failures,
		};
	}

	/** The command guard: protected commands need the PIN while one is set. */
	guard = (commandId: string, args: unknown): void => {
		if (!PROTECTED.has(commandId) || !this.doc) return;
		if (
			commandId === "layout.edit" &&
			(args as { active?: boolean }).active !== true
		)
			return;
		if (
			commandId === "audio.volume" &&
			(args as { category?: string }).category === "media"
		)
			return;
		if (!this.unlocked())
			throw new CommandError("pin-required", "Enter the settings PIN first");
		// Using settings keeps them unlocked a little longer.
		this.unlockedUntil = this.clock.now() + PIN_UNLOCK_MS;
		this.publish();
	};

	private async check(pin: string): Promise<void> {
		if (!this.doc) return;
		const now = this.clock.now();
		if (this.retryAt !== null && this.retryAt > now)
			throw new CommandError(
				"locked-out",
				"Too many wrong entries; wait and try again",
			);
		const hash = await derive(pin, unb64(this.doc.salt), this.doc.iterations);
		if (same(hash, this.doc.hash)) {
			this.failures = 0;
			this.retryAt = null;
			return;
		}
		this.failures++;
		if (this.failures >= FREE_TRIES)
			this.retryAt =
				this.clock.now() +
				Math.min(
					BACKOFF_MAX_MS,
					BACKOFF_MS * 2 ** (this.failures - FREE_TRIES),
				);
		this.log.warn("Wrong settings PIN", { failures: this.failures });
		this.publish();
		throw new CommandError("wrong-pin", "That PIN is not right");
	}

	private async store(pin: string): Promise<void> {
		const salt = crypto.getRandomValues(new Uint8Array(16));
		this.doc = {
			salt: b64(salt),
			hash: await derive(pin, salt, ITERATIONS),
			iterations: ITERATIONS,
		};
		this.onChange?.(this.doc);
	}

	registerCommands(registry: CommandRegistry): void {
		registry.addGuard((commandId, args, ctx: CallContext) => {
			// Every protected command is UI-only already; the check applies to the device's UI.
			if (ctx.channel === "ui") this.guard(commandId, args);
		});
		registry.register<{ pin: string }, void>({
			commandId: "pin.unlock",
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["pin"],
				properties: { pin: PIN_ARG },
			},
			handler: async ({ pin }) => {
				if (!this.doc) return;
				await this.check(pin);
				this.unlockedUntil = this.clock.now() + PIN_UNLOCK_MS;
				this.publish();
			},
		});
		registry.register<Record<string, never>, void>({
			commandId: "pin.lock",
			exposure: ["ui"],
			args: { type: "object", additionalProperties: false, properties: {} },
			handler: () => {
				this.unlockedUntil = null;
				this.publish();
			},
		});
		registry.register<{ pin: string; current?: string }, void>({
			commandId: "pin.set",
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["pin"],
				properties: { pin: PIN_ARG, current: PIN_ARG },
			},
			handler: async ({ pin, current }) => {
				if (this.doc) {
					if (current === undefined)
						throw new CommandError("pin-required", "Enter the current PIN");
					await this.check(current);
				}
				await this.store(pin);
				this.unlockedUntil = this.clock.now() + PIN_UNLOCK_MS;
				this.publish();
			},
		});
		registry.register<{ current: string }, void>({
			commandId: "pin.clear",
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["current"],
				properties: { current: PIN_ARG },
			},
			handler: async ({ current }) => {
				if (!this.doc) return;
				await this.check(current);
				this.doc = null;
				this.unlockedUntil = null;
				this.onChange?.(null);
				this.publish();
			},
		});
	}

	private publish(): void {
		const state: PinState = {
			set: this.doc !== null,
			unlockedUntil: this.doc ? this.unlockedUntil : null,
			retryAt: this.retryAt,
		};
		this.state.set("settings.pin", state);
	}
}
