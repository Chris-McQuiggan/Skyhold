/**
 * Seneschal plugin (docs/plugins/seneschal.md): makes the panel one of Seneschal's displays, so
 * that people can ask it for things by voice (ADR-047). It offers what voice may do here and
 * carries out each request with the hub's own commands, on the hub's voice channel. It is a
 * voice assistant to the hub and provides no data.
 */
import {
	hubReasons,
	invalidSettings,
	type PluginContext,
	type PluginDefinition,
	type ProbeParams,
	type ProbeResult,
	type VoiceState,
} from "@skyhold/sdk";
import { ACTIONS, type Answer, type Panel } from "./actions";
import { Connection, problemOf, TIMES, type Times } from "./connection";
import { parseSettings, type Settings } from "./settings";
import {
	openSurface,
	PROTOCOLS,
	REFUSED,
	SurfaceError,
	type Hello,
	type Welcome,
} from "./surface";
import { NAMESPACE, ownKey, reason, tested } from "./text";
import packageJson from "../package.json";

export const PLUGIN_ID = "seneschal";
export const VERSION = packageJson.version;

/** Who this display is. Seneschal keeps its settings for it by the instance name. */
const helloFrom = (hubId: string): Hello => ({
	protocols: PROTOCOLS,
	instance: hubId.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 64) || "skyhold",
	name: "Skyhold",
	namespace: NAMESPACE,
	capabilities: ["display"],
	software: `Skyhold, plugin ${VERSION}`,
});

export function createSeneschalPlugin(
	faster: Partial<Times> = {},
): PluginDefinition {
	const times: Times = { ...TIMES, ...faster };
	let connection: Connection | null = null;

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
		let state: VoiceState | null = null;
		connection = new Connection({
			ctx,
			settings,
			token,
			hello: helloFrom(ctx.hubId),
			times,
			state: () => state,
			invoke: createInvoke(ctx, () => state, times.answerWithinMs),
		});
		ctx.voice.onState((next) => {
			state = next;
			connection?.tell();
		});
		void connection.connect();
	}

	return {
		pluginId: PLUGIN_ID,
		version: VERSION,
		provides: [],
		kinds: ["voice"],
		start,
		stop: () => connection?.stop(),
		probe,
	};
}

/** Carries out Seneschal's requests with the hub's commands. */
function createInvoke(
	ctx: PluginContext,
	current: () => VoiceState | null,
	answerWithinMs: number,
) {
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
	return async (
		command: string,
		args: Record<string, unknown>,
	): Promise<Answer> => {
		const state = current();
		const action = Object.hasOwn(ACTIONS, command)
			? ACTIONS[command]
			: undefined;
		if (!action || !state) throw new Error(`No command ${command}`);
		const panel: Panel = {
			state,
			nameOf: (id) => state.apps?.find((app) => app.id === id)?.names[0],
			ask,
		};
		let late: ReturnType<typeof setTimeout> | undefined;
		const answer = action.run(args, panel).catch((error: unknown): Answer => {
			ctx.log("warn", "A request by voice failed", {
				command,
				error: (error as Error).message,
			});
			return { status: "refused", outcome: ownKey("failed") };
		});
		const slow = new Promise<Answer>((resolve) => {
			late = setTimeout(() => resolve({ status: "shown" }), answerWithinMs);
		});
		return Promise.race([answer, slow]).finally(() => clearTimeout(late));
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
			hello: helloFrom(params.hubId ?? ""),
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
