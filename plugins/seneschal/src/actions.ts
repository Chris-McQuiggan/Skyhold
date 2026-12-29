/**
 * What voice can do on the panel. Each entry is something that any display may offer, for which
 * Seneschal has the words and calls by its own id (`protocol/surface/seneschal_surface/common.json`
 * there): which core commands it takes, when there is nothing for it to do, and what came of it.
 *
 * The core decides about every request. Nothing here allows one, and what is said to be possible
 * now is only so that a request for something else in the room goes on to that.
 */
import {
	AMBIENT_LAYOUT,
	type VoiceResult,
	type VoiceState,
} from "@skyhold/sdk";
import { ownKey, type OwnReply } from "./text";

/** What a reply says: its type, which is the key the characters word it under, and its facts. */
export interface Said {
	outcome: string;
	facts?: Record<string, string>;
}

/**
 * The answer to a request: done; shown on the screen, with nothing to add; refused, which ends it;
 * or passed on, when the hub has nothing to do with it now, to whatever else may.
 */
export type Answer = Partial<Said> & {
	status: "done" | "shown" | "refused" | "passed";
};

/** The hub, as an action sees it. */
export interface Panel {
	state: VoiceState;
	/** What an app is called on the screen, by its id. */
	nameOf(id: string): string | undefined;
	/** Ask the hub for a core command. */
	ask(commandId: string, args: object): Promise<VoiceResult>;
}

type Args = Record<string, unknown>;

interface Action {
	/** The core commands it takes: it is offered while voice may use at least one of them. */
	uses: readonly string[];
	/** Skyhold's own replies it may give, besides those that any may. */
	own?: readonly OwnReply[];
	/** Why there is nothing for it to do now; nothing while there is. */
	idle?(state: VoiceState): Said | undefined;
	run(args: Args, panel: Panel): Promise<Answer>;
}

/** Skyhold's own replies that any action may give. */
export const ANY_REPLY = ["failed", "not_allowed"] as const;

/** How much louder or quieter "a bit" is. */
const VOLUME_STEP = 10;

const own = (reply: OwnReply, facts?: Said["facts"]): Said => ({
	outcome: ownKey(reply),
	...(facts ? { facts } : {}),
});
const done = (said?: Said): Answer => ({ status: "done", ...said });
const refused = (said: Said): Answer => ({ status: "refused", ...said });
const passed = (said: Said): Answer => ({ status: "passed", ...said });

const NOTHING_PLAYING: Said = { outcome: "core.media.nothing_playing" };
const NO_MORE: Said = { outcome: "core.screen.no_more" };

/** The answer when a command did not go through: by its failure's code, if `known` has it. */
function failed(
	result: Exclude<VoiceResult, { status: "ok" }>,
	known: Record<string, Answer> = {},
): Answer {
	if (result.status === "pending")
		return refused({ outcome: "core.screen.confirm" });
	if (result.status === "failed" && Object.hasOwn(known, result.code))
		return known[result.code]!;
	const forbidden =
		result.status === "rejected" &&
		(result.reason === "not-exposed" || result.reason === "not-granted");
	return refused(own(forbidden ? "not_allowed" : "failed"));
}

/** One command whose success needs no words of its own, or always the same. */
const just =
	(
		commandId: string,
		args: (given: Args) => object,
		then: Answer = done(),
		known?: Record<string, Answer>,
	): Action["run"] =>
	async (given, panel) => {
		const result = await panel.ask(commandId, args(given));
		return result.status === "ok" ? then : failed(result, known);
	};

const nothing = () => ({});
const whilePlaying = (state: VoiceState) =>
	state.media?.playing ? undefined : NOTHING_PLAYING;

/** Something about what the hub plays. With nothing playing, it is for a speaker in the room. */
const playback = (
	commandId: string,
	args: (given: Args) => object = nothing,
	then?: Answer,
	more: Pick<Action, "own"> & { known?: Record<string, Answer> } = {},
): Action => ({
	uses: [commandId],
	...(more.own ? { own: more.own } : {}),
	idle: whilePlaying,
	run: just(commandId, args, then, {
		"nothing-playing": passed(NOTHING_PLAYING),
		...more.known,
	}),
});

const skip = (commandId: string) => {
	const cannot = refused(own("cannot_skip"));
	return playback(commandId, nothing, undefined, {
		own: ["cannot_skip"],
		known: {
			"no-next": refused(NO_MORE),
			"no-previous": refused(NO_MORE),
			"cannot-skip": cannot,
			"not-supported": cannot,
		},
	});
};

const percent = (value: unknown, otherwise: number) =>
	Math.min(100, Math.max(0, Math.round(Number(value ?? otherwise))));
