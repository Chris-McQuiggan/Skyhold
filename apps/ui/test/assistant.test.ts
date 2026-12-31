import {
	BUILTIN_WIDGET_TYPES,
	inProcessLauncher,
	type AssistantView,
	type ResolvedBand,
	type ResolvedSlot,
	type SatelliteReport,
} from "@skyhold/core";
import type {
	AssistantCharacter,
	AssistantState,
	PluginContext,
	PluginDefinition,
	VoiceWords,
} from "@skyhold/sdk";
import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLIENT } from "../src/bridge/useCore";
import AssistantPicture from "../src/widgets/assistant/AssistantPicture.vue";
import SpokenText from "../src/widgets/assistant/SpokenText.vue";
import { assistantPlace } from "../src/widgets/assistant/useAssistant";
import { mountApp, settle } from "./helpers";

const ui = { channel: "ui", source: "test" } as const;

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	document.body.innerHTML = "";
});

describe("where the assistant's words are shown", () => {
	const types = new Map(BUILTIN_WIDGET_TYPES.map((type) => [type.type, type]));
	/** A band of a row of elements, each with its share of the width. */
	const band = (
		row: Record<string, number>,
		more: Partial<ResolvedBand> = {},
	): ResolvedBand => {
		const total = Object.values(row).reduce((a, b) => a + b, 0);
		let left = 0;
		return {
			bandId: Object.keys(row).join("+"),
			zone: "stretch",
			role: "elements",
			topPx: 0,
			heightPx: 320,
			readOnlyPx: 0,
			grown: false,
			minHeightPx: 0,
			tooSmall: false,
			slots: Object.entries(row).map(([type, share]) => {
				const slot = {
					slotId: type,
					widgetId: type === "empty" ? null : type,
					left: left / total,
					width: share / total,
					scroll: false,
					contentHeightPx: 0,
					minWidthPx: 0,
				};
				left += share;
				return slot;
			}),
			...more,
		};
	};
	const place = (...bands: ResolvedBand[]) =>
		assistantPlace({ bands, canvasWidthPx: 1080 }, (slot: ResolvedSlot) =>
			types.get(slot.widgetId ?? ""),
		);
	const strip = band({ "status-strip": 1 }, { role: "status", heightPx: 120 });

	it("is over the element and what beside it is only there to be read", () => {
		expect(place(band({ clock: 3, weather: 2, assistant: 1 }))).toEqual({
			bandId: "clock+weather+assistant",
			left: 0,
			width: 1,
		});
		expect(place(band({ assistant: 1, empty: 2 }))).toMatchObject({ width: 1 });
	});

	it("never covers controls, or a camera", () => {
		const at = place(band({ lights: 1, assistant: 1, clock: 2 }));
		expect(at?.left).toBeCloseTo(0.25);
		expect(at?.width).toBeCloseTo(0.75);
		// What is left beside them is too narrow for words.
		expect(place(band({ cameras: 3, assistant: 1 }))).toBeNull();
		expect(place(band({ lights: 1, assistant: 3 }))).toEqual({
			bandId: "lights+assistant",
			left: 0.25,
			width: 0.75,
		});
	});

	it("is over the working layout's strip where no element has room", () => {
		expect(place(strip)).toEqual({ bandId: "status-strip", left: 0, width: 1 });
		expect(place(strip, band({ cameras: 3, assistant: 1 }))).toMatchObject({
			bandId: "status-strip",
		});
	});

	it("is not over a row that is hidden or too low", () => {
		const row = { clock: 3, assistant: 1 };
		expect(place(band(row, { suspended: true }))).toBeNull();
		expect(place(band(row, { heightPx: 60 }))).toBeNull();
		expect(place()).toBeNull();
	});
});

