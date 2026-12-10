<script setup lang="ts">
/**
 * The ambient Photos element (docs/plugins/immich.md, "Ambient slideshow"). The core chooses the
 * slide (`widgets.slideshows.<id>`); this component loads and decodes it before cross-fading, so
 * the element never shows a partly loaded image. Tapping opens the Photos widget on the photo.
 * Embedded in the Photos widget (its own slideshow of what it browses), tapping emits `open`
 * instead, so the photo opens in that widget.
 */
import type { SlideshowState, Slide } from "@skyhold/core";
import { SkyIcon } from "@skyhold/ui-kit";
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../../bridge/useCore";
import { useSettings } from "../../settings";
import { useWidget } from "../context";
import { caption, focusPosition } from "./format";

const props = defineProps<{ embedded?: boolean }>();
const emit = defineEmits<{ open: [photo: string, list: string[]] }>();
const { t } = useI18n();
const { instance } = useWidget();
const settings = useSettings();
const invoke = useInvoke();
const show = useCoreState<SlideshowState | null>(
	`widgets.slideshows.${instance.value.id}`,
	null,
);

/** The slide on screen and the one fading out. */
const current = shallowRef<Slide | null>(null);
const previous = shallowRef<Slide | null>(null);
const fadeKey = ref(0);
let fadeTimer: ReturnType<typeof setTimeout> | undefined;
let skipTimer: ReturnType<typeof setTimeout> | undefined;
const SKIP_DELAY_MS = 3_000;

async function decode(url: string): Promise<boolean> {
	if (typeof Image === "undefined") return true;
	const img = new Image();
	img.src = url;
	if (typeof img.decode !== "function") return true;
	try {
		await img.decode();
		return true;
	} catch {
		return false;
	}
}

watch(
	() => show.value?.slide,
	async (slide) => {
		if (!slide || slide.shownAt === current.value?.shownAt) return;
		const ok = await Promise.all(
			slide.items.map((i) => decode(i.image.screen)),
		);
		if (show.value?.slide !== slide) return;
		// A photo that cannot be shown is skipped (docs/plugins/immich.md, Failure behaviour).
		if (!ok.every(Boolean)) {
			// Not straight away: a run of broken photos must not spin.
			clearTimeout(skipTimer);
			skipTimer = setTimeout(() => {
				if (show.value?.slide === slide)
					void invoke("photos.next", { element: instance.value.id });
			}, SKIP_DELAY_MS);
			return;
		}
		previous.value = current.value;
		current.value = slide;
		fadeKey.value++;
		clearTimeout(fadeTimer);
		fadeTimer = setTimeout(() => (previous.value = null), 2500);
	},
	{ immediate: true },
);
onBeforeUnmount(() => {
	clearTimeout(fadeTimer);
	clearTimeout(skipTimer);
});

const text = computed(() => {
	const slide = current.value;
	if (!slide || show.value?.settings.caption === false) return "";
	const lines = slide.items.map((i) => caption(i, settings.value.locale));
	return lines.every((l) => l === lines[0]) ? (lines[0] ?? "") : "";
});
const motion = computed(() => show.value?.settings.motion !== false);
const played = ref(new Set<string>());

/** Fill (crop) when the shapes are close, else show the whole photo over a blurred copy. */
function fits(item: Slide["items"][number], slide: Slide): boolean {
	if (slide.arrangement !== "single") return true;
	const box = frame.value?.getBoundingClientRect();
	if (!box || !box.height) return true;
	const ratio = item.width / item.height / (box.width / box.height);
	return ratio > 0.8 && ratio < 1.25;
}
const frame = ref<HTMLElement | null>(null);

async function openPhoto() {
	const item = current.value?.items[0];
	if (props.embedded) {
		if (item)
			emit(
				"open",
				item.id,
				current.value!.items.map((i) => i.id),
			);
		return;
	}
	const opened = await invoke<{ widgetId: string }>("widget.open", {
		type: "photos",
		target: { zone: "adult" },
		fresh: true,
	});
	if (opened.status === "ok" && item)
		void invoke("widget.snapshot", {
			widgetId: opened.value.widgetId,
			snapshot: {
				view: "photo",
				photo: item.id,
				list: current.value!.items.map((i) => i.id),
			},
		});
}
</script>

