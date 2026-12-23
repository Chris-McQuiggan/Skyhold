/**
 * The connection to Mealie, which the plugin's parts share: the API, the user's household and
 * group, and how a failed request becomes health and a `PluginError` (docs/plugins/mealie.md,
 * Failure behaviour).
 */
import {
	PluginError,
	type HealthReason,
	RestError,
	failureFields,
	type PluginContext,
	hubReasons,
} from "@skyhold/sdk";
import type { MealieApi } from "./api";
import type { MealieSettings } from "./settings";

export interface MealieDeps {
	fetch?: typeof fetch;
	/** Today's date in the hub's time zone, `YYYY-MM-DD`. */
	today?: () => string;
	now?: () => number;
	setInterval?: (fn: () => void, ms: number) => unknown;
	clearInterval?: (handle: unknown) => void;
	/** Disk caches; absent in tests that do not need them. */
	cache?: boolean;
}

/** `YYYY-MM-DD` in the process's time zone (the hub's). */
const localToday = () =>
	new Intl.DateTimeFormat("en-CA", {
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(new Date());

export class Connection {
	api: MealieApi | null = null;
	ctx: PluginContext | null = null;
	settings: MealieSettings | null = null;
	householdId = "";
	groupSlug = "";
	/** The token was refused, or Mealie is too old: nothing more is asked of it. */
	down = false;
	/** Said with health while Mealie answers, such as for a development build. */
	warning: HealthReason | undefined;
	/** The token was refused: stop polling. */
	onTokenRejected = (): void => {};
	readonly now: () => number;
	readonly today: () => string;

	constructor(readonly deps: MealieDeps) {
		this.now = deps.now ?? Date.now;
		this.today = deps.today ?? localToday;
	}

	/** The settings, parsed when the plugin started. */
	get s(): MealieSettings {
		return this.settings!;
	}

	/** An id from a command, without this instance's prefix; another instance's is refused. */
	strip(id: string): string {
		const prefix = `${this.ctx?.instanceId}/`;
		if (!id.startsWith(prefix))
			throw new PluginError("foreign-id", "That id is not from this instance");
		return id.slice(prefix.length);
	}

	/** The households recipes come from: the user's own, or every one (the setting). */
	households(): string[] | undefined {
		return this.s.recipesFrom === "household" && this.householdId
			? [this.householdId]
			: undefined;
	}

	/** Health after a failed request; auth and version failures stop polling. */
	failed(error: unknown, what: string): never {
		const { ctx } = this;
		if (error instanceof RestError && error.kind === "auth") {
			this.down = true;
			this.onTokenRejected();
			ctx?.health("down", hubReasons.rejected("Mealie", "apiToken"));
		} else if (!this.down)
			ctx?.health("degraded", hubReasons.unavailable("Mealie"));
		ctx?.log("warn", `${what} failed`, failureFields(error));
		throw error instanceof RestError
			? new PluginError(
					error.kind === "not-found" ? "not-found" : "unavailable",
					error.message,
				)
			: error;
	}

	ok(): void {
		if (!this.down)
			this.ctx?.health(this.warning ? "degraded" : "ok", this.warning);
	}

	async call<T>(what: string, run: (api: MealieApi) => Promise<T>): Promise<T> {
		if (!this.api || this.down)
			throw new PluginError("unavailable", "Mealie is not connected");
		try {
			const result = await run(this.api);
			this.ok();
			return result;
		} catch (error) {
			return this.failed(error, what);
		}
	}
}
