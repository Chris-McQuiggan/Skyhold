/**
 * A fake voice assistant for the browser development harness: with `?assistant` in the address,
 * someone talks with it again and again, so that what the panel shows meanwhile can be worked on. With
 * `?satellite` the hub has a voice satellite of its own (ADR-048), which answers a touch.
 */
import type { Core, SatelliteReport } from "@skyhold/core";
import type { AssistantState, PluginDefinition } from "@skyhold/sdk";

const ASSISTANT = { name: "Robin", colour: "#2f8f83" };
const TALK = [
	{ heard: "Turn on the kitchen lights", said: "The kitchen lights are on." },
	{
		heard: "What's the weather like tomorrow?",
		said: "Dry and bright, with twelve degrees in the afternoon. It turns colder in the evening, so take a coat if you are out late.",
	},
	{ heard: "Set a timer", said: "For how long?" },
];
const PAUSE_MS = 8_000;

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

export function fakeAssistantPlugin(): PluginDefinition {
	return {
		pluginId: "dev-assistant",
		version: "0",
		provides: ["assistant.presence"],
		kinds: ["voice"],
		start(ctx) {
			const now = (state: AssistantState) =>
				ctx.publish("assistant.presence", {
					version: 1,
					state,
					character: ASSISTANT,
				});
			now("idle");
			if (!new URLSearchParams(location.search).has("assistant")) return;
			void (async () => {
				for (let i = 0; ; i++) {
					const { heard, said } = TALK[i % TALK.length]!;
					await wait(PAUSE_MS);
					now("listening");
					await wait(2_500);
					now("thinking");
					ctx.voice.words({ heard });
					await wait(1_500);
					ctx.voice.words({ heard, said });
					now("speaking");
					await wait(1_000 + 60 * said.length);
					now("idle");
				}
			})();
		},
	};
}

export function fakeSatellite(core: Core): void {
	if (!new URLSearchParams(location.search).has("satellite")) return;
	const IDLE: SatelliteReport = {
		ready: true,
		muted: false,
		state: "idle",
		ringing: false,
	};
	let asked = 0;
	const tell = (patch: Partial<SatelliteReport> = {}) =>
		core.satellite.tell({ ...IDLE, ...patch });
	core.satellite.attach({
		listen: () => {
			const mine = ++asked;
			const { heard, said } = TALK[mine % TALK.length]!;
			void (async () => {
				const steps: Array<[Partial<SatelliteReport>, number]> = [
					[{ state: "listening" }, 2_500],
					[{ state: "thinking", heard }, 1_500],
					[{ state: "speaking", heard, said }, 1_000 + 60 * said.length],
					[{ heard, said }, 0],
				];
				for (const [step, ms] of steps) {
					if (mine !== asked) return;
					tell(step);
					await wait(ms);
				}
			})();
		},
		stop: () => {
			asked++;
			tell();
		},
		hush: () => {},
		mute: () => {},
		apply: () => {},
	});
	tell();
}