/** A panel with a voice assistant that does and says what a test wants. */
async function withAssistant() {
	let ctx: PluginContext | undefined;
	const assistant: PluginDefinition = {
		pluginId: "assistant",
		version: "0",
		provides: ["assistant.presence"],
		kinds: ["voice"],
		start: (c) => void (ctx = c),
	};
	const { wrapper, core } = await mountApp({
		pluginLauncher: inProcessLauncher({ assistant: () => assistant }),
	});
	core.plugins.add({
		instanceId: "assistant",
		pluginId: "assistant",
		entry: "in-process",
		settings: {},
		credentials: {},
		grants: [],
		dataDir: "",
	});
	await settle();
	const ROBIN = { name: "Robin", colour: "#2f8f83" };
	const text = (selector: string) => {
		const found = wrapper.find(selector);
		return found.exists() ? found.text().replace(/\s+/g, " ") : null;
	};
	return {
		wrapper,
		core,
		does: async (
			state: AssistantState,
			character: AssistantCharacter | undefined = ROBIN,
		) => {
			ctx!.publish("assistant.presence", { version: 1, state, character });
			await settle();
		},
		words: async (words: VoiceWords | null) => {
			ctx!.voice.words(words);
			await settle();
		},
		reach: async (ok: boolean) => {
			ctx!.health(ok ? "ok" : "degraded");
			await settle();
		},
		/** The card over the layout, the one in the dock, and the element. */
		card: () => text("[data-assistant-card]"),
		dock: () => text('[data-dock="assistant"]'),
		element: () => text('[data-widget-type="assistant"]'),
		light: () => wrapper.find("[data-assistant-light]").exists(),
	};
}

/** A panel whose hub is a voice satellite, with no voice plugin (ADR-048). */
async function withSatellite() {
	const { wrapper, core } = await mountApp();
	const asked: string[] = [];
	core.satellite.attach({
		listen: () => asked.push("listen"),
		stop: () => asked.push("stop"),
		hush: () => {},
		mute: (muted) => asked.push(muted ? "mute" : "unmute"),
		apply: () => {},
	});
	const does = async (patch: Partial<SatelliteReport> = {}) => {
		core.satellite.tell({
			ready: true,
			muted: false,
			state: "idle",
			ringing: false,
			...patch,
		});
		await settle();
	};
	await does();
	return {
		wrapper,
		does,
		asked,
		element: () => wrapper.get('[data-widget-type="assistant"]'),
		press: async (selector: string) => {
			await wrapper.get(selector).trigger("click");
			await settle();
		},
	};
}

describe("the hub's own voice satellite on the panel", () => {
	it("starts a request with a touch, and ends one", async () => {
		const s = await withSatellite();
		expect(s.element().get("button").attributes("aria-label")).toBe(
			"Talk to the assistant",
		);
		await s.press("[data-assistant-touch]");
		await s.does({ state: "speaking", said: "It is a long story." });
		expect(s.wrapper.get("[data-assistant-card]").text()).toContain(
			"It is a long story.",
		);
		await s.press("[data-assistant-card]");
		await s.press("[data-assistant-touch]");
		expect(s.asked).toEqual(["listen", "stop", "stop"]);
	});

	it("switches the microphone off and on, and says that it is off", async () => {
		const s = await withSatellite();
		await s.press("[data-assistant-microphone]");
		expect(s.element().text()).toContain("Microphone off");
		expect(s.element().find("button[data-assistant-touch]").exists()).toBe(
			false,
		);
		await s.press("[data-assistant-microphone]");
		expect(s.element().text()).not.toContain("Microphone off");
		expect(s.asked).toEqual(["mute", "unmute"]);
	});

	it("offers no touch while it cannot be used, or without one", async () => {
		const s = await withSatellite();
		await s.does({ ready: false });
		expect(s.element().text()).toContain("Not reachable right now");
		expect(s.element().find("button[data-assistant-touch]").exists()).toBe(
			false,
		);
		const other = await withAssistant();
		await other.does("idle");
		expect(
			other.wrapper.find('[data-widget-type="assistant"] button').exists(),
		).toBe(false);
	});
});

