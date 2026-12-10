/**
 * Which senders may play when the hub asks first (D1): always, blocked, or only for now. "Always"
 * and "Block" are kept by address in the instance's data directory until asking is turned off.
 * An unanswered question is not asked again for a minute, so a device cannot keep the panel busy.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CastAuthoriseAnswer } from "@skyhold/sdk";

/** "Allow once" lasts while the sender keeps casting, and this long after it last did. */
export const ONCE_MS = 10 * 60_000;
export const QUIET_MS = 60_000;
const MAX_KEPT = 256;

export type Standing = "allowed" | "blocked" | "unknown" | "quiet";

export interface SendersOptions {
	enabled: boolean;
	dataDir: string;
	ask(address: string, sender: string): Promise<CastAuthoriseAnswer>;
	now?: () => number;
}

export class Senders {
	private readonly kept = new Map<string, "always" | "block">();
	private readonly once = new Map<string, number>();
	private readonly quiet = new Map<string, number>();
	private readonly file: string;
	private readonly now: () => number;

	constructor(private readonly o: SendersOptions) {
		this.file = join(o.dataDir, "senders.json");
		this.now = o.now ?? Date.now;
		if (!o.enabled) {
			// Turning asking off forgets the answers, and so unblocks.
			rmSync(this.file, { force: true });
			return;
		}
		try {
			const v = JSON.parse(readFileSync(this.file, "utf8")) as unknown;
			for (const [address, a] of Object.entries(v as object))
				if (a === "always" || a === "block") this.kept.set(address, a);
		} catch {
			// None kept yet.
		}
	}

	standing(address: string): Standing {
		if (!this.o.enabled) return "allowed";
		const kept = this.kept.get(address);
		if (kept) return kept === "always" ? "allowed" : "blocked";
		const now = this.now();
		if ((this.once.get(address) ?? 0) > now) return "allowed";
		return (this.quiet.get(address) ?? 0) > now ? "quiet" : "unknown";
	}

	/** The sender is casting: "Allow once" goes on. */
	active(address: string): void {
		if (this.once.has(address)) this.once.set(address, this.now() + ONCE_MS);
	}

	/** It stopped, or another device took over: "Allow once" is over. */
	ended(address: string): void {
		this.once.delete(address);
	}

	async ask(address: string, sender: string): Promise<boolean> {
		const answer = await this.o.ask(address, sender);
		const until = this.now();
		if (answer === "once") this.once.set(address, until + ONCE_MS);
		else if (answer === "none") this.quiet.set(address, until + QUIET_MS);
		else this.keep(address, answer);
		if (this.quiet.size > MAX_KEPT) this.quiet.clear();
		return answer === "once" || answer === "always";
	}

	private keep(address: string, answer: "always" | "block"): void {
		this.kept.set(address, answer);
		while (this.kept.size > MAX_KEPT)
			this.kept.delete(this.kept.keys().next().value as string);
		mkdirSync(this.o.dataDir, { recursive: true });
		writeFileSync(
			this.file,
			JSON.stringify(Object.fromEntries(this.kept), null, "\t"),
			{ mode: 0o600 },
		);
	}
}
