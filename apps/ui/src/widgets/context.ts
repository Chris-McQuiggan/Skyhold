import type { ElementOptions, WidgetInstance, WidgetType } from "@skyhold/core";
import {
	computed,
	inject,
	onBeforeUnmount,
	onUpdated,
	watch,
	type InjectionKey,
	type Ref,
} from "vue";

export interface WidgetContext {
	instance: Ref<WidgetInstance>;
	type: Ref<WidgetType | undefined>;
	/**
	 * A layout element's own settings with defaults filled in (ADR-025), chosen in edit mode.
	 * Empty for an app, and for an element whose type declares none.
	 */
	options: Ref<ElementOptions>;
	/**
	 * Height at the top of the widget, in canvas px, that is in a reach zone above its own: only
	 * content to read belongs there (design 8.2). 0 when it has not grown.
	 */
	readOnlyPx: Ref<number>;
	/** Store a small resume snapshot (design 4.2 Resume). */
	saveSnapshot(snapshot: unknown): void;
	/** Declare that the widget is in active use (design 4.2 Hold). */
	setHold(holds: boolean): void;
	/**
	 * Report the height the content needs, in canvas px, when it varies with the data (a list
	 * of lines). A scrolling frame lays the element out at least this tall (ADR-024); null
	 * withdraws it, leaving the element type's declared minimum.
	 */
	reportContentHeight(px: number | null): void;
	/**
	 * The widget is an app in a frame wide enough for a navigation column: its tabs and
	 * navigation go in a column at the inline start rather than a strip at the bottom, so the
	 * content keeps the frame's height.
	 */
	sideNav?: Readonly<Ref<boolean>>;
}

export const WIDGET_CONTEXT: InjectionKey<WidgetContext> =
	Symbol("widget-context");

/** Whether the app's navigation goes in a side column: false outside an app frame. */
export function useSideNav(): Readonly<Ref<boolean>> {
	const sideNav = inject(WIDGET_CONTEXT, null)?.sideNav;
	return computed(() => sideNav?.value ?? false);
}

export function useWidget(): WidgetContext {
	const ctx = inject(WIDGET_CONTEXT);
	if (!ctx) throw new Error("useWidget() outside a widget frame");
	return ctx;
}

/**
 * Report the natural height of `root`'s content to the frame while it is mounted: from the top
 * of its first child to the bottom of its last, plus its own block padding. The root may fill
 * and clip; its children must keep their natural heights (top-packed, not stretched).
 */
export function useContentHeight(root: Ref<HTMLElement | null>): void {
	// Outside a frame (a view shown on its own) there is nobody to tell.
	const reportContentHeight =
		inject(WIDGET_CONTEXT, null)?.reportContentHeight ?? (() => {});
	let observer: ResizeObserver | undefined;
	const measure = () => {
		const el = root.value;
		const first = el?.firstElementChild as HTMLElement | null | undefined;
		const last = el?.lastElementChild as HTMLElement | null | undefined;
		if (!el || !first || !last) return reportContentHeight(null);
		const style = getComputedStyle(el);
		const padding =
			parseFloat(style.paddingBlockStart) + parseFloat(style.paddingBlockEnd);
		const content = last.offsetTop + last.offsetHeight - first.offsetTop;
		reportContentHeight(Math.ceil(content + (padding || 0)));
	};
	// Children come and go with the data (a stale note), so observe them afresh on each update.
	const observe = () => {
		observer?.disconnect();
		const el = root.value;
		if (!el) return reportContentHeight(null);
		if (typeof ResizeObserver !== "undefined") {
			observer = new ResizeObserver(measure);
			for (const child of el.children) observer.observe(child);
		}
		measure();
	};
	watch(root, observe, { flush: "post" });
	onUpdated(observe);
	onBeforeUnmount(() => {
		observer?.disconnect();
		reportContentHeight(null);
	});
}

/**
 * Report the height of `content`, an element that keeps its natural height (not stretched to
 * fill), to the frame while it is mounted. Give it `display: flow-root` so its children's
 * margins count.
 */
export function useNaturalHeight(content: Ref<HTMLElement | null>): void {
	const reportContentHeight =
		inject(WIDGET_CONTEXT, null)?.reportContentHeight ?? (() => {});
	let observer: ResizeObserver | undefined;
	const measure = () =>
		reportContentHeight(content.value ? content.value.offsetHeight : null);
	watch(
		content,
		(el) => {
			observer?.disconnect();
			if (el && typeof ResizeObserver !== "undefined") {
				observer = new ResizeObserver(measure);
				observer.observe(el);
			}
			measure();
		},
		{ flush: "post" },
	);
	onBeforeUnmount(() => {
		observer?.disconnect();
		reportContentHeight(null);
	});
}