describe("the assistant on the panel", () => {
	it("shows who answers, and nothing else while nobody asks", async () => {
		const a = await withAssistant();
		await a.does("idle");
		expect(a.element()).toBe("Robin");
		expect([a.card(), a.dock(), a.light()]).toEqual([null, null, false]);
		await a.does("idle", undefined);
		expect(a.element()).toBe("Robin");
	});

	it("shows at once that it listens, then what it heard and what it says", async () => {
		const a = await withAssistant();
		await a.does("listening");
		expect(a.card()).toBe("RobinListening…");
		expect(a.light()).toBe(true);
		await a.does("thinking");
		await a.words({ heard: "Turn on the lights" });
		expect(a.card()).toBe("RobinThinking…“Turn on the lights”");
		await a.does("speaking");
		await a.words({ heard: "Turn on the lights", said: "Which room?" });
		expect(a.card()).toBe("Robin“Turn on the lights”Which room?");
		// A question asked back: it says so that it listens again.
		await a.does("listening");
		expect(a.card()).toBe("RobinListening…“Turn on the lights”Which room?");
		// Over the row with the element, not in the dock as well.
		const card = a.wrapper.get("[data-assistant-card]").element;
		expect(card.closest("[data-band-id]")?.getAttribute("data-band-id")).toBe(
			"glance",
		);
		expect(a.dock()).toBeNull();
		// Nothing was meant for it.
		await a.does("idle");
		await a.words(null);
		expect([a.card(), a.light()]).toEqual([null, false]);
	});

	it("shows only what it does while the words are not to be shown", async () => {
		const a = await withAssistant();
		a.core.settings.update({ assistantWords: false });
		await a.does("listening");
		await a.words({ heard: "Turn on the lights" });
		expect(a.card()).toBeNull();
		expect(a.element()).toBe("RobinListening…");
		expect(a.light()).toBe(true);
		// Without the element on the screen, the strip says who does what.
		await a.core.invoke("layout.apply", { layoutId: "working" }, ui);
		await settle();
		expect(a.card()).toBe("RobinListening…");
		expect(a.wrapper.text()).not.toContain("Turn on the lights");
	});

	it("moves to the dock while the layout is edited", async () => {
		const a = await withAssistant();
		await a.does("thinking");
		await a.words({ heard: "Turn on the lights" });
		await a.core.invoke("layout.edit", { active: true }, ui);
		await settle();
		expect(a.card()).toBeNull();
		expect(a.dock()).toBe("RobinThinking…“Turn on the lights”");
		await a.core.invoke("layout.edit", { active: false }, ui);
		await settle();
		expect(a.dock()).toBeNull();
		expect(a.card()).toContain("“Turn on the lights”");
	});

	it("says when it cannot be reached", async () => {
		const a = await withAssistant();
		await a.does("idle");
		await a.reach(false);
		expect(a.element()).toBe("RobinNot reachable right now");
	});

	it("speaks the display's language", async () => {
		const a = await withAssistant();
		await a.core.invoke("settings.update", { locale: "de-DE" }, ui);
		await a.does("thinking");
		await a.words({ heard: "Mach das Licht an" });
		expect(a.card()).toBe("RobinDenkt nach …„Mach das Licht an“");
	});
});

