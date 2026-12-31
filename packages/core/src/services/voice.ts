/**
 * Voice assistants (ADR-047): the only way in for a request made by voice, and what each assistant is
 * told, so that it offers only what the hub can do now.
 *
 * A plugin of kind `voice` asks for a command for someone who spoke. It runs on the `voice` channel
 * with that instance's grants, which the command registry checks. What there is then to look at also
 * wakes the display: an app as soon as it opens or moves on, or a timer.
 *
 * `VoiceState` goes to an assistant as it starts, and again whenever it changes. Each part of it is
 * there only with a grant for a command that needs it, and it says neither which app is open nor
 * what plays. What an assistant says of itself is for `assistant.ts`.
 */
import type { VoiceApp, VoiceNamed, VoiceState } from "@skyhold/sdk";
import type { Clock } from "../clock";
import type { CommandRegistry, CommandResult } from "../commands/registry";
import type { CoreEvent, EventBus } from "../events";
import type { PluginHost } from "../plugins/host";
import type { StatePath, StateTree } from "../state";
import type { WidgetService } from "../widgets/service";
import type { HubMedia } from "./media-session";
import type { OpenRecipe } from "./open-recipe";

export interface VoiceSources {
	state: StateTree;
	events: EventBus;
	clock: Clock;
	commands: CommandRegistry;
	plugins: PluginHost;
	widgets: WidgetService;
	media: HubMedia;
	/** The recipe on the screen, and the timers offered with it. */
	recipe: Pick<OpenRecipe, "stage" | "offers">;
	/** What is on the screen to choose from. */
	results: () => VoiceNamed[];
	/** The lists that a Lists app shows. */
	lists: (configured: string) => VoiceNamed[];
	/** The timers that ring now, and whether the doorbell or another alarm sounds. */
	sounding: () => { timers: string[]; notifications: boolean };
	/** What a widget type is called in a language: as the panel shows it, then in other words. */
	typeNames: (type: string, locale: string) => readonly string[];
}

/** Changes this close together are told once. */
const SETTLE_MS = 150;

/** The state behind what an assistant is told. */
const WATCHED: StatePath[] = [
	"settings.core",
	"settings.widgets",
	"widgets.available",
	"widgets.instances",
	"widgets.results",
	"widgets.webStatus",
	"plugins.byInstance",
	"media.web",
	"media.video",
	"media.cast",
	"media.hubPlayer",
	"media.cleared",
	"presence.satellite",
	"timers.items",
	"timers.suggestions",
	"notifications.active",
	"notifications.ringing",
	"notifications.chime",
];

/** What these leave on the screen is there to be looked at. An app says itself that it is. */
const WAKING = new Set(["timer.suggestion.accept"]);
/** Who asks for a command by voice, before the assistant's instance. */
const BY_VOICE = "voice:";

const ENGLISH = "en-GB";
const same = (name: string) => name.trim().toLocaleLowerCase();

export class VoiceService {
	/** What each assistant was last told. */
	private readonly told = new Map<string, string>();
	private timer: unknown = undefined;
	private readonly unsubscribe: Array<() => void>;

	constructor(private readonly s: VoiceSources) {
		const shown = ({ data }: CoreEvent) => {
			if ((data as { source: string }).source.startsWith(BY_VOICE)) this.wake();
		};
		this.unsubscribe = [
			...WATCHED.map((path) =>
				s.state.subscribe(path, () => this.schedule(), { immediate: false }),
			),
			s.events.on("widget.opened", shown),
			s.events.on("widget.focused", shown),
		];
	}

	/** Run a command that an assistant asks for, for someone who spoke. */
	async invoke(
		instanceId: string,
		commandId: string,
		args: unknown,
	): Promise<CommandResult> {
		const result = await this.s.commands.invoke(commandId, args, {
			channel: "voice",
			source: `${BY_VOICE}${instanceId}`,
			pluginInstanceId: instanceId,
		});
		if (result.status === "ok" && WAKING.has(commandId)) this.wake();
		return result;
	}

