<script setup lang="ts">
/**
 * Widget frame (design 4.2): an error boundary and one compact control bar of fixed height at
 * the bottom of the frame, so every control stays in the band's own reach zone even when the
 * widget has grown or expanded upwards. The bar holds the title, a hold indicator, and Start
 * over, Minimise, Expand and Close. Layout elements (clock, calendar, ...) have no bar.
 *
 * An app's own tabs and navigation stand in a column at the inline start (`useSideNav`), so the
 * content keeps the frame's height. A short app frame (a small shared zone) also turns the bar
 * into a rail of icon buttons at the inline end, and while its keyboard is open the rail steps aside so the keyboard has the full
 * width, in three rows where that keeps the keys their full size (`SkyKeyboard` `compact`).
 *
 * An element set to scroll (ADR-024) is laid out at least at its content height inside a scroll
 * container: its type's declared minimum, or the height it reports when that varies with the
 * data (`useContentHeight`). It scrolls as everything else does (`SkyScrollArea`), and returns to the top after the idle period, so a glance starts from the same place.
 */
import {
	DEFAULT_IDLE_POLICY,
	type ResolvedBand,
	type ResolvedSlot,
	type WidgetInstance,
	type WidgetType,
} from "@skyhold/core";
import {
	SkyButton,
	SkyIcon,
	SkyKeyboard,
	SkyScrollArea,
} from "@skyhold/ui-kit";
import {
	computed,
	defineComponent,
	h,
	onBeforeUnmount,
	onMounted,
	onErrorCaptured,
	provide,
	ref,
	shallowRef,
	toRef,
	watch,
} from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../bridge/useCore";
import { WIDGET_CONTEXT } from "../widgets/context";
import {
	FRAME_KEYBOARD,
	keyboardLayout,
	type KeyboardTarget,
} from "../keyboard";
import { configuredOf, useAppName, useApps } from "../dock/apps";
import { useSettings } from "../settings";

import { componentFor, OPENS_FULL_WIDGET } from "../widgets/registry";
import { forcedFailures } from "./failures";

const props = defineProps<{
	instance: WidgetInstance;
	type: WidgetType | undefined;
	band: ResolvedBand;
	slotGeometry?: ResolvedSlot;
	editing: boolean;
}>();

const { t } = useI18n();
const invoke = useInvoke();
const failed = ref(false);
const attempt = ref(0);
const { byId } = useApps();
const appName = useAppName();
/** An app's own name (ADR-029: "Sam's books"), or a layout element's type name. */
const name = computed(() => {
	const app = props.instance.element
		? undefined
		: byId(configuredOf(props.instance));
	return app ? appName(app) : t(`widgets.${props.instance.type}`);
});
const isApp = computed(() => !props.instance.element);
const expanded = computed(() => props.instance.expanded);
const contentKey = computed(
	() => `${props.instance.generation ?? 0}:${attempt.value}`,
);
const id = () => ({ widgetId: props.instance.id });
/** The height the element says its content needs now (a list that varies with the data). */
const reportedHeight = ref<number | null>(null);

// One keyboard per frame, docked to the bottom of this widget (design 4.2).
const settings = useSettings();
const keyboardTarget = shallowRef<KeyboardTarget | null>(null);
const layout = computed(() => keyboardLayout(settings.value.locale));
provide(FRAME_KEYBOARD, {
	target: keyboardTarget,
	open: (target) => (keyboardTarget.value = target),
	close: (target) => {
		if (!target || keyboardTarget.value === target) keyboardTarget.value = null;
	},
});

provide(WIDGET_CONTEXT, {
	instance: toRef(props, "instance"),
	type: toRef(props, "type"),
	options: computed(() => props.slotGeometry?.options ?? {}),
	readOnlyPx: computed(() => props.band.readOnlyPx),
	saveSnapshot: (snapshot) =>
		void invoke("widget.snapshot", { ...id(), snapshot }),
	setHold: (holds) => void invoke("widget.hold", { ...id(), holds }),
	reportContentHeight: (px) => (reportedHeight.value = px),
	// Defined below, with the frame's measurements; read only once mounted.
	sideNav: computed(() => sideNav.value),
});

