/**
 * Where the hub's timers are kept (ADR-049): by this hub alone, or on a provider's list too, such as the
 * one that its voice satellite has in Home Assistant (`timer-list.ts`). It is one of them at a time.
 *
 * The administrator chooses. Automatic is the satellite's list while a voice assistant is set up, since
 * that is where the timers go that people ask for, and this hub otherwise. It changes only while no
 * timer runs or rings, and not for something that is merely not known just now, such as while the
 * assistant connects.
 *
 * State: `timers.source`, which is in use and why, for the admin remote.
 */
import type { AssistantPresence } from "@skyhold/sdk";
import type { Clock } from "../clock";
import type { PluginHost } from "../plugins/host";
import type { JsonSchema } from "../schema";
import type { StateTree } from "../state";
import type {
	KnownTimerList,
	ListedTimers,
	TimerListInUse,
} from "./timer-list";

export type TimerSourceSetting =
	| { use: "automatic" | "hub" }
	| {
			use: "list";
			/** The list's ID here. */
			list: string;
			/** It is this hub's own satellite's, when no voice assistant says which that is. */
			own?: boolean;
	  };

export const TIMER_SOURCE_SCHEMA: JsonSchema = {
	type: "object",
	additionalProperties: false,
	required: ["use"],
	properties: {
		use: { type: "string", enum: ["automatic", "hub", "list"] },
		list: { type: "string", minLength: 3, maxLength: 300 },
		own: { type: "boolean" },
	},
};

/** A usable setting, or null. */
export function timerSourceOf(value: unknown): TimerSourceSetting | null {
	const { use, list, own } = (value ?? {}) as Record<string, unknown>;
	if (use === "automatic" || use === "hub") return { use };
	if (use !== "list" || typeof list !== "string" || !list) return null;
	return { use, list, ...(typeof own === "boolean" ? { own } : {}) };
}

/** Why the timers are kept where they are, or go next. */
export type TimerSourceReason =
	/** The administrator chose it. */
	| "chosen"
	/** It is the list of this hub's satellite. */
	| "satellite"
	/** No voice assistant is set up. */
	| "no-assistant"
	/** The assistant says that this hub has no satellite of its own. */
	| "no-satellite"
	/** The satellite has no list. */
	| "no-list"
	/** Something of this has not been heard yet. */
	| "waiting";

export interface TimerSourceView {
	/** The list that they are on, or null when they are kept by this hub alone. */
	list: TimerListInUse | null;
	why: TimerSourceReason;
	/** The list cannot be reached. Timers run on here until it can. */
	away?: true;
	/** The satellite can be made quiet from here. */
	silences?: true;
	/** Where they go, once none runs or rings. */
	next?: "hub" | TimerListInUse;
	/** A voice assistant is set up, which keeps its timers on its satellite's list. */
	assistant: boolean;
	/** The lists to choose from, by name. */
	lists: Array<{
		id: string;
		name: string;
		provider: string;
		/** Whether it is this hub's own satellite's, as far as an assistant says. */
		own?: boolean;
	}>;
}

/** How long the hub takes to start its plugins: until then none is missing. */
const STARTS_WITHIN_MS = 30_000;

export class TimerSource {
	private startedAt: number | undefined;
	private planned = false;
	private timer: unknown = undefined;
	private readonly unsubscribe: Array<() => void>;

	constructor(
		private readonly s: {
			state: StateTree;
			clock: Clock;
			listed: ListedTimers;
			plugins: Pick<PluginHost, "setUpAs">;
		},
	) {
		this.unsubscribe = [
			"settings.core",
			"timers.items",
			"plugins.instances",
			"plugins.merged.timers",
			"plugins.capabilities.assistant.presence",
		].map((path) =>
			s.state.subscribe(path, () => this.plan(), { immediate: false }),
		);
		this.publish("waiting", undefined);
	}

	start(): void {
		this.startedAt = this.s.clock.now();
		this.timer = this.s.clock.setTimeout(() => this.decide(), STARTS_WITHIN_MS);
		this.decide();
	}

	dispose(): void {
		this.startedAt = undefined;
		for (const off of this.unsubscribe) off();
		this.s.clock.clearTimeout(this.timer);
	}

	/** Several things often change at once. */
	private plan(): void {
		if (this.planned) return;
		this.planned = true;
		queueMicrotask(() => {
			this.planned = false;
			this.decide();
		});
	}