	private wake(): void {
		void this.s.commands.invoke(
			"display.wake",
			{},
			{ channel: "ui", source: "core:voice" },
		);
	}

	/** An assistant has started: tell it how things are. */
	greet(instanceId: string): void {
		this.told.delete(instanceId);
		this.tell(instanceId);
	}

	dispose(): void {
		for (const off of this.unsubscribe) off();
		this.s.clock.clearTimeout(this.timer);
		this.timer = undefined;
	}

	private schedule(): void {
		if (this.timer !== undefined) return;
		if (!this.s.plugins.ofKind("voice").length) return;
		this.timer = this.s.clock.setTimeout(() => {
			this.timer = undefined;
			for (const id of this.s.plugins.ofKind("voice")) this.tell(id);
		}, SETTLE_MS);
	}

	private tell(instanceId: string): void {
		const state = this.stateFor(instanceId);
		const text = JSON.stringify(state);
		if (this.told.get(instanceId) === text) return;
		this.told.set(instanceId, text);
		this.s.plugins.notify(instanceId, "voice.state", state);
	}

	private stateFor(instanceId: string): VoiceState {
		const { commands, plugins, widgets, media, recipe } = this.s;
		const allowed = Object.entries(commands.exposureTable()).flatMap(
			([id, channels]) =>
				channels.includes("voice") && plugins.isGranted(instanceId, id)
					? [id]
					: [],
		);
		const may = (id: string) => allowed.includes(id);
		const state: VoiceState = {
			commands: allowed,
			words: this.s.state.get("settings.core").assistantWords,
			...(this.s.state.get("presence.satellite") ? { endsWait: true } : {}),
		};
		if (may("widget.open")) {
			state.apps = this.apps();
			const lists = state.apps.find(({ type }) => type === "lists");
			state.lists = lists ? this.s.lists(lists.id) : [];
		}
		if (may("widget.close")) state.appOpen = widgets.openApps().length > 0;
		if (may("recipe.step") || may("recipe.read")) state.recipe = recipe.stage();
		if (may("results.open")) state.results = this.s.results();
		if (may("timer.suggestion.accept")) state.offers = recipe.offers();
		if (allowed.some((id) => id.startsWith("media.") || id === "audio.volume"))
			state.media = {
				playing: media.playing(),
				paused: media.paused(),
				muted: media.muted(),
			};
		if (may("timer.dismiss") || may("notify.silence")) {
			const { timers, notifications } = this.s.sounding();
			state.sounding = {
				timers: may("timer.dismiss") ? timers : [],
				notifications: may("notify.silence") && notifications,
			};
		}
		return state;
	}

	/**
	 * What Apps offers, by the names people may use: the one on screen first. An app also answers to its
	 * type's names, here and in English, for when it was renamed or the assistant knows no other
	 * language, and a web app to those that its plugin gives it. A name that another app has on screen
	 * is only that one's, and the type's names are those of the household's own app where that shows the
	 * same. Several apps may still share a name: "the audiobooks" are Sam's and Alex's.
	 */
	private apps(): VoiceApp[] {
		const { locale } = this.s.state.get("settings.core");
		const { widgets } = this.s;
		const ofType = (type: string) => {
			const web = widgets.widgetType(type)?.web?.decl;
			return web
				? [web.name, ...(web.names ?? [])]
				: [locale, ENGLISH].flatMap((l) => this.s.typeNames(type, l));
		};
		const offered = widgets.offeredApps().map((w) => ({
			...w,
			shown: w.name ?? ofType(w.type)[0] ?? w.type,
			sameAs: widgets.sameAs(w),
		}));
		const taken = new Set(offered.map((w) => same(w.shown)));
		return offered.map((w) => {
			const others = w.sameAs
				? []
				: ofType(w.type).filter((name) => !taken.has(same(name)));
			const search = widgets.searchOf(w);
			return {
				id: w.id,
				type: w.type,
				names: [w.shown, ...new Map(others.map((n) => [same(n), n])).values()],
				...(search ? { search: true as const, ...search } : {}),
				...(w.sameAs ? { sameAs: w.sameAs } : {}),
			};
		});
	}
}
