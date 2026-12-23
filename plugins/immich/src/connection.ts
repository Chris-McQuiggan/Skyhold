/**
 * The connection to Immich, which the plugin's parts share: the API, and how a failed request
 * becomes health and a `PluginError` (docs/plugins/immich.md, Failure behaviour).
 */
import {
	PluginError,
	RestError,
	failureFields,
	type PluginContext,
	hubReasons,
} from "@skyhold/sdk";
import type { ImmichApi } from "./api";
import type { Settings } from "./settings";

export interface ImmichDeps {
	fetch?: typeof fetch;
	now?: () => number;
	setInterval?: (fn: () => void, ms: number) => unknown;
	clearInterval?: (handle: unknown) => void;
	cache?: boolean;
}

/** A permission the key may lack: missing means the feature is off, not an error. */
export async function optional<T>(run: () => Promise<T>): Promise<T | null> {
	try {
		return await run();
	} catch (error) {
		if (
			error instanceof RestError &&
			(error.kind === "forbidden" || error.kind === "not-found")
		)
			return null;
		throw error;
	}
}

export class Connection {
	api: ImmichApi | null = null;
	ctx: PluginContext | null = null;
	settings: Settings | null = null;
	/** The key was refused, or the server is too old: nothing more is asked of Immich. */
	down = false;
	/** The key was refused: stop asking. */
	onKeyRejected = (): void => {};
	readonly now: () => number;
	/** Immich could not be reached; cleared by the next answer. */
	private unavailable = false;

	constructor(readonly deps: ImmichDeps) {
		this.now = deps.now ?? Date.now;
	}

	/** The settings, parsed when the plugin started. */
	get s(): Settings {
		return this.settings!;
	}

	/** Turn an Immich failure into health and a `PluginError` for the caller. */
	fail(error: unknown, what: string): never {
		const { ctx } = this;
		if (error instanceof RestError && error.kind === "auth") {
			this.down = true;
			this.onKeyRejected();
			ctx?.health("down", hubReasons.rejected("Immich", "apiKey"));
		} else if (!(error instanceof RestError && error.kind === "not-found")) {
			this.unavailable = true;
			ctx?.health("degraded", hubReasons.unavailable("Immich"));
		}
		ctx?.log("warn", `${what} failed`, failureFields(error));
		throw new PluginError(
			error instanceof RestError && error.kind === "not-found"
				? "not-found"
				: "unavailable",
			"Immich could not answer",
		);
	}

	async call<T>(what: string, run: (a: ImmichApi) => Promise<T>): Promise<T> {
		if (!this.api || this.down)
			throw new PluginError("unavailable", "Immich is not connected");
		let result: T;
		try {
			result = await run(this.api);
		} catch (error) {
			return this.fail(error, what);
		}
		// Immich answers again: the warning goes now, not at the next hourly source refresh.
		if (this.unavailable && !this.down) {
			this.unavailable = false;
			this.ctx?.health("ok");
		}
		return result;
	}
}