describe("the assistant's picture", () => {
	/** Pictures that are there once a test says so. */
	function pictures() {
		const waiting = new Map<string, { ok(): void; fail(): void }>();
		vi.stubGlobal(
			"Image",
			class {
				src = "";
				complete = false;
				naturalWidth = 0;
				decode() {
					return new Promise<void>((ok, fail) =>
						waiting.set(this.src, {
							ok: () => {
								this.complete = true;
								this.naturalWidth = 512;
								ok();
							},
							fail: () => fail(new Error("broken")),
						}),
					);
				}
			},
		);
		return async (url: string, how: "ok" | "fail" = "ok") => {
			waiting.get(url)![how]();
			await settle();
		};
	}
	const view = (picture?: string, pictures?: string[]): AssistantView => ({
		state: "idle",
		character: {
			name: "Robin",
			...(picture ? { picture } : {}),
			...(pictures ? { pictures } : {}),
		},
	});

	it("changes only once the next one can be drawn", async () => {
		const arrives = pictures();
		const wrapper = mount(AssistantPicture, {
			props: { view: view("/calm.webp") },
			global: { stubs: { transition: false } },
		});
		const shown = () =>
			wrapper.findAll(".who__face > img").map((i) => i.attributes("src"));
		expect(shown()).toEqual([]);
		expect(wrapper.find(".who__icon").exists()).toBe(true);
		await arrives("/calm.webp");
		expect(shown()).toContain("/calm.webp");
		await wrapper.setProps({ view: view("/smiling.webp") });
		expect(shown()).not.toContain("/smiling.webp");
		await arrives("/smiling.webp");
		expect(shown()).toContain("/smiling.webp");
		// Loaded before, so it is there at once.
		await wrapper.setProps({ view: view("/calm.webp") });
		expect(shown()).toContain("/calm.webp");
	});

	it("keeps another picture of theirs, but never somebody else's, when one is broken", async () => {
		const arrives = pictures();
		const theirs = ["/a-calm.webp", "/a-sad.webp"];
		const wrapper = mount(AssistantPicture, {
			props: { view: view(theirs[0], theirs) },
		});
		await arrives("/a-calm.webp");
		await wrapper.setProps({ view: view("/a-sad.webp", theirs) });
		await arrives("/a-sad.webp", "fail");
		expect(wrapper.get(".who__picture").attributes("src")).toBe("/a-calm.webp");
		await wrapper.setProps({ view: view("/b-calm.webp", ["/b-calm.webp"]) });
		await arrives("/b-calm.webp", "fail");
		expect(wrapper.find(".who__icon").exists()).toBe(true);
	});
});

describe("text that is spoken", () => {
	/** A box of 100 px in which a text of this many characters is as high as its size makes it. */
	function measured(length: number) {
		vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100);
		vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
			function (this: HTMLElement) {
				return Math.ceil(length / 20) * parseInt(this.style.fontSize, 10);
			},
		);
	}
	const says = (length: number, speaking: boolean, reducedMotion = false) => {
		measured(length);
		return mount(SpokenText, {
			props: { text: "x".repeat(length), sizes: [80, 50, 30], speaking },
			global: {
				provide: {
					[CLIENT as symbol]: {
						subscribe: (_path: string, listener: (v: unknown) => void) => {
							listener({ reducedMotion });
							return () => {};
						},
					},
				},
			},
		});
	};
	const size = (wrapper: ReturnType<typeof says>) =>
		(wrapper.element as HTMLElement).style.fontSize;

	it("is as large as fits", async () => {
		expect(size(says(20, true))).toBe("80px");
		expect(size(says(40, true))).toBe("50px");
		const three = says(60, true);
		await settle();
		expect(size(three)).toBe("30px");
		expect(three.classes()).toEqual(["spoken"]);
	});

	it("moves along once it is spoken, at about the pace of the voice", async () => {
		// 300 characters are 20 seconds; at the smallest size 100 of 450 px are seen.
		const long = says(300, false);
		await settle();
		expect(long.classes()).toEqual(["spoken", "spoken--cut"]);
		await long.setProps({ speaking: true });
		await settle();
		expect(long.classes()).toContain("spoken--moves");
		const { style } = long.element as HTMLElement;
		expect(style.getPropertyValue("--by")).toBe("-350px");
		expect(parseFloat(style.getPropertyValue("--after"))).toBeCloseTo(2.2, 1);
		expect(parseFloat(style.getPropertyValue("--lasts"))).toBeCloseTo(15.6, 1);
		// The voice was quicker: the text goes on to its end.
		await long.setProps({ speaking: false });
		await settle();
		expect(long.classes()).toContain("spoken--moves");
	});

	it("stands still with reduced motion", async () => {
		const long = says(300, true, true);
		await settle();
		expect(long.classes()).toEqual(["spoken", "spoken--cut"]);
	});
});
