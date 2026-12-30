/**
 * What an action by voice is, and how one is answered: what `actions.ts`, `recipes.ts` and
 * `searching.ts` have in common.
 */
import type { VoiceApp, VoiceResult, VoiceState } from "@skyhold/sdk";
import { ownKey, type OwnReply } from "./text";
import type { Value } from "./values";

/** What a reply says: its type, which is the key the characters word it under, and its facts. */
export interface Said {
	outcome: string;
	facts?: Facts;
}
export type Facts = Record<string, string | number | string[]>;

/**
 * The answer to a request: done; shown on the screen, with nothing to add; refused, which ends it;
 * passed on, when the hub has nothing to do with it now, to whatever else may; or the question which
 * of a few things is meant. The request then comes again, with the one chosen as its `argument`.
 */
export type Answer =
	| (Partial<Said> & { status: "done" | "shown" | "refused" | "passed" })
	| (Partial<Said> & {
			status: "ask";
			argument: string;
			choices: Value[];
			/** They are not on the screen: then all of them are read out. */
			on_screen?: false;
	  });

/** The hub, as an action sees it. */
export interface Panel {
	state: VoiceState;
	/** What an app is called on the screen, by its id. */
	nameOf(id: string): string | undefined;
	/** Ask the hub for a core command. */
	ask(commandId: string, args: object): Promise<VoiceResult>;
}

export type Args = Record<string, unknown>;

export interface Action {
	/** The core commands it takes: it is offered while voice may use at least one of them. */
	uses: readonly string[];
	/** Whether it is about an app. It is offered only while there is one such. */
	app?(app: VoiceApp): boolean;
	/** Why there is nothing for it to do now; nothing while there is. */
	idle?(state: VoiceState): Said | undefined;
	run(args: Args, panel: Panel): Promise<Answer>;
	/** What is said when it takes longer than Seneschal waits. It goes on all the same. */
	late?(args: Args, panel: Panel): Answer;
}

export const done = (said?: Said): Answer => ({ status: "done", ...said });
export const refused = (said: Said): Answer => ({ status: "refused", ...said });
export const passed = (said?: Said): Answer => ({ status: "passed", ...said });

/** A reply that only Skyhold has to give. */
export const own = (reply: OwnReply): Said => ({ outcome: ownKey(reply) });

export const NOTHING_PLAYING: Said = { outcome: "core.media.nothing_playing" };
export const NO_MORE: Said = { outcome: "core.screen.no_more" };
/** What was asked for was there a moment ago. */
export const GONE = refused({ outcome: "core.screen.gone" });

/** The answers to a command that did not go through, by its failure's code and what that tells. */
export type Known = Record<string, Answer | ((facts: Facts) => Answer)>;

/** The answer when a command did not go through: by its failure's code, if `known` has it. */
export function failed(
	result: Exclude<VoiceResult, { status: "ok" }>,
	known: Known = {},
): Answer {
	if (result.status === "pending")
		return refused({ outcome: "core.screen.confirm" });
	if (result.status === "failed" && Object.hasOwn(known, result.code)) {
		const answer = known[result.code]!;
		return typeof answer === "function" ? answer(result.facts ?? {}) : answer;
	}
	const forbidden =
		result.status === "rejected" &&
		(result.reason === "not-exposed" || result.reason === "not-granted");
	return refused(own(forbidden ? "not_allowed" : "failed"));
}

export const ofType = (type: string) => (app: VoiceApp) => app.type === type;

/** An app that shows something of its own, not the same as another under the type's name. */
export const isApart = ({ sameAs }: VoiceApp) => sameAs === undefined;

/**
 * The app of a type that a request is about: the first that is offered, or the household's own that
 * shows the same.
 */
export function appFor({ state: { apps = [] } }: Panel, type: string) {
	const first = apps.find(ofType(type));
	const app = apps.find(({ id }) => id === first?.sameAs) ?? first;
	return { id: app?.id ?? type, name: app?.names[0] ?? type };
}

/** Where an app has its things from does not answer. The assistant knows only the app by a name. */
export const unreachable = (app: string): Said => ({
	outcome: "core.service.unreachable",
	facts: { service: app },
});

/** Why an app did not open, whatever it was to show. */
export const notOpened = (app: string): Known => ({
	"unknown-widget": refused({ outcome: "core.app.unknown", facts: { app } }),
	"zone-busy": refused({ outcome: "core.screen.in_use" }),
	unavailable: refused(unreachable(app)),
});
