<script setup lang="ts">
/**
 * What was heard and what is said, beside who says it (ADR-047). It fits itself to the box it is
 * given, from the working layout's strip to a whole band.
 */
import type { AssistantView } from "@skyhold/core";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useSettings } from "../../settings";
import AssistantPicture from "./AssistantPicture.vue";
import SpokenText from "./SpokenText.vue";
import { useAssistantText, useSatellite, whoStyle } from "./useAssistant";

const props = defineProps<{ view: AssistantView }>();
const { name, aside, main, above } = useAssistantText(() => props.view);
/** A touch ends what the hub's own satellite does (ADR-048), as on the element under this. */
const { satellite, busy, touch } = useSatellite();

/** The height below which this is a strip: the same as in the style. */
const STRIP_PX = 200;
/** Down to what can be read across the room, and from there to what is read at arm's length. */
const FAR_SIZES = [72, 60, 48, 40];
const NEAR_SIZES = [32, 26];
const settings = useSettings();
const root = ref<HTMLElement | null>(null);
const heightPx = ref(STRIP_PX);
/** In a strip too little is seen of a large text that moves, and one that stands still shows no more. */
const sizes = computed(() =>
	heightPx.value < STRIP_PX || settings.value.reducedMotion
		? [...FAR_SIZES, ...NEAR_SIZES]
		: FAR_SIZES,
);
let observer: ResizeObserver | undefined;
onMounted(() => {
	const measure = () => {
		if (root.value) heightPx.value = root.value.clientHeight;
	};
	measure();
	if (!root.value || typeof ResizeObserver === "undefined") return;
	observer = new ResizeObserver(measure);
	observer.observe(root.value);
});
onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
	<section
		ref="root"
		class="card"
		:style="whoStyle(view)"
		:aria-label="name"
		data-assistant-card
		@click="satellite?.ready && busy && touch()"
	>
		<div class="card__inside">
			<AssistantPicture class="card__picture" :view="view" />
			<div class="card__words">
				<div class="card__first">
					<span class="card__name">{{ name }}</span>
					<span v-if="aside" class="card__state">{{ aside }}</span>
					<span v-if="above" class="card__heard">{{ above }}</span>
				</div>
				<SpokenText
					:key="main"
					class="card__main"
					:text="main"
					:sizes="sizes"
					:speaking="view.state === 'speaking'"
					data-assistant-main
				/>
			</div>
		</div>
	</section>
</template>

<style scoped>
.card {
	container-type: size;
	block-size: 100%;
	box-sizing: border-box;
	border: 3px solid var(--who);
	border-radius: var(--sky-radius-l);
	background: var(--sky-surface);
	color: var(--sky-text);
	box-shadow: var(--sky-elevation-2);
	overflow: hidden;
}
.card__inside {
	display: flex;
	align-items: center;
	gap: var(--sky-space-5);
	block-size: 100%;
	box-sizing: border-box;
	padding-inline: var(--sky-space-5);
}
.card__picture {
	inline-size: min(300px, 78cqb, 32cqi);
}
.card__words {
	display: flex;
	flex: 1;
	flex-direction: column;
	justify-content: center;
	gap: var(--sky-space-2);
	min-inline-size: 0;
	block-size: 100%;
	box-sizing: border-box;
	padding-block: var(--sky-space-3);
}
.card__first {
	display: flex;
	flex: none;
	flex-wrap: wrap;
	align-items: baseline;
	column-gap: var(--sky-space-2);
	row-gap: var(--sky-space-1);
	color: var(--sky-text-muted);
	font-size: 28px;
	line-height: 1.25;
}
.card__name,
.card__state {
	color: var(--sky-text);
}
.card__name {
	font-weight: var(--sky-weight-bold);
}
.card__heard {
	display: -webkit-box;
	-webkit-box-orient: vertical;
	-webkit-line-clamp: 2;
	line-clamp: 2;
	overflow: hidden;
}
.card__main {
	flex: 0 1 auto;
	font-weight: var(--sky-weight-medium);
	line-height: 1.2;
}
/* A strip: one line about who and what was heard, over what is said. */
@container (max-height: 199px) {
	.card__inside {
		gap: var(--sky-space-3);
		padding-inline: var(--sky-space-2) var(--sky-space-3);
	}
	.card__picture {
		inline-size: 82cqb;
	}
	.card__words {
		gap: 0;
		padding-block: 6px;
	}
	.card__first {
		flex-wrap: nowrap;
		font-size: 22px;
		line-height: 1.2;
		white-space: nowrap;
	}
	.card__heard {
		display: block;
		min-inline-size: 0;
		text-overflow: ellipsis;
	}
	.card__main {
		line-height: 1.12;
	}
}
</style>
