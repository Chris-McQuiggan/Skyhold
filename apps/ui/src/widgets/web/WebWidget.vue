<script setup lang="ts">
/**
 * A T3 web widget's place in its frame (design 4.2, ADR-033). The page itself is a separate view
 * the shell draws above the renderer, at the rectangle this component reports with the UI-only
 * `web.frame`. While anything of the renderer's covers that rectangle (a dialog, a notification,
 * placement targets, wipe mode), while the layout is being edited, or when the page has stopped,
 * it reports no frame and the shell hides the view, so the renderer's own overlays stay visible
 * and reachable. A navigation outside the widget's scope shows as a dismissible note naming the
 * blocked host (ADR-010).
 */
import type { WebStatus } from "@skyhold/core";
import { SkyButton, SkyIcon } from "@skyhold/ui-kit";
import {
	computed,
	inject,
	onBeforeUnmount,
	onMounted,
	ref,
	watch,
	type Ref,
} from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../../bridge/useCore";
import { useWidget } from "../context";

const { t } = useI18n();
const invoke = useInvoke();
const { instance, type } = useWidget();
const scale = inject<Ref<number>>("canvas-scale", ref(1));
const status = useCoreState<WebStatus | null>(
	computed(() => `widgets.webStatus.${instance.value.id}`).value,
	null,
);
const editing = useCoreState<unknown>("layout.editing", null);
const suspended = useCoreState<string[]>("widgets.webSuspended", []);
const isSuspended = computed(() => suspended.value.includes(instance.value.id));
const place = ref<HTMLElement | null>(null);

const dismissedAt = ref(0);
const blocked = computed(() => {
	const b = status.value?.blocked;
	return b && b.at > dismissedAt.value ? b : null;
});

/** Renderer elements that hide a web view they overlap. */
const COVERS = '[data-covers-web], .sky-dialog, [role="dialog"]';

function covered(rect: DOMRect): boolean {
	for (const el of document.querySelectorAll<HTMLElement>(COVERS)) {
		const r = el.getBoundingClientRect();
		if (r.width <= 0 || r.height <= 0) continue;
		if (
			r.left < rect.right &&
			r.right > rect.left &&
			r.top < rect.bottom &&
			r.bottom > rect.top
		)
			return true;
	}
	return false;
}

let last = "";
function measure() {
	const el = place.value;
	let frame: {
		x: number;
		y: number;
		width: number;
		height: number;
		zoom: number;
	} | null = null;
	if (el && !editing.value && !status.value?.crashed && !status.value?.failed) {
		const r = el.getBoundingClientRect();
		if (r.width > 0 && r.height > 0 && !covered(r))
			frame = {
				x: Math.round(r.left * 100) / 100,
				y: Math.round(r.top * 100) / 100,
				width: Math.round(r.width * 100) / 100,
				height: Math.round(r.height * 100) / 100,
				zoom: scale.value,
			};
	}
	const text = JSON.stringify(frame);
	if (text === last) return;
	last = text;
	void invoke("web.frame", { widgetId: instance.value.id, frame });
}

// Overlays come and go without resizing this element, so look a few times a second.
let timer: ReturnType<typeof setInterval> | undefined;
let observer: ResizeObserver | undefined;
onMounted(() => {
	measure();
	timer = setInterval(measure, 150);
	if (typeof ResizeObserver !== "undefined" && place.value) {
		observer = new ResizeObserver(measure);
		observer.observe(place.value);
	}
});
watch(
	[editing, () => status.value?.crashed, () => status.value?.failed, blocked],
	measure,
	{
		flush: "post",
	},
);
onBeforeUnmount(() => {
	clearInterval(timer);
	observer?.disconnect();
	void invoke("web.frame", { widgetId: instance.value.id, frame: null });
});

const name = computed(() => type.value?.name ?? "");
</script>

<template>
	<div class="web" data-web-widget>
		<p v-if="blocked" class="web__blocked" role="status">
			<span>{{ t("widgets.webView.blocked", { host: blocked.host }) }}</span>
			<SkyButton
				variant="quiet"
				icon="close"
				icon-only
				:label="t('widgets.webView.dismiss')"
				@click="dismissedAt = Date.now()"
			/>
		</p>
		<div ref="place" class="web__place">
			<div v-if="status?.crashed" class="web__note" data-web-crashed>
				<SkyIcon name="alert" :size="48" />
				<p>{{ t("widgets.webView.crashed", { name }) }}</p>
				<SkyButton
					icon="retry"
					:label="t('widgets.webView.retry')"
					@click="invoke('web.reload', { widgetId: instance.id })"
				/>
			</div>
			<div v-else-if="status?.failed" class="web__note" data-web-failed>
				<SkyIcon name="alert" :size="48" />
				<p>{{ t("widgets.webView.failed", { name }) }}</p>
				<SkyButton
					icon="retry"
					:label="t('widgets.webView.retry')"
					@click="invoke('web.reload', { widgetId: instance.id })"
				/>
			</div>
			<p v-else-if="isSuspended" class="web__note" data-web-suspended>
				{{ t("widgets.webView.suspended", { name }) }}
			</p>
			<p v-else-if="editing" class="web__note">{{ name }}</p>
		</div>
	</div>
</template>

<style scoped>
.web {
	display: flex;
	flex-direction: column;
	block-size: 100%;
	min-block-size: 0;
}
.web__blocked {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--sky-space-2);
	margin: 0;
	padding: var(--sky-space-1) var(--sky-space-2);
	background: var(--sky-warning-bg);
	color: var(--sky-warning-text);
}
.web__place {
	flex: 1;
	min-block-size: 0;
	position: relative;
	background: var(--sky-surface-muted);
}
.web__note {
	position: absolute;
	inset: 0;
	display: grid;
	place-content: center;
	justify-items: center;
	gap: var(--sky-space-2);
	margin: 0;
	text-align: center;
}
</style>
