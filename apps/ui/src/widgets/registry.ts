/**
 * Maps T1 widget types to components. Layout elements whose capability has no provider render
 * as placeholders only when the core shows them (development harness).
 */
import { defineAsyncComponent, type Component } from "vue";
import CalendarWidget from "./calendar/CalendarWidget.vue";
import AmbientTimers from "./AmbientTimers.vue";
import AssistantWidget from "./assistant/AssistantWidget.vue";
import CommuteWidget from "./CommuteWidget.vue";
import WeatherWidget from "./WeatherWidget.vue";
import UnknownWidget from "./UnknownWidget.vue";
import ClockWidget from "./ClockWidget.vue";
import StatusStrip from "./StatusStrip.vue";
import LightsWidget from "./lights/LightsWidget.vue";
import ListsWidget from "./lists/ListsWidget.vue";
import RemindersWidget from "./reminders/RemindersWidget.vue";
import CamerasWidget from "./cameras/CamerasWidget.vue";
import NowPlayingWidget from "./music/NowPlayingWidget.vue";

const RecipeWidget = defineAsyncComponent(
	() => import("./recipe/RecipeWidget.vue"),
);
const DrawWidget = defineAsyncComponent(() => import("./DrawWidget.vue"));
const MusicWidget = defineAsyncComponent(
	() => import("./music/MusicWidget.vue"),
);
const CastWidget = defineAsyncComponent(() => import("./cast/CastWidget.vue"));
const WebWidget = defineAsyncComponent(() => import("./web/WebWidget.vue"));
const WatchWidget = defineAsyncComponent(
	() => import("./watch/WatchWidget.vue"),
);
const ListenWidget = defineAsyncComponent(
	() => import("./listen/ListenWidget.vue"),
);
const PhotosWidget = defineAsyncComponent(
	() => import("./photos/PhotosWidget.vue"),
);

const COMPONENTS: Record<string, Component> = {
	clock: ClockWidget,
	"status-strip": StatusStrip,
	weather: WeatherWidget,
	assistant: AssistantWidget,
	photos: PhotosWidget,
	agenda: CalendarWidget,
	commute: CommuteWidget,
	"ambient-timers": AmbientTimers,
	"now-playing": NowPlayingWidget,
	music: MusicWidget,
	lists: ListsWidget,
	reminders: RemindersWidget,
	lights: LightsWidget,
	cameras: CamerasWidget,
	recipes: RecipeWidget,
	draw: DrawWidget,
	cast: CastWidget,
	watch: WatchWidget,
	listen: ListenWidget,
};

export function componentFor(type: string): Component {
	// T3 web widgets declared by plugin instances (ADR-033): `web-<instanceId>-<key>`.
	if (type.startsWith("web-")) return WebWidget;
	return COMPONENTS[type] ?? UnknownWidget;
}

/** Element types that open their full widget when tapped (design 8.1). */
export const OPENS_FULL_WIDGET: Record<string, string> = {
	agenda: "agenda",
	lists: "lists",
	reminders: "reminders",
	cameras: "cameras",
};
