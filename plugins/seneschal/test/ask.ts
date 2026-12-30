/** Asking for one of the plugin's actions, with the hub's answers given; for the tests of them. */
import type { VoiceApp, VoiceResult, VoiceState } from "@skyhold/sdk";
import { expect } from "vitest";
import manifest from "../package.json";
import type { Panel } from "../src/action";
import { ACTIONS } from "../src/actions";
import { ownedBy } from "../src/apps";
import { updatesFor } from "../src/offer";
import {
	ACTIONS as THEIRS,
	answerProblems,
	type Answer,
	type Command,
} from "./check";

export const EVERY = manifest.skyhold.commandRequests;
const app = (id: string, type: string, ...names: string[]): VoiceApp => ({
	id,
	type,
	names,
});
const searched = (...of: Parameters<typeof app>): VoiceApp => ({
	...app(...of),
	search: true,
});
const plays = (id: string, ...names: string[]): VoiceApp => ({
	...searched(id, id, ...names),
	finds: ["video"],
	plays: true,
});
export const APPS: VoiceApp[] = [
	app("agenda", "agenda", "Calendar"),
	app("lists", "lists", "Lists"),
	searched("cookery", "recipes", "Cookery"),
	searched("recipes", "recipes", "Recipes"),
	{
		...searched("tunes", "music", "Music", "songs"),
		finds: ["music", "book", "podcast"],
	},
	{
		...searched("spoken", "listen", "Sam's books"),
		finds: ["book", "podcast"],
	},
];
/** Two people's apps, which go by one name as well. */
export const TUBES = [
	plays("sams", "Sam's YouTube", "YouTube"),
	plays("alexs", "Alex's YouTube", "YouTube"),
];

export const ok = (value?: unknown): VoiceResult => ({ status: "ok", value });
export const not = (
	code: string,
	facts?: Record<string, string | number>,
): VoiceResult => ({
	status: "failed",
	code,
	message: "The core's own words, which are never said",
	...(facts ? { facts } : {}),
});

const stateWith = (state: Partial<VoiceState>): VoiceState => ({
	commands: EVERY,
	words: false,
	apps: APPS,
	...state,
});
export const updates = (state: Partial<VoiceState>) =>
	updatesFor(stateWith(state));
export const offered = (state: Partial<VoiceState> = {}) =>
	(updates(state)["commands.update"] as { commands: Command[] }).commands;
/** What there is nothing to do for now, by request, with what is then said. */
export const idle = (state: Partial<VoiceState>) =>
	(
		updates(state)["commands.availability"] as {
			outcomes: Record<string, { outcome: string }>;
		}
	).outcomes;

/** The hub, with its answers by command, for someone whose own these apps are; and what it was asked for. */
export function hubWith(
	answers: Record<string, VoiceResult>,
	state: Partial<VoiceState> = {},
	own: string[] = [],
) {
	const asked: Array<[string, object]> = [];
	const now = stateWith(state);
	const panel: Panel = {
		state: now,
		nameOf: (id) => now.apps?.find((one) => one.id === id)?.names[0],
		theirs: ownedBy(
			own.map((app) => ({ app, person: "p1" })),
			"p1",
		),
		ask: async (commandId, given) => {
			asked.push([commandId, given]);
			return answers[commandId] ?? ok();
		},
	};
	return { asked, panel };
}

/** Ask for one, with the hub's answers by command; everything it says is checked. */
export async function run(
	id: string,
	args: Record<string, unknown> = {},
	answers: Record<string, VoiceResult> = {},
	state: Partial<VoiceState> = {},
	own: string[] = [],
) {
	const { asked, panel } = hubWith(answers, state, own);
	const read = new Set<string>();
	const watched = new Proxy(args, {
		get: (all, name) => (read.add(String(name)), all[String(name)]),
	});
	const action = ACTIONS[id]!;
	const command = offered().find((c) => c.id === id)!;
	// Seneschal says who asked only for these.
	expect(command.person === true || !own.length).toBe(true);
	const answer: Answer = await action.run(watched, panel);
	const late: Answer | undefined = action.late?.(watched, panel);
	for (const said of late ? [answer, late] : [answer])
		expect(answerProblems(command, said)).toEqual([]);
	// It uses nothing that Seneschal does not send with that request.
	expect(Object.keys(THEIRS.get(id)!.arguments ?? {})).toEqual(
		expect.arrayContaining([...read]),
	);
	return { asked, answer, late };
}
