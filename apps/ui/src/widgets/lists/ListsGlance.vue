<script setup lang="ts">
/**
 * The Lists element in a layout (design 8.4): the lists chosen in its settings (ADR-025), one at
 * a time, as a carousel with no ends. Swipe sideways or use Previous and Next; it also turns by
 * itself, unless that is off, and waits a while after a touch so it never turns under someone
 * reading or ticking. Tapping it opens the Lists app on the list shown.
 *
 * Pages are numbered without wrapping (`position`), and each shows the list at its number modulo
 * the count, so the turn from the last list to the first moves the same way as any other.
 */
import { DEFAULT_IDLE_POLICY } from "@skyhold/core";
import { computed, onBeforeUnmount, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useWidget } from "../context";
import { useCarousel } from "../useCarousel";
import CarouselNav from "../CarouselNav.vue";
import ListGlancePage from "./ListGlancePage.vue";
import { useOpenOnList, type ShownList } from "./useLists";

const props = defineProps<{ lists: ShownList[] }>();
const { t } = useI18n();
const { options } = useWidget();
const openOnList = useOpenOnList();

const shown = computed(() => {
	if (options.value.allLists !== false) return props.lists;
	const chosen = new Set((options.value.lists ?? []) as readonly string[]);
	return props.lists.filter((l) => chosen.has(l.list.id));
});
const noneChosen = computed(
	() =>
		options.value.allLists === false &&
		!(options.value.lists as readonly string[] | undefined)?.length,
);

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
} = useCarousel({
	items: shown,
	id: (l) => l.list.id,
	viewport,
	rotates: () => options.value.rotate !== false,
	rotateMs: () => Number(options.value.rotateSec ?? 15) * 1000,
	touched,
});

const pageRefs = ref<Array<InstanceType<typeof ListGlancePage>>>([]);
let idleTimer: ReturnType<typeof setTimeout> | undefined;
function touched() {
	// After the idle period a glance starts from the same place again (ADR-024).
	clearTimeout(idleTimer);
	idleTimer = setTimeout(
		() => pageRefs.value.forEach((p) => p.toTop()),
		DEFAULT_IDLE_POLICY.returnAfterMs,
	);
}
onBeforeUnmount(() => {
	clearTimeout(idleTimer);
});

const opening = () =>
	(openOnList.value = shown.value[index.value]?.list.id ?? null);
</script>

<template>
	<div class="glance" @click="opening">
		<p v-if="count === 0" class="glance__empty">
			{{
				noneChosen ? t("widgets.list.noneChosen") : t("widgets.list.chosenGone")
			}}
		</p>
		<template v-else>
			<div
				ref="viewport"
				class="glance__viewport"
				:class="{ 'glance__viewport--moving': !dragging && animate }"
				:style="{ '--drag': `${dragPx}px` }"
				@pointerdown="down"
				@pointermove="move"
				@pointerup="end"
				@pointercancel="end($event, true)"
				@click.capture="click"
			>
				<ListGlancePage
					v-for="page in pages"
					:key="page.at"
					ref="pageRefs"
					class="glance__page"
					:style="{ '--by': page.by }"
					:shown="page.item"
					:current="page.by === 0"
					:inert="page.by !== 0"
					:aria-hidden="page.by !== 0 ? 'true' : undefined"
					:data-glance-list="page.by === 0 ? page.item.list.id : undefined"
				/>
			</div>
			<!-- A swipe is only a shortcut for these (design 8: no hidden gestures). -->
			<CarouselNav
				v-if="count > 1"
				:count="count"
				:index="index"
				:label="t('widgets.list.choose')"
				:previous="t('widgets.list.previous')"
				:next="t('widgets.list.next')"
				:position="t('widgets.list.position', { at: index + 1, total: count })"
				@turn="turn"
			/>
		</template>
	</div>
</template>

<style scoped>
.glance {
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
.glance__empty {
	margin: auto;
	padding: var(--sky-space-3);
	color: var(--sky-text-muted);
	font-size: var(--sky-text-body);
	text-align: center;
}
.glance__viewport {
	--dir: 1;
	position: relative;
	flex: 1;
	min-block-size: 0;
	overflow: hidden;
	user-select: none;
}
:global([dir="rtl"] .glance__viewport) {
	--dir: -1;
}
/* Sideways is the carousel's, up and down scrolls: also inside the list's own scroller. */
.glance__viewport,
.glance__viewport :deep(*) {
	touch-action: pan-y;
}
.glance__page {
	position: absolute;
	inset: 0;
	transform: translateX(calc(var(--by) * var(--dir) * 100% + var(--drag, 0px)));
}
.glance__viewport--moving .glance__page {
	transition: transform var(--sky-motion-medium) var(--sky-ease);
}
</style>