onErrorCaptured((error) => {
	console.error(`Widget ${props.instance.id} failed`, error);
	failed.value = true;
	return false;
});

/** Renders the widget, or throws when a failure is being forced (development and tests). */
const Content = defineComponent({
	name: "WidgetContent",
	setup() {
		return () => {
			if (forcedFailures.has(props.instance.type))
				throw new Error(`Forced failure in ${props.instance.type}`);
			return h(componentFor(props.instance.type));
		};
	},
});

function retry() {
	failed.value = false;
	attempt.value++;
}

/**
 * A web widget's Back and Forward, in the page's own history: not every page offers them, and
 * there is no browser around it (ADR-033).
 */
const isWeb = computed(() => props.type?.tier === "T3");

// ---- Short frames -------------------------------------------------------------------------
/** Below this height the bar, a four-row keyboard and a field leave the content no room. */
const SHORT_FRAME_PX = 480;
/** The rail needs this much width beside the content. */
const RAIL_MIN_FRAME_PX = 600;
/** Three keyboard rows of up to 14 keys keep their touch size at this width. */
const COMPACT_KEYBOARD_PX = 900;
const HIT = 64;
const GAP = 8;
const frameEl = ref<HTMLElement | null>(null);
const frameSize = ref({ width: 0, height: 0 });
let frameObserver: ResizeObserver | undefined;
onMounted(() => {
	if (!frameEl.value || typeof ResizeObserver === "undefined") return;
	frameObserver = new ResizeObserver(([entry]) => {
		if (!entry) return;
		frameSize.value = {
			width: entry.contentRect.width,
			height: entry.contentRect.height,
		};
	});
	frameObserver.observe(frameEl.value);
});
onBeforeUnmount(() => frameObserver?.disconnect());
const short = computed(
	() =>
		isApp.value &&
		frameSize.value.height > 0 &&
		frameSize.value.height < SHORT_FRAME_PX &&
		frameSize.value.width >= RAIL_MIN_FRAME_PX,
);
/** Narrower than this, an app's navigation stays a strip at the bottom. */
const SIDE_NAV_MIN_FRAME_PX = 480;
/** An app's tabs and navigation go in a column at the inline start (useSideNav). */
const sideNav = computed(
	() =>
		isApp.value &&
		!(
			frameSize.value.width > 0 && frameSize.value.width < SIDE_NAV_MIN_FRAME_PX
		),
);
const compactKeyboard = computed(
	() => short.value && frameSize.value.width >= COMPACT_KEYBOARD_PX,
);
/**
 * The field being typed in stays in sight above the keyboard: the content is moved within the
 * frame (not the page, whose canvas is scaled) as far as the field needs, and back when the
 * keyboard closes.
 */
function keepFieldInSight() {
	const frame = frameEl.value;
	const content = frame?.querySelector<HTMLElement>(":scope > .frame__content");
	if (!content) return;
	if (!keyboardTarget.value) {
		content.scrollTop = 0;
		return;
	}
	const field = document.activeElement;
	if (!(field instanceof HTMLElement) || !content.contains(field)) return;
	const box = content.getBoundingClientRect();
	const at = field.getBoundingClientRect();
	// Client rects are on screen, scaled with the canvas; scrollTop is in layout px.
	const k = box.height > 0 ? content.clientHeight / box.height : 1;
	const below = (at.bottom - box.bottom) * k;
	const above = (box.top - at.top) * k;
	if (below > 0) content.scrollTop += Math.min(below + GAP, -above - GAP);
	else if (above > 0) content.scrollTop -= above + GAP;
}
watch([keyboardTarget, frameSize], () =>
	requestAnimationFrame(() => keepFieldInSight()),
);
/** Columns of icon buttons the rail needs, with Close on a row of its own below them. */
const railColumns = computed(() => {
	const buttons = 4 + (isWeb.value ? 4 : 0) + (props.instance.holds ? 1 : 0);
	const rows = Math.floor((frameSize.value.height - GAP) / (HIT + GAP));
	// One column where the buttons fit in it, more only where they do not.
	return Math.max(1, Math.ceil(buttons / Math.max(1, rows)));
});
const webStatus = useCoreState<{
	canGoBack?: boolean;
	canGoForward?: boolean;
	typing?: number | null;
} | null>(`widgets.webStatus.${props.instance.id}`, null);
function navigate(action: "back" | "forward" | "reload") {
	void invoke("web.navigate", { ...id(), action });
}