<template>
	<div
		ref="frame"
		class="slideshow"
		role="button"
		:aria-label="t('widgets.photo.open')"
		@click="openPhoto"
	>
		<div v-if="!current" class="slideshow__empty">
			<SkyIcon name="image" :size="64" />
			<span v-if="show?.problem === 'empty'">{{
				t("widgets.photo.empty")
			}}</span>
			<small v-if="show?.problem === 'empty' && !embedded">{{
				t("widgets.photo.emptyHint")
			}}</small>
		</div>
		<template
			v-for="slide in [previous, current]"
			:key="slide?.shownAt ?? 'none'"
		>
			<div
				v-if="slide"
				class="slideshow__slide"
				:class="[
					`slideshow__slide--${slide.arrangement}`,
					{ 'slideshow__slide--out': slide === previous },
				]"
			>
				<div v-for="item in slide.items" :key="item.id" class="slideshow__cell">
					<img
						v-if="!fits(item, slide)"
						class="slideshow__backdrop"
						:src="item.image.screen"
						alt=""
					/>
					<img
						class="slideshow__image"
						:class="{ 'slideshow__image--whole': !fits(item, slide) }"
						:src="item.image.screen"
						:style="{ objectPosition: focusPosition(item) }"
						alt=""
					/>
					<video
						v-if="
							motion && item.motion && slide === current && !played.has(item.id)
						"
						class="slideshow__image"
						:src="item.motion"
						muted
						autoplay
						playsinline
						@ended="played = new Set(played).add(item.id)"
						@error="played = new Set(played).add(item.id)"
					/>
				</div>
			</div>
		</template>
		<p v-if="text" class="slideshow__caption">{{ text }}</p>
		<span
			v-if="show?.paused && show.pausedBy === 'user'"
			class="slideshow__badge"
		>
			<SkyIcon name="pause" :size="28" />
		</span>
	</div>
</template>

<style scoped>
.slideshow {
	position: relative;
	block-size: 100%;
	overflow: hidden;
	border-radius: var(--sky-radius-l);
	background: #000;
	cursor: pointer;
}
.slideshow__empty {
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: var(--sky-space-1);
	block-size: 100%;
	padding-inline: var(--sky-space-3);
	background: var(--sky-surface-muted);
	color: var(--sky-text-muted);
	font-size: var(--sky-text-body);
	text-align: center;
}
.slideshow__slide {
	position: absolute;
	inset: 0;
	display: flex;
	gap: 4px;
	animation: fade-in 2s var(--sky-ease) both;
}
.slideshow__slide--column {
	flex-direction: column;
}
.slideshow__slide--out {
	animation: none;
}
@keyframes fade-in {
	from {
		opacity: 0;
	}
}
@media (prefers-reduced-motion: reduce) {
	.slideshow__slide {
		animation: none;
	}
}
:root[data-motion="reduced"] .slideshow__slide {
	animation: none;
}
.slideshow__cell {
	position: relative;
	flex: 1;
	min-inline-size: 0;
	min-block-size: 0;
	overflow: hidden;
}
.slideshow__image,
.slideshow__backdrop {
	position: absolute;
	inset: 0;
	inline-size: 100%;
	block-size: 100%;
	object-fit: cover;
}
.slideshow__image--whole {
	object-fit: contain;
}
.slideshow__backdrop {
	filter: blur(24px) brightness(0.55);
	transform: scale(1.1);
}
.slideshow__caption {
	position: absolute;
	inset-inline-start: var(--sky-space-2);
	inset-block-end: var(--sky-space-1);
	margin: 0;
	padding: 4px var(--sky-space-1);
	border-radius: var(--sky-radius-s);
	background: rgb(0 0 0 / 0.45);
	color: #fff;
	font-size: var(--sky-text-small);
}
.slideshow__badge {
	position: absolute;
	inset-inline-end: var(--sky-space-2);
	inset-block-start: var(--sky-space-2);
	color: #fff;
}
</style>
