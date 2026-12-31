/**
 * The voice assistant on the screen (ADR-047). What it does comes from the core
 * (`presence.assistant`); where that is shown is decided here.
 *
 * The Assistant element shows who answers. While something is asked and answered, a card holds
 * what was heard and what is said, large enough to be read from across the room: over the element
 * and what stands beside it only to be read, or over the working layout's strip. Where neither is
 * on the screen, and in edit mode, the dock has it.
 */
import type {
	AssistantView,
	ResolvedLayout,
	ResolvedSlot,
	SatelliteView,
	WidgetInstance,
	WidgetType,
} from "@skyhold/core";
import { computed, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../../bridge/useCore";
import { useSettings } from "../../settings";
import { loadPicture } from "./pictures";

/** Part of a band, as fractions of its width. */
export interface AssistantPlace {
	bandId: string;
	left: number;
	width: number;
}

/** Narrower or lower than this, a card holds no words that are read from a distance. */
const CARD_MIN_WIDTH_PX = 560;
const CARD_MIN_HEIGHT_PX = 96;
/** What a band's slots leave free at its sides (LayoutCanvas). */
const BAND_MARGINS_PX = 32;

const isAssistant = (type: WidgetType | undefined) =>
	type?.type === "assistant";
/** What suits the stretch zone, where nothing is in reach, is only there to be read. */
const onlyRead = (type: WidgetType | undefined) =>
	type?.element?.recommendedZones.includes("stretch") === true;

/** Where on this layout the card goes; null: nowhere, so the dock has it. */
export function assistantPlace(
	layout: Pick<ResolvedLayout, "bands" | "canvasWidthPx">,
	typeOf: (slot: ResolvedSlot) => WidgetType | undefined,
): AssistantPlace | null {
	const widthPx = layout.canvasWidthPx - BAND_MARGINS_PX;
	const bands = layout.bands.filter(
		(band) => !band.suspended && band.heightPx >= CARD_MIN_HEIGHT_PX,
	);
	for (const { bandId, slots } of bands) {
		const at = slots.findIndex((slot) => isAssistant(typeOf(slot)));
		if (at < 0) continue;
		const free = (slot: ResolvedSlot | undefined) =>
			!!slot && (!slot.widgetId || onlyRead(typeOf(slot)));
		let first = at;
		let last = at;
		while (free(slots[first - 1])) first--;
		while (free(slots[last + 1])) last++;
		const { left } = slots[first]!;
		const width = slots[last]!.left + slots[last]!.width - left;
		if (width * widthPx >= CARD_MIN_WIDTH_PX) return { bandId, left, width };
	}
	const strip = bands.find((band) => band.role === "status");
	return strip ? { bandId: strip.bandId, left: 0, width: 1 } : null;
}

export const useAssistantView = () =>
	useCoreState<AssistantView | null>("presence.assistant", null);

/**
 * The hub's own voice satellite (ADR-048), null without one: a touch starts a request or ends the one
 * going on, and its microphone can be switched off.
 */
export function useSatellite() {
	const satellite = useCoreState<SatelliteView | null>(
		"presence.satellite",
		null,
	);
	const view = useAssistantView();
	const invoke = useInvoke();
	const busy = computed(() => !!view.value && view.value.state !== "idle");
	return {
		satellite,
		busy,
		/** There is something for a touch to do. */
		touchable: computed(
			() =>
				satellite.value?.ready === true &&
				(busy.value || satellite.value.microphone),
		),
		touch: () => invoke(busy.value ? "satellite.stop" : "satellite.listen", {}),
		setMicrophone: (on: boolean) => invoke("satellite.microphone", { on }),
	};
}

/** Their own colour, for decoration only: `--who`. */
export const whoStyle = (view: AssistantView | null) => ({
	"--who": view?.character?.colour ?? "var(--sky-accent)",
});

/** The card, while there is one: over the layout, or in the dock. */
export function useAssistantCard() {
	const view = useAssistantView();
	const settings = useSettings();
	const layout = useCoreState<ResolvedLayout | null>("layout.resolved", null);
	const instances = useCoreState<Record<string, WidgetInstance>>(
		"widgets.instances",
		{},
	);
	const types = useCoreState<Record<string, WidgetType>>("widgets.types", {});
	const editing = useCoreState<object | null>("layout.editing", null);
	const typeOf = (slot: ResolvedSlot) =>
		slot.widgetId
			? types.value[instances.value[slot.widgetId]?.type ?? ""]
			: undefined;

	const shownByElement = computed(
		() =>
			!editing.value &&
			(layout.value?.bands ?? []).some(
				(band) =>
					!band.suspended &&
					band.slots.some((slot) => isAssistant(typeOf(slot))),
			),
	);
	const place = computed(() =>
		layout.value && !editing.value
			? assistantPlace(layout.value, typeOf)
			: null,
	);
	const card = computed(() => {
		const now = view.value;
		if (!now || now.words) return now;
		if (now.state === "idle") return null;
		// Words may follow: the card is there at once, so that people see they were heard.
		const awaited = settings.value.assistantWords && now.state !== "speaking";
		return awaited || !shownByElement.value ? now : null;
	});
	// Every expression is here before the first of them is needed.
	watch(
		() => view.value?.character?.pictures,
		(pictures) => pictures?.forEach((url) => void loadPicture(url)),
		{ immediate: true },
	);
	return {
		inLayout: computed(() =>
			card.value && place.value
				? { view: card.value, place: place.value }
				: null,
		),
		inDock: computed(() => (place.value ? null : card.value)),
	};
}

/** What there is to read of it. */
export function useAssistantText(view: () => AssistantView | null) {
	const { t } = useI18n();
	const name = computed(
		() => view()?.character?.name ?? t("widgets.assistant"),
	);
	const state = computed(() => {
		const now = view();
		if (!now) return "";
		if (now.lost) return t("widgets.assistantView.lost");
		return now.state === "idle" ? "" : t(`widgets.assistantView.${now.state}`);
	});
	const heard = computed(() => {
		const words = view()?.words?.heard;
		return words ? t("widgets.assistantView.heard", { words }) : "";
	});
	const said = computed(() => view()?.words?.said ?? "");
	return {
		name,
		state,
		/** The one thing to read first: what is said, or what was heard until then. */
		main: computed(() => said.value || heard.value || state.value),
		/** What was heard, above what is said. */
		above: computed(() => (said.value ? heard.value : "")),
		/** What they do, where words are read first. That they speak needs no saying beside what they say. */
		aside: computed(() => {
			const speaks = !!said.value && view()?.state === "speaking";
			return (heard.value || said.value) && !speaks ? state.value : "";
		}),
	};
}
