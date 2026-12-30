/**
 * Timer suggestions (design 4.5): a plugin offers a timer with the `timers.suggest` SDK
 * operation, for example a recipe step with a duration. The core keeps the offer at
 * `timers.suggestions`; the UI shows it as a button, and only a person starts a timer, by a tap or by
 * voice (`timer.suggestion.accept`). An offer is one origin and duration, so a step can offer several
 * timers; one accepted or dismissed is not offered again while the core runs.
 */
import { normaliseText, type TimersSuggestParams } from "@skyhold/sdk";
import type { Clock } from "../clock";
import { CommandError, type CommandRegistry } from "../commands/registry";
import type { Logger } from "../log";
import { prefixId } from "../plugins/queries";
import type { StateTree } from "../state";
import { MAX_DURATION_MS, type TimerService } from "./timers";

export interface TimerSuggestion {
	id: string;
	/** Provider instance that offered it. */
	provider: string;
	durationMs: number;
	label: string;
	/** Ids as consumers see them: the recipe prefixed with the provider instance (ADR-020). */
	origin: { recipe?: string; step?: string };
	status: "offered" | "accepted" | "dismissed";
	createdAt: number;
	/** The timer started from it. */
	timerId?: string;
}

/** Offers are forgotten after this long. */
export const SUGGESTION_LIFETIME_MS = 6 * 60 * 60_000;
export const MAX_SUGGESTIONS = 50;

const idArg = { type: "string", minLength: 1, maxLength: 300 } as const;

export class TimerSuggestions {
	private readonly items = new Map<string, TimerSuggestion>();
	private counter = 0;
	/**
	 * The app that shows what a timer is for, which its timers keep for resuming: the one it is
	 * started from, when nobody touched one. Set by the core.
	 */
	appShowing: (recipe: string) => string | undefined = () => undefined;

	constructor(
		private readonly state: StateTree,
		private readonly clock: Clock,
		private readonly timers: TimerService,
		private readonly log: Logger,
	) {
		this.publish();
	}

	/** A plugin's offer. Invalid offers are logged and dropped. */
	suggest(instanceId: string, raw: unknown): void {
		const p = raw as Partial<TimersSuggestParams> | null;
		const durationMs = p?.durationMs;
		if (
			!p ||
			typeof durationMs !== "number" ||
			!Number.isInteger(durationMs) ||
			durationMs < 1000 ||
			durationMs > MAX_DURATION_MS ||
			typeof p.label !== "string" ||
			!p.origin ||
			typeof p.origin !== "object"
		) {
			this.log.warn("Rejected timer suggestion", { instanceId });
			return;
		}
		const str = (v: unknown) =>
			typeof v === "string" && v.length > 0 && v.length <= 200 ? v : undefined;
		const recipe = str(p.origin.recipe);
		const step = str(p.origin.step);
		const origin = {
			...(recipe ? { recipe: prefixId(instanceId, recipe) } : {}),
			...(step ? { step } : {}),
		};
		this.sweep();
		const existing = [...this.items.values()].find(
			(s) =>
				s.provider === instanceId &&
				s.origin.recipe === origin.recipe &&
				s.origin.step === origin.step &&
				s.durationMs === durationMs,
		);
		const label = normaliseText(p.label, "text", 40).trim();
		if (existing) {
			if (existing.status === "offered")
				this.items.set(existing.id, { ...existing, label });
		} else {
			const now = this.clock.now();
			const id = `s-${now.toString(36)}-${(++this.counter).toString(36)}`;
			this.items.set(id, {
				id,
				provider: instanceId,
				durationMs,
				label,
				origin,
				status: "offered",
				createdAt: now,
			});
			while (this.items.size > MAX_SUGGESTIONS)
				this.items.delete(this.items.keys().next().value!);
		}
		this.publish();
	}

	registerCommands(registry: CommandRegistry): void {
		registry.register<
			{ suggestionId: string; widgetId?: string; label?: string },
			{ timerId: string }
		>({
			commandId: "timer.suggestion.accept",
			exposure: ["ui", "voice"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["suggestionId"],
				properties: {
					suggestionId: idArg,
					widgetId: { type: "string", maxLength: 128 },
					label: { type: "string", maxLength: 40 },
				},
			},
			handler: ({ suggestionId, widgetId, label }, ctx) => {
				const s = this.require(suggestionId);
				const { recipe } = s.origin;
				const from = widgetId ?? (recipe && this.appShowing(recipe));
				if (s.status !== "offered")
					throw new CommandError(
						"not-offered",
						"That timer was already handled",
					);
				const timerId = this.timers.start(
					s.durationMs,
					label ?? s.label,
					{
						...(from ? { widgetId: from } : {}),
						...(s.origin.step ? { step: s.origin.step.slice(0, 64) } : {}),
					},
					ctx,
					{ remember: false },
				);
				this.items.set(s.id, { ...s, status: "accepted", timerId });
				this.publish();
				return { timerId };
			},
		});
		registry.register<{ suggestionId: string }, void>({
			commandId: "timer.suggestion.dismiss",
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["suggestionId"],
				properties: { suggestionId: idArg },
			},
			handler: ({ suggestionId }) => {
				const s = this.require(suggestionId);
				if (s.status === "offered") {
					this.items.set(s.id, { ...s, status: "dismissed" });
					this.publish();
				}
			},
		});
	}

	private require(id: string): TimerSuggestion {
		const s = this.items.get(id);
		if (!s) throw new CommandError("unknown-suggestion", "No such timer offer");
		return s;
	}

	private sweep(): void {
		const cutoff = this.clock.now() - SUGGESTION_LIFETIME_MS;
		for (const [id, s] of this.items)
			if (s.createdAt < cutoff) this.items.delete(id);
	}

	private publish(): void {
		this.state.set("timers.suggestions", Object.fromEntries(this.items));
	}
}