const louder = (direction: 1 | -1) =>
	playback("audio.volume", (given) => ({
		category: "media",
		step: direction * percent(given.percent, VOLUME_STEP),
	}));

export const ACTIONS: Record<string, Action> = {
	"core.app.open": {
		uses: ["widget.open"],
		run: async ({ app }, panel) => {
			const id = String(app);
			const facts = { app: panel.nameOf(id) ?? id };
			const result = await panel.ask("widget.open", { configured: id });
			return result.status === "ok"
				? done({ outcome: "core.app.opened", facts })
				: failed(result, {
						"unknown-widget": refused({ outcome: "core.app.unknown", facts }),
						"zone-busy": refused({ outcome: "core.screen.in_use" }),
					});
		},
	},
	"core.app.close": {
		uses: ["widget.close"],
		own: ["not_open"],
		idle: ({ appOpen }) =>
			appOpen ? undefined : { outcome: "core.app.none_open" },
		run: async ({ app }, panel) => {
			const named = app === undefined ? undefined : String(app);
			const result = await panel.ask(
				"widget.close",
				named === undefined ? {} : { configured: named },
			);
			if (result.status === "ok") {
				const { configured } = (result.value ?? {}) as { configured?: string };
				// A cast is no app of its own, so it has no name here.
				const closed = configured && panel.nameOf(configured);
				return closed
					? done({ outcome: "core.app.closed", facts: { app: closed } })
					: done();
			}
			return failed(result, {
				"none-open": passed({ outcome: "core.app.none_open" }),
				"not-open": passed(
					own("not_open", { app: panel.nameOf(named ?? "") ?? named ?? "" }),
				),
			});
		},
	},
	"core.screen.home": {
		uses: ["layout.apply"],
		run: just("layout.apply", () => ({ layoutId: AMBIENT_LAYOUT }), {
			status: "shown",
		}),
	},

	"core.media.pause": playback("media.pause"),
	"core.media.resume": {
		uses: ["media.play"],
		own: ["nothing_paused"],
		// "Carry on with my book" is for the book that was paused here, whatever plays now.
		idle: ({ media }) =>
			media?.playing || media?.paused ? undefined : NOTHING_PLAYING,
		run: async ({ kind }, panel) => {
			const none = passed(own("nothing_paused"));
			// What plays here needs no "carry on": that is for something else in the room.
			if (kind === undefined && panel.state.media?.playing) return none;
			const result = await panel.ask(
				"media.play",
				kind === undefined ? {} : { kind },
			);
			return result.status === "ok"
				? done()
				: failed(result, { "nothing-playing": none });
		},
	},
	"core.media.stop": playback(
		"media.stop",
		nothing,
		done({ outcome: "core.media.stopped" }),
	),
	"core.media.next": skip("media.next"),
	"core.media.previous": skip("media.previous"),

	"core.volume.up": louder(1),
	"core.volume.down": louder(-1),
	"core.volume.set": playback("audio.volume", (given) => ({
		category: "media",
		level: percent(given.percent, VOLUME_STEP),
	})),
	"core.volume.mute": playback("media.mute", () => ({ muted: true })),
	"core.volume.unmute": {
		uses: ["media.mute"],
		own: ["not_muted"],
		idle: ({ media }) =>
			media?.muted
				? undefined
				: media?.playing
					? own("not_muted")
					: NOTHING_PLAYING,
		run: just("media.mute", () => ({ muted: false })),
	},

	"core.sound.silence": {
		uses: ["timer.dismiss", "notify.silence"],
		own: ["nothing_sounding"],
		idle: ({ sounding }) =>
			sounding && (sounding.timers.length > 0 || sounding.notifications)
				? undefined
				: own("nothing_sounding"),
		run: async (_args, panel) => {
			const { timers, notifications } = panel.state.sounding ?? {
				timers: [],
				notifications: false,
			};
			const [quiet, ...ended] = await Promise.all([
				notifications ? panel.ask("notify.silence", {}) : undefined,
				...timers.map((timerId) => panel.ask("timer.dismiss", { timerId })),
			]);
			// What is still on the screen is said to be; a timer that ended is gone.
			if (quiet?.status === "ok")
				return done({ outcome: "core.sound.silenced" });
			if (ended.some((result) => result?.status === "ok")) return done();
			const problem = [quiet, ...ended].find((r) => r && r.status !== "ok");
			const none = passed(own("nothing_sounding"));
			return problem && problem.status !== "ok"
				? failed(problem, {
						"nothing-sounding": none,
						"unknown-timer": none,
						"not-finished": none,
					})
				: none;
		},
	},
};
