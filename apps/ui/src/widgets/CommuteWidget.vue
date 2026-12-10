<script setup lang="ts">
/**
 * Commute element (design 8.1, ADR-034): a carousel of travel times, line status and live
 * departures. Its settings (edit mode) say which pages it has, whether they turn and which is
 * shown; its app (admin remote) says where each page's data comes from.
 */
import { DEFAULT_IDLE_POLICY, type CommutePageId } from "@skyhold/core";
import { SkyScrollArea } from "@skyhold/ui-kit";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import CarouselNav from "./CarouselNav.vue";
import CommuteDepartures from "./commute/CommuteDepartures.vue";
import CommuteStatus from "./commute/CommuteStatus.vue";
import CommuteTimes from "./commute/CommuteTimes.vue";
import { useCommute } from "./commute/useCommute";
import { useWidget } from "./context";
import ElementPlaceholder from "./ElementPlaceholder.vue";
import { useCarousel } from "./useCarousel";

/** With turning by itself off, back to its page after this long without a touch. */
const RETURN_MS = 3 * 60_000;

const { t } = useI18n();
const { options } = useWidget();
const { times, status, departures, pages: shown, gone } = useCommute();
const home = computed(() => (options.value.page ?? "times") as CommutePageId);
const rows = computed(() => Number(options.value.departureRows ?? 3));
const rotates = () => options.value.rotate !== false;

const viewport = ref<HTMLElement | null>(null);
const {
	count,
	index,
	pages,
	animate,
	dragPx,
	dragging,
	down,
	move,
	end,
	click,
	turn,
	go,
} = useCarousel({
	items: shown,
	id: (p) => p,
	viewport,
	rotates,
	rotateMs: () => Number(options.value.rotateSec ?? 15) * 1000,
	touched,
});

let returnTimer: ReturnType<typeof setTimeout> | undefined;
function touched() {
	clearTimeout(returnTimer);
	if (!rotates()) returnTimer = setTimeout(() => go(home.value), RETURN_MS);
}
// It starts on its page: also when that page's data arrives after another's, or it is changed.
watch(
	[home, () => shown.value.includes(home.value)],
	() => {
		clearTimeout(returnTimer);
		go(home.value);
	},
	{ immediate: true },
);

// Each page scrolls in itself, so the controls always stay in view.
const areas = ref<Array<InstanceType<typeof SkyScrollArea>>>([]);
const toTop = () =>
	areas.value.forEach((a) => a.viewport?.scrollTo?.({ top: 0 }));
// A page always comes into view from its top, and goes back there after the idle period.
watch(index, toTop);
let idleTimer: ReturnType<typeof setTimeout> | undefined;
function scrolled() {
	clearTimeout(idleTimer);
	idleTimer = setTimeout(toTop, DEFAULT_IDLE_POLICY.returnAfterMs);
}
onBeforeUnmount(() => {
	clearTimeout(returnTimer);
	clearTimeout(idleTimer);
});

const empty = (p: CommutePageId) =>
	({ times, status, departures })[p].value.length === 0;
</script>

<template>
	<div v-if="gone" class="commute commute--message" data-commute-gone>
		{{ t("data.commute.appGone") }}
	</div>
	<ElementPlaceholder v-else-if="count === 0" />
	<div v-else class="commute">
		<div
			ref="viewport"
			class="commute__viewport"
			:class="{ 'commute__viewport--moving': !dragging && animate }"
			:style="{ '--drag': `${dragPx}px` }"
			@pointerdown="down"
			@pointermove="move"
			@pointerup="end"
			@pointercancel="end($event, true)"
			@click.capture="click"
		>
			<SkyScrollArea
				v-for="page in pages"
				:key="page.at"
				ref="areas"
				class="commute__page"
				:style="{ '--by': page.by }"
				:inert="page.by !== 0"
				:aria-hidden="page.by !== 0 ? 'true' : undefined"
				:data-commute-shown="page.by === 0 ? page.item : undefined"
				@scroll="scrolled"
			>
				<div class="commute__content">
					<p v-if="empty(page.item)" class="commute__empty">
						{{ t("data.commute.nothing") }}
					</p>
					<CommuteTimes v-else-if="page.item === 'times'" :items="times" />
					<CommuteStatus v-else-if="page.item === 'status'" :items="status" />
					<CommuteDepartures v-else :items="departures" :rows="rows" />
				</div>
			</SkyScrollArea>
		</div>
		<!-- A swipe is only a shortcut for these (design 8: no hidden gestures). -->
		<CarouselNav
			v-if="count > 1"
			:count="count"
			:index="index"
			:label="t('data.commute.choose')"
			:previous="t('data.commute.previous')"
			:next="t('data.commute.next')"
			:position="t('data.commute.position', { at: index + 1, total: count })"
			@turn="turn"
		/>
	</div>
</template>

<style scoped>
.commute {
	display: flex;
	flex-direction: column;
	block-size: 100%;
	box-sizing: border-box;
	overflow: hidden;
	container: carousel / inline-size;
	border-radius: var(--sky-radius-l);
	background: var(--sky-surface);
	color: var(--sky-text);
}
.commute--message {
	align-items: center;
	justify-content: center;
	padding: var(--sky-space-3);
	color: var(--sky-text-muted);
	text-align: center;
}
.commute__viewport {
	--dir: 1;
	position: relative;
	flex: 1;
	min-block-size: 0;
	overflow: hidden;
	user-select: none;
}
:global([dir="rtl"] .commute__viewport) {
	--dir: -1;
}
/* Sideways turns the page, up and down scrolls it. */
.commute__viewport,
.commute__viewport :deep(*) {
	touch-action: pan-y;
}
.commute__page {
	position: absolute;
	inset: 0;
	transform: translateX(calc(var(--by) * var(--dir) * 100% + var(--drag, 0px)));
}
.commute__content {
	padding: var(--sky-space-2);
}
@container carousel (min-inline-size: 420px) {
	.commute__content {
		padding: var(--sky-space-3);
	}
}
.commute__viewport--moving .commute__page {
	transition: transform var(--sky-motion-medium) var(--sky-ease);
}
.commute__empty {
	margin: 0;
	color: var(--sky-text-muted);
	font-size: var(--sky-text-body);
}
</style>
