import type {
	AssistantCharacter,
	AssistantState,
	PluginContext,
	PluginDefinition,
	PluginKind,
	VoiceState,
	VoiceWords,
} from "@skyhold/sdk";
import { vi } from "vitest";
import { createCore, type Core, type CoreOptions } from "../src/core";
import type { Clock } from "../src/clock";

export const fakeClock = (): Clock => ({
	now: () => Date.now(),
	setTimeout: (fn, ms) => setTimeout(fn, ms),
	clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
});

export function makeCore(options: CoreOptions = {}) {
	if (!vi.isFakeTimers())
		vi.useFakeTimers({ now: new Date("2026-11-21T07:42:00Z") });
	const core = createCore({
		clock: fakeClock(),
		logSink: () => {},
		persistDelayMs: 10,
		...options,
	});
	core.start();
	return core;
}

/** Publish a stand-in for another service's state: a test fills in only what it reads. */
export function fakeState(core: Core, path: string, value: unknown): void {
	core.state.set(path, value);
}

export const ui = { channel: "ui", source: "ui" } as const;
export const mqtt = { channel: "mqtt", source: "mqtt:test-client" } as const;

/** Add an instance of a plugin the test's launcher knows, with these host grants. */
export function addPlugin(
	core: Core,
	pluginId: string,
	grants: string[] = [],
	instanceId = pluginId,
	restricted = false,
): void {
	core.plugins.add({
		instanceId,
		pluginId,
		entry: "in-process",
		settings: {},
		credentials: {},
		grants,
		dataDir: `/tmp/${instanceId}`,
		...(restricted ? { restricted } : {}),
	});
}

/** A voice assistant (ADR-047) that asks for whatever a test says, and keeps what it is told. */
export function assistant(kinds: PluginKind[] = ["voice"]) {
	let ctx: PluginContext | undefined;
	let satellite: string | null | undefined;
	const told: VoiceState[] = [];
	return {
		definition: (): PluginDefinition => ({
			pluginId: "assistant",
			version: "1",
			provides: ["assistant.presence"],
			kinds,
			start(c) {
				ctx = c;
				c.voice.onState((s) => told.push(s));
			},
		}),
		told,
		/** What it was told last. */
		now: () => told.at(-1),
		/** "ok", or why not. */
		async say(commandId: string, args: object = {}): Promise<string> {
			const r = await this.ask(commandId, args);
			if (r.status === "failed") return r.code;
			return r.status === "rejected" ? r.reason : r.status;
		},
		ask: (commandId: string, args: object = {}) =>
			ctx!.voice.invoke(commandId, args),
		/** What it does now, and who answers. */
		does: (state: AssistantState, character?: AssistantCharacter) =>
			ctx!.publish("assistant.presence", {
				version: 1,
				state,
				character,
				satellite,
			}),
		/** Which satellite is the panel's own. */
		has(id: string | null) {
			satellite = id;
			this.does("idle");
		},
		words: (words: VoiceWords | null) => ctx!.voice.words(words),
		wait: (ms: number) => ctx!.voice.wait(ms),
		/** Whether it reaches whatever it speaks for. */
		reach: (ok: boolean) => ctx!.health(ok ? "ok" : "degraded"),
		/** As a plugin's own request, not a person's. */
		asPlugin: (commandId: string, args: object = {}) =>
			ctx!.invoke(commandId, args),
	};
}
