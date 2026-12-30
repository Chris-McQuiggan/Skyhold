/**
 * What voice can do on the panel. Each entry is something that any display may offer, for which
 * Seneschal has the words and calls by its own id (`protocol/surface/seneschal_surface/common.json`
 * there): which core commands it takes, when there is nothing for it to do, and what came of it.
 *
 * The core decides about every request. Nothing here allows one, and what is said to be possible
 * now is only so that a request for something else in the room goes on to that.
 */
import { AMBIENT_LAYOUT, type VoiceOffer, type VoiceState } from "@skyhold/sdk";
import {
	done,
	failed,
	GONE,
	NO_MORE,
	NOTHING_PLAYING,
	notOpened,
	passed,
	refused,
	type Action,
	type Answer,
	type Args,
	type Known,
	type Panel,
	type Said,
} from "./action";
import { appFor, meantBy, ofType } from "./apps";
import { RECIPES } from "./recipes";
import { openedOn, SEARCHING } from "./searching";

/** How much louder or quieter "a bit" is. */
const VOLUME_STEP = 10;

const NOTHING_PAUSED: Said = { outcome: "core.media.nothing_paused" };
const NOTHING_SOUNDING: Said = { outcome: "core.sound.nothing_sounding" };

/** One command whose success needs no words of its own, or always the same. */
const just =
	(
		commandId: string,
		args: (given: Args) => object,
		then: Answer = done(),
		known?: Known,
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
	known?: Known,
): Action => ({
	uses: [commandId],
	idle: whilePlaying,
	run: just(commandId, args, then, {
		"nothing-playing": passed(NOTHING_PLAYING),
		...known,
	}),
});

const skip = (commandId: string) => {
	const cannot = refused({ outcome: "core.media.cannot_skip" });
	return playback(commandId, nothing, undefined, {
		"no-next": refused(NO_MORE),
		"no-previous": refused(NO_MORE),
		"cannot-skip": cannot,
		"not-supported": cannot,
	});
};

/** What the app is called that the hub says it was, when it was left to choose. */
function appIn(value: unknown, { nameOf }: Panel): string | undefined {
	const { configured } = (value ?? {}) as { configured?: string };
	return configured === undefined ? undefined : nameOf(configured);
}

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
			const { which, name = String(app) } = meantBy(app, panel.state.apps);
			const result = await panel.ask("widget.open", which);
			if (result.status !== "ok") return failed(result, notOpened(name));
			const opened = appIn(result.value, panel) ?? name;
			return done({ outcome: "core.app.opened", facts: { app: opened } });
		},
	},
	"core.app.close": {
		uses: ["widget.close"],
		idle: ({ appOpen }) =>
			appOpen ? undefined : { outcome: "core.app.none_open" },
		run: async ({ app }, panel) => {
			const named =
				app === undefined ? undefined : meantBy(app, panel.state.apps);
			const result = await panel.ask("widget.close", { ...named?.which });
			if (result.status === "ok") {
				// A cast is no app of its own, so it has no name here.
				const closed = appIn(result.value, panel);
				return closed
					? done({ outcome: "core.app.closed", facts: { app: closed } })
					: done();
			}
			return failed(result, {
				"none-open": passed({ outcome: "core.app.none_open" }),
				"not-open": passed({
					outcome: "core.app.not_open",
					facts: { app: named?.name ?? String(app) },
				}),
			});
		},
	},
	"core.list.open": {
		uses: ["widget.open"],
		app: ofType("lists"),
		run: async ({ list }, panel) => {
			const { id, name } = appFor(panel.state.apps, "lists");
			const result = await panel.ask("widget.open", { configured: id, list });
			if (result.status !== "ok")
				return failed(result, { ...notOpened(name), "unknown-list": GONE });
			// The characters say that it is a list.
			const called = openedOn(result.value).name.replace(/\s+list$/i, "");
			return done({ outcome: "core.list.opened", facts: { list: called } });
		},
	},
	"core.screen.home": {
		uses: ["layout.apply"],
		run: just("layout.apply", () => ({ layoutId: AMBIENT_LAYOUT }), {
			status: "shown",
		}),
	},

	...RECIPES,
	...SEARCHING,

	"core.media.pause": playback("media.pause"),
	"core.media.resume": {
		uses: ["media.play"],
		// "Carry on with my book" is for the book that was paused here, whatever plays now.
		idle: ({ media }) =>
			media?.playing || media?.paused ? undefined : NOTHING_PLAYING,
		run: async ({ kind }, panel) => {
			const none = passed(NOTHING_PAUSED);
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
		idle: ({ media }) =>
			media?.muted
				? undefined
				: media?.playing
					? { outcome: "core.volume.not_muted" }
					: NOTHING_PLAYING,
		run: just("media.mute", () => ({ muted: false })),
	},

	"core.sound.silence": {
		uses: ["timer.dismiss", "notify.silence"],
		idle: ({ sounding }) =>
			sounding && (sounding.timers.length > 0 || sounding.notifications)
				? undefined
				: NOTHING_SOUNDING,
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
			if (ended.some((result) => result?.status === "ok"))
				return done({ outcome: "core.sound.stopped" });
			const problem = [quiet, ...ended].find((r) => r && r.status !== "ok");
			const none = passed(NOTHING_SOUNDING);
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

/** How long an offered timer runs, in seconds. */
export const secondsOf = ({ durationMs }: VoiceOffer) =>
	Math.round(durationMs / 1000);

/** The core command that starts an offered timer. */
export const ACCEPT_OFFER = "timer.suggestion.accept";

/** Start a timer that was offered. Seneschal has the words for that too: "start the timer". */
export async function acceptOffer(id: string, panel: Panel): Promise<Answer> {
	const offer = panel.state.offers?.find((one) => one.id === id);
	const result = await panel.ask(ACCEPT_OFFER, { suggestionId: id });
	if (result.status !== "ok")
		return failed(result, { "unknown-suggestion": GONE, "not-offered": GONE });
	if (!offer) return done();
	const { name } = offer;
	return done({
		outcome: "core.timer.started",
		facts: { duration: secondsOf(offer), ...(name ? { name } : {}) },
	});
}