/**
 * The page's own fields type with the frame's keyboard. It opens when the shell says a field has
 * focus, and by the Keyboard button for a page whose field the shell cannot see.
 */
const webKeyboard: KeyboardTarget = {
	insert: (text) => void invoke("web.type", { ...id(), text }),
	backspace: () => void invoke("web.type", { ...id(), key: "Backspace" }),
	enter: () => void invoke("web.type", { ...id(), key: "Enter" }),
	enterLabel: t("widgets.webView.enter"),
};
const webTyping = computed(() => keyboardTarget.value === webKeyboard);
watch(
	() => webStatus.value?.typing ?? null,
	(typing) => {
		if (!isWeb.value) return;
		if (typing !== null) keyboardTarget.value = webKeyboard;
		else if (webTyping.value) keyboardTarget.value = null;
	},
);
function toggleWebKeyboard() {
	keyboardTarget.value = webTyping.value ? null : webKeyboard;
}

/** Start over: forget the widget's state and remount it, for example when it is stuck. */
function startOver() {
	failed.value = false;
	void invoke("widget.reset", id());
}

// ---- Scrolling (ADR-024) -------------------------------------------------------------------
const scrolls = computed(() => !isApp.value && !!props.slotGeometry?.scroll);
const scrollArea = ref<InstanceType<typeof SkyScrollArea> | null>(null);
let resetTimer: ReturnType<typeof setTimeout> | undefined;

function onScroll() {
	clearTimeout(resetTimer);
	resetTimer = setTimeout(
		() => scrollArea.value?.viewport?.scrollTo({ top: 0 }),
		DEFAULT_IDLE_POLICY.returnAfterMs,
	);
}
onBeforeUnmount(() => clearTimeout(resetTimer));

/**
 * Squeezed below its minimum by an open app (ADR-015): laid out at its minimum
 * height and drawn smaller. A transform, like the canvas's own scale, so the element's
 * measurements of itself still hold.
 */
const contentScale = computed(() => {
	const scale = props.slotGeometry?.scale;
	if (isApp.value || !scale || scale >= 1) return undefined;
	const size = `${100 / scale}%`;
	return {
		flex: "none",
		blockSize: size,
		inlineSize: size,
		transform: `scale(${scale})`,
		transformOrigin:
			getComputedStyle(document.documentElement).direction === "rtl"
				? "100% 0"
				: "0 0",
	};
});

/** The app a tap opens. Only an element's: an app's own taps never open another (ADR-029). */
const opensFull = computed(() =>
	isApp.value ? undefined : OPENS_FULL_WIDGET[props.instance.type],
);

/** Opens in the element's place, so it never replaces an app in another zone (design 4.2). */
function openFull() {
	if (opensFull.value && !props.editing)
		void invoke("widget.open", {
			type: opensFull.value,
			target: { zone: props.band.zone === "shared" ? "shared" : "adult" },
		});
}
</script>

