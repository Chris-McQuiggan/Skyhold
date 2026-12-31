/**
 * Seneschal plugin (docs/plugins/seneschal.md): makes the panel one of Seneschal's displays, so
 * that people can ask it for things by voice (ADR-047). It offers what voice may do here and
 * carries out each request with the hub's own commands, on the hub's voice channel. It tells the hub
 * who answers where the panel is, what they do, and what was heard and is said; and which alarms and
 * reminders there are, with what somebody at the panel does about them (ADR-051).
 */
import {
	hubReasons,
	imageType,
	type MediaHandler,
	type PluginContext,
	type PluginDefinition,
	type VoiceState,
} from "@skyhold/sdk";
import { own, refused, type Answer, type Panel } from "./action";
import { acceptOffer, ACTIONS } from "./actions";
import { lookup, peopleOf, probe } from "./admin";
import { ownedBy } from "./apps";
import {
	Connection,
	TIMES,
	type ConnectionOptions,
	type Times,
} from "./connection";
import { Presence } from "./presence";
import { reminderCommands, Reminders } from "./reminders";
import { parseSettings, type Settings } from "./settings";
import { fetchFrom, helloFrom, VERSION } from "./surface";
import { reason } from "./text";

export const PLUGIN_ID = "seneschal";

/** The most that a picture of Seneschal's may be. */
const MAX_PICTURE_BYTES = 1024 * 1024;
/** A picture never changes: another one has another path. */
const PICTURE_MAX_AGE = 30 * 86_400;

/**
 * It shows who answers, and alarms and reminders, and makes way for them with its sound. The words it asks for only while the hub
 * shows them: Seneschal sends none otherwise. With a satellite of its own, the hub ends a wait that
 * nobody uses, so Seneschal can have that listen for more.
 */
const shownWith = (state: VoiceState) => [
	"avatar",
	"media",
	"reminders",
	...(state.words ? ["captions"] : []),
	...(state.endsWait ? ["ends_listening"] : []),
];

export function createSeneschalPlugin(
	faster: Partial<Times> = {},
): PluginDefinition {
	const times: Times = { ...TIMES, ...faster };
	let connection: Connection | null = null;
	let picture: MediaHandler = async () => null;

	function start(ctx: PluginContext): void {
		const { token } = ctx.credentials;
		if (!ctx.settings.url || !token)
			return ctx.health("down", reason("notPaired"));
		let settings: Settings;
		try {
			settings = parseSettings(ctx.settings);
		} catch (error) {
			return ctx.health("down", hubReasons.settings((error as Error).message));
		}
		const presence = new Presence({
			publish: (now) => ctx.publish("assistant.presence", now),
			words: (words) => ctx.voice.words(words),
		});
		const reminders = new Reminders({
			publish: (now) => ctx.publish("reminders", now),
			away: (away) =>
				away
					? ctx.health("degraded", reason("remindersAway"), undefined, [
							"reminders",
						])
					: ctx.health("ok"),
			people: async () =>
				(await peopleOf(settings, token)).map(({ name }) => name),
		});
		// Paired, so the panel has an assistant, also while that cannot be reached.
		presence.quiet();
		picture = createPictures(settings, token, (ref) => presence.pathOf(ref));
		let state: VoiceState;
		ctx.voice.onState((next) => {
			state = next;
			if (connection) return connection.tell();
			connection = new Connection({
				ctx,
				settings,
				token,
				hello: () => helloFrom(ctx.hubId, shownWith(state)),
				times,
				state: () => state,
				...createRequests(
					ctx,
					settings.people,
					() => state,
					times.answerWithinMs,
				),
				well: () => ctx.health("ok"),
				notice: (method, params) => {
					if (method === "assistant.wait")
						return ctx.voice.wait(Number(params.seconds) * 1000);
					presence.receive(method, params);
					reminders.receive(method, params);
				},
				gone: () => {
					presence.quiet();
					reminders.gone();
				},
			});
			void connection.connect();
		});
	}

	return {
		pluginId: PLUGIN_ID,
		version: VERSION,
		provides: ["assistant.presence", "reminders"],
		kinds: ["voice"],
		media: (request) => picture(request),
		commands: reminderCommands(async (method, params) => {
			if (!connection) throw new Error("Seneschal is not connected");
			return connection.request(method, params);
		}),
		start,
		stop: () => connection?.stop(),
		probe,
		lookup,
	};
}

/** Fetches a character's pictures from Seneschal, as only this panel's pairing may. */
function createPictures(
	settings: Settings,
	token: string,
	pathOf: (ref: string) => string | undefined,
): MediaHandler {
	return async ({ ref }) => {
		const path = pathOf(ref);
		if (!path) return null;
		const body = await fetchFrom(settings, token, path, MAX_PICTURE_BYTES);
		const contentType = imageType(body);
		return contentType && { contentType, body, maxAge: PICTURE_MAX_AGE };
	};
}

/** Carries out Seneschal's requests with the hub's commands. */
function createRequests(
	ctx: PluginContext,
	people: Settings["people"],
	current: () => VoiceState,
	answerWithinMs: number,
): Pick<ConnectionOptions, "invoke" | "accept"> {
	const ask: Panel["ask"] = async (commandId, args) => {
		const result = await ctx.voice.invoke(commandId, args);
		if (result.status !== "ok")
			ctx.log("info", "Not done by voice", {
				commandId,
				why:
					result.status === "failed"
						? result.code
						: result.status === "rejected"
							? result.reason
							: result.status,
			});
		return result;
	};
	const panel = (person?: string): Panel => {
		const state = current();
		return {
			state,
			nameOf: (id) => state.apps?.find((app) => app.id === id)?.names[0],
			theirs: ownedBy(people, person),
			ask,
		};
	};
	/** What comes of a request, or `late` when Seneschal can wait no longer for that. */
	const inTime = (
		request: string,
		answer: Promise<Answer>,
		late: () => Answer = () => ({ status: "shown" }),
	): Promise<Answer> => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const slow = new Promise<Answer>((resolve) => {
			timer = setTimeout(() => resolve(late()), answerWithinMs);
		});
		const safe = answer.catch((error: unknown): Answer => {
			ctx.log("warn", "A request by voice failed", {
				request,
				error: (error as Error).message,
			});
			return refused(own("failed"));
		});
		return Promise.race([safe, slow]).finally(() => clearTimeout(timer));
	};
	return {
		invoke: async (command, args, person) => {
			const action = Object.hasOwn(ACTIONS, command)
				? ACTIONS[command]
				: undefined;
			if (!action) throw new Error(`No command ${command}`);
			const at = panel(person);
			return inTime(
				command,
				action.run(args, at),
				action.late && (() => action.late!(args, at)),
			);
		},
		accept: (offer) => inTime("offer.accept", acceptOffer(offer, panel())),
	};
}
