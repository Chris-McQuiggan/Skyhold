/**
 * Seneschal plugin (docs/plugins/seneschal.md): makes the panel one of Seneschal's displays, so
 * that people can ask it for things by voice (ADR-047). It offers what voice may do here and
 * carries out each request with the hub's own commands, on the hub's voice channel. It tells the hub
 * who answers where the panel is, what they do, and what was heard and is said.
 */
import {
	hubReasons,
	imageType,
	invalidSettings,
	type MediaHandler,
	type PluginContext,
	type PluginDefinition,
	type ProbeParams,
	type ProbeResult,
	type VoiceState,
} from "@skyhold/sdk";
import { getSecure } from "@skyhold/sdk/secure-socket";
import { own, refused, type Answer, type Panel } from "./action";
import { acceptOffer, ACTIONS } from "./actions";
import {
	Connection,
	problemOf,
	TIMES,
	type ConnectionOptions,
	type Times,
} from "./connection";
import { Presence } from "./presence";
import { parseSettings, type Settings } from "./settings";
import {
	openSurface,
	PROTOCOLS,
	REFUSED,
	SurfaceError,
	type Hello,
	type Welcome,
} from "./surface";
import { NAMESPACE, reason, tested } from "./text";
import packageJson from "../package.json";

export const PLUGIN_ID = "seneschal";
export const VERSION = packageJson.version;

/** The most that a picture of Seneschal's may be. */
const MAX_PICTURE_BYTES = 1024 * 1024;
/** A picture never changes: another one has another path. */
const PICTURE_MAX_AGE = 30 * 86_400;

/** Who this display is. Seneschal keeps its settings for it by the instance name. */
const helloFrom = (hubId: string, shows: string[]): Hello => ({
	protocols: PROTOCOLS,
	instance: hubId.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 64) || "skyhold",
	namespace: NAMESPACE,
	capabilities: ["display", ...shows],
	software: `Skyhold, plugin ${VERSION}`,
});
/**
 * It shows who answers and makes way for them with its sound. The words it asks for only while the hub
 * shows them: Seneschal sends none otherwise.
 */
const shownWith = (state: VoiceState) => [
	"avatar",
	"media",
	...(state.words ? ["captions"] : []),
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
				...createRequests(ctx, () => state, times.answerWithinMs),
				notice: (method, params) => presence.receive(method, params),
				gone: () => presence.quiet(),
			});
			void connection.connect();
		});
	}

	return {
		pluginId: PLUGIN_ID,
		version: VERSION,
		provides: ["assistant.presence"],
		kinds: ["voice"],
		media: (request) => picture(request),
		start,
		stop: () => connection?.stop(),
		probe,
	};
}

/** Fetches a character's pictures from Seneschal, as only this panel's pairing may. */
function createPictures(
	{ url, fingerprint }: Settings,
	token: string,
	pathOf: (ref: string) => string | undefined,
): MediaHandler {
	return async ({ ref }) => {
		const path = pathOf(ref);
		if (!path) return null;
		const body = await getSecure(`${url.replace(/^wss:/, "https:")}${path}`, {
			fingerprint,
			headers: { Authorization: `Bearer ${token}` },
			maxBytes: MAX_PICTURE_BYTES,
		});
		const contentType = imageType(body);
		return contentType && { contentType, body, maxAge: PICTURE_MAX_AGE };
	};
}

/** Carries out Seneschal's requests with the hub's commands. */
function createRequests(
	ctx: PluginContext,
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
	const panel = (): Panel => {
		const state = current();
		return {
			state,
			nameOf: (id) => state.apps?.find((app) => app.id === id)?.names[0],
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
		invoke: async (command, args) => {
			const action = Object.hasOwn(ACTIONS, command)
				? ACTIONS[command]
				: undefined;
			if (!action) throw new Error(`No command ${command}`);
			const at = panel();
			return inTime(
				command,
				action.run(args, at),
				action.late && (() => action.late!(args, at)),
			);
		},
		accept: (offer) => inTime("offer.accept", acceptOffer(offer, panel())),
	};
}

/** Test connection (ADR-031): connect with unsaved settings, say hello, and leave. */
async function probe(params: ProbeParams): Promise<ProbeResult> {
	const { token } = params.credentials;
	if (!params.settings.url || !token)
		return invalidSettings(reason("notPaired").text);
	let settings: Settings;
	try {
		settings = parseSettings(params.settings);
	} catch (error) {
		return invalidSettings((error as Error).message);
	}
	try {
		const surface = await openSurface({
			settings,
			token,
			hello: helloFrom(params.hubId ?? "", []),
		});
		surface.close();
		return { ok: true, message: describe(surface.welcome) };
	} catch (error) {
		if (error instanceof SurfaceError && error.code === REFUSED.connected)
			return { ok: true, message: tested("inUse") };
		const { code, why } = problemOf(error);
		return {
			ok: false,
			code,
			message:
				code === "timeout" || code === "unreachable" ? tested(code) : why.text,
		};
	}
}

/** Seneschal's version, and where it has this panel. */
function describe({ core, place }: Welcome): string {
	const area = place?.area?.name;
	const satellite = place?.satellite?.name;
	return [
		tested("connected", { version: core }),
		...(area ? [tested("room", { area })] : []),
		...(satellite ? [tested("satellite", { satellite })] : []),
		...(area || satellite ? [] : [tested("noPlace")]),
	].join(" ");
}