	private decide(): void {
		if (this.startedAt === undefined) return;
		const { listed, state } = this.s;
		const setting = state.get("settings.core").timerSource;
		const wanted = this.wanted(setting);
		if (!wanted) return this.publish("waiting", undefined);
		const now = listed.inUse();
		const { list, why } = wanted;
		const moves = list?.id !== now?.id;
		if (moves && setting.use === "automatic" && !this.isIdle())
			return this.publish(why, list ?? "hub");
		if (moves || list?.own !== now?.own || list?.name !== now?.name)
			listed.keepOn(list);
		this.publish(why, undefined);
	}

	/** Where the timers belong now, or null while that is not known. */
	private wanted(
		setting: TimerSourceSetting,
	): { list: TimerListInUse | null; why: TimerSourceReason } | null {
		if (setting.use === "hub") return { list: null, why: "chosen" };
		const lists = this.s.listed.lists();
		const satellite = this.satellite();
		const assistant = this.hasAssistant();
		if (setting.use === "list") {
			const { list: id, own = false } = setting;
			const list = lists.find((l) => l.id === id);
			const now = this.s.listed.inUse();
			const before = now?.id === id ? now : null;
			return {
				list: {
					id,
					name: list?.name ?? before?.name ?? id,
					own:
						list && typeof satellite === "string"
							? list.satellite === satellite
							: own ||
								(assistant !== false &&
									satellite === undefined &&
									!!before?.own),
				},
				why: "chosen",
			};
		}
		if (assistant === undefined) return null;
		if (!assistant) return { list: null, why: "no-assistant" };
		if (satellite === undefined) return null;
		if (satellite === null) return { list: null, why: "no-satellite" };
		const list = lists.find((l) => l.satellite === satellite);
		if (list)
			return {
				list: { id: list.id, name: list.name, own: true },
				why: "satellite",
			};
		return this.allListsKnown() ? { list: null, why: "no-list" } : null;
	}

	/** The panel's own satellite, null without one, and undefined while that is not known. */
	private satellite(): string | null | undefined {
		const entry = this.s.state.get("plugins.capabilities.assistant.presence");
		return (entry?.data as AssistantPresence | undefined)?.satellite;
	}

	private hasAssistant(): boolean | undefined {
		return this.isSetUp(this.s.plugins.setUpAs({ kind: "voice" }));
	}

	/** Whether everything that provides lists has said which there are. */
	private allListsKnown(): boolean {
		const providers = this.s.plugins.setUpAs({ provides: "timers" });
		const heard = this.s.state.get("plugins.merged.timers") ?? {};
		const setUp = this.isSetUp(providers);
		return setUp ? providers.every((id) => id in heard) : setUp === false;
	}

	/** Not known while the hub starts, unless it is there already. */
	private isSetUp(instances: string[]): boolean | undefined {
		if (instances.length) return true;
		const since = this.s.clock.now() - (this.startedAt ?? 0);
		return since < STARTS_WITHIN_MS ? undefined : false;
	}

	private isIdle(): boolean {
		return Object.values(this.s.state.get("timers.items")).every(
			(t) => t.state === "paused",
		);
	}

	private publish(
		why: TimerSourceReason,
		next: TimerSourceView["next"] | undefined,
	): void {
		const lists = this.s.listed.lists();
		const list = this.s.listed.inUse();
		const known = lists.find((l) => l.id === list?.id);
		const satellite = this.satellite();
		const view: TimerSourceView = {
			list,
			why,
			...(list && !known?.live ? { away: true } : {}),
			...(known?.ringing !== undefined ? { silences: true } : {}),
			...(next ? { next } : {}),
			assistant: this.hasAssistant() === true,
			lists: lists
				.map((l) => choice(l, satellite))
				.sort((a, b) => a.name.localeCompare(b.name)),
		};
		if (
			JSON.stringify(view) !== JSON.stringify(this.s.state.get("timers.source"))
		)
			this.s.state.set("timers.source", view);
	}
}

const choice = (
	{ id, name, provider, satellite }: KnownTimerList,
	own: string | null | undefined,
): TimerSourceView["lists"][number] => ({
	id,
	name,
	provider,
	...(own === undefined ? {} : { own: own !== null && satellite === own }),
});