<template>
	<article
		ref="frameEl"
		class="frame"
		:class="{
			'frame--app': isApp,
			'frame--element': !isApp,
			'frame--expanded': expanded,
			'frame--short': short,
		}"
		:data-widget-id="instance.id"
		:data-widget-type="instance.type"
		:aria-label="name"
		@pointerdown.capture="isApp && !editing && invoke('widget.focus', id())"
	>
		<div v-if="failed" class="frame__failed" role="alert">
			<SkyIcon name="alert" :size="48" />
			<p class="frame__failed-title">{{ t("common.unavailable", { name }) }}</p>
			<p class="frame__failed-hint">{{ t("common.unavailableHint") }}</p>
			<SkyButton icon="retry" :label="t('common.retry')" @click="retry" />
		</div>
		<div
			v-else
			class="frame__content"
			:class="{
				'frame__content--tappable': opensFull,
				'frame__content--scroll': scrolls,
			}"
			:style="contentScale"
			@click="openFull"
		>
			<SkyScrollArea
				v-if="scrolls"
				ref="scrollArea"
				class="frame__scroller"
				@scroll="onScroll"
			>
				<div
					class="frame__scrolled"
					:style="{
						blockSize: `max(100%, ${Math.max(
							slotGeometry?.contentHeightPx ?? 0,
							reportedHeight ?? 0,
						)}px)`,
					}"
				>
					<Content :key="contentKey" />
				</div>
			</SkyScrollArea>
			<Content v-else :key="contentKey" />
		</div>
		<SkyKeyboard
			v-if="keyboardTarget && !editing"
			class="frame__keyboard"
			:layout="layout"
			:compact="compactKeyboard"
			:enter-label="keyboardTarget.enterLabel"
			@key="keyboardTarget.insert($event)"
			@backspace="keyboardTarget.backspace()"
			@enter="keyboardTarget.enter()"
			@close="keyboardTarget = null"
		/>
		<!-- While a page's keyboard is open the bar steps aside, so a short band still leaves the page
		     a strip above the keyboard; the keyboard's own close brings it back. A page with no height
		     would be hidden and take no text. -->
		<footer
			v-if="isApp && !editing && !webTyping && !(short && keyboardTarget)"
			class="frame__bar"
			:style="short ? { '--rail-columns': railColumns } : undefined"
		>
			<span
				class="frame__title"
				:class="{ 'frame__title--bare': !instance.holds }"
			>
				<SkyIcon
					v-if="instance.holds"
					name="hold"
					:size="24"
					class="frame__hold"
					role="img"
					:aria-label="t('common.held', { name })"
				/>
				<span class="frame__name">{{ name }}</span>
			</span>
			<template v-if="isWeb">
				<SkyButton
					variant="quiet"
					icon="back"
					icon-only
					:label="t('common.back')"
					:disabled="!webStatus?.canGoBack"
					data-web-back
					@click="navigate('back')"
				/>
				<SkyButton
					variant="quiet"
					icon="forward"
					icon-only
					:label="t('common.forward')"
					:disabled="!webStatus?.canGoForward"
					data-web-forward
					@click="navigate('forward')"
				/>
				<!-- Beside Back and Forward, as in a browser, and drawn apart from Start over: this
				     keeps the page's sign-in and history, Start over forgets the widget's state. -->
				<SkyButton
					variant="quiet"
					icon="reload"
					icon-only
					:label="t('widgets.webView.reload')"
					data-web-reload
					@click="navigate('reload')"
				/>
				<SkyButton
					variant="quiet"
					icon="keyboard"
					icon-only
					:label="t('widgets.webView.keyboard')"
					:pressed="webTyping"
					data-web-keyboard
					@click="toggleWebKeyboard"
				/>
			</template>
			<SkyButton
				variant="quiet"
				icon="startOver"
				icon-only
				:label="t('common.startOver')"
				data-frame-start-over
				@click="startOver"
			/>
			<SkyButton
				variant="quiet"
				icon="minimise"
				icon-only
				:label="t('common.minimise')"
				@click="invoke('widget.minimise', id())"
			/>
			<SkyButton
				variant="quiet"
				:icon="expanded ? 'collapse' : 'expand'"
				icon-only
				:label="expanded ? t('common.restore') : t('common.expand')"
				@click="invoke('widget.fullscreen', id())"
			/>
			<!-- Close is labelled in the bar: it ends the widget, unlike Minimise, so it must be
			     plain. In the rail every control is an icon. -->
			<SkyButton
				variant="quiet"
				icon="close"
				:icon-only="short"
				:label="t('common.close')"
				data-frame-close
				@click="invoke('widget.close', id())"
			/>
		</footer>
	</article>
</template>

<style scoped>
.frame__keyboard {
	/* Its full size where it fits; squeezed to the frame where it does not (SkyKeyboard). */
	flex: 0 1 auto;
	min-block-size: 0;
}
.frame {
	position: relative;
	display: flex;
	flex-direction: column;
	block-size: 100%;
	box-sizing: border-box;
	color: var(--sky-text);
	overflow: hidden;
}
.frame--app {
	border-radius: var(--sky-radius-l);
	background: var(--sky-surface);
	box-shadow: var(--sky-elevation-1);
}
.frame--expanded {
	outline: 3px solid var(--sky-accent);
	outline-offset: -3px;
}
.frame__content {
	flex: 1;
	min-block-size: 0;
	overflow: hidden;
}
.frame--app .frame__content {
	padding: var(--sky-space-3) var(--sky-space-3) 0;
}
.frame__content--scroll {
	position: relative;
	display: flex;
}
.frame__scroller {
	flex: 1;
}
/*
 * A definite height (the frame's, or the content height when larger) so elements that fill
 * their frame with height: 100% still do inside the scroller.
 */
.frame__scrolled {
	display: flex;
	flex-direction: column;
}
.frame__scrolled > * {
	flex: 1;
	min-block-size: 0;
}
.frame__content--tappable {
	cursor: pointer;
}
/* One fixed-height bar: it never grows, so the content above it never shifts. */
.frame__bar {
	flex: none;
	display: flex;
	align-items: center;
	gap: var(--sky-space-1);
	block-size: var(--sky-hit-min);
	padding: 4px var(--sky-space-1) 4px var(--sky-space-3);
	box-sizing: content-box;
	border-block-start: 1px solid var(--sky-border);
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
/*
 * Short frame: content beside a rail at the inline end; the keyboard, when open, spans the
 * width below the content (the rail steps aside meanwhile).
 */
.frame--short {
	display: grid;
	grid-template-columns: minmax(0, 1fr) auto;
	grid-template-rows: minmax(0, 1fr) auto;
}
.frame--short > .frame__content,
.frame--short > .frame__failed {
	grid-column: 1;
	grid-row: 1;
}
/* With no bar below, the content keeps clear of the frame's rounded bottom corner. */
.frame--app.frame--short .frame__content {
	padding-block-end: var(--sky-space-2);
}
.frame--short > .frame__keyboard {
	grid-column: 1 / -1;
	grid-row: 2;
}
.frame--short > .frame__bar {
	grid-column: 2;
	grid-row: 1 / -1;
	display: grid;
	grid-template-columns: repeat(
		var(--rail-columns, 1),
		minmax(var(--sky-hit-min), 1fr)
	);
	grid-auto-rows: var(--sky-hit-min);
	align-content: end;
	gap: var(--sky-space-1);
	block-size: auto;
	padding: var(--sky-space-1);
	box-sizing: border-box;
	border-block-start: none;
	border-inline-start: 1px solid var(--sky-border);
}
/* The name is the dock's and the frame's label; the rail keeps only the hold indicator. */
.frame--short .frame__name,
.frame--short .frame__title--bare {
	display: none;
}
.frame--short .frame__title {
	justify-content: center;
}
.frame__title {
	flex: 1;
	display: flex;
	align-items: center;
	gap: var(--sky-space-1);
	min-inline-size: 0;
	overflow: hidden;
	white-space: nowrap;
	text-overflow: ellipsis;
	font-weight: var(--sky-weight-medium);
}
.frame__hold {
	color: var(--sky-ok);
}
.frame__failed {
	flex: 1;
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: var(--sky-space-1);
	min-block-size: 0;
	padding: var(--sky-space-2);
	box-sizing: border-box;
	border-radius: var(--sky-radius-l);
	background: var(--sky-surface-muted);
	text-align: center;
}
.frame__failed-title {
	margin: 0;
	font-size: var(--sky-text-body);
	font-weight: var(--sky-weight-bold);
}
.frame__failed-hint {
	margin: 0;
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
</style>
