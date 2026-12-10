<script setup lang="ts">
/**
 * Settings of an ambient Photos element (docs/plugins/immich.md, "Ambient Photos element"),
 * opened from the element in edit mode: what it shows, in what order, for how long, and how.
 * Choices come from the provider's sources, so they show real names. Changes apply at once
 * (`photos.configure`, UI-only, behind the settings PIN when one is set).
 */
import type { SlideshowSettings, SlideshowState } from "@skyhold/core";
import type { PhotoSource, PhotosState, SourceSelector } from "@skyhold/sdk";
import {
	SkyButton,
	SkyChip,
	SkyChips,
	SkyChoice,
	SkyDialog,
	SkyIcon,
	SkyTabs,
	SkyToggle,
} from "@skyhold/ui-kit";
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../bridge/useCore";
import { useCapability } from "../capabilities";

const props = defineProps<{ element: string | null }>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const invoke = useInvoke();
const photos = useCapability("photos");
const show = useCoreState<Record<string, SlideshowState>>(
	"widgets.slideshows",
	{},
);
const current = computed<SlideshowSettings | null>(() =>
	props.element ? (show.value[props.element]?.settings ?? null) : null,
);
const sources = computed<PhotoSource[]>(
	() => (photos.data.value as PhotosState | null)?.sources ?? [],
);
const KINDS = [
	"favourites",
	"memories",
	"album",
	"person",
	"tag",
	"folder",
] as const;
const ICON: Record<(typeof KINDS)[number], string> = {
	favourites: "heart",
	memories: "clock",
	album: "image",
	person: "people",
	tag: "tag",
	folder: "folder",
};
/** Favourites and On this day share the first tab; every other kind has its own. */
const TABS = ["quick", "album", "person", "tag", "folder"] as const;
const tabOf = (kind: PhotoSource["kind"]) => (special(kind) ? "quick" : kind);
const groups = computed(() =>
	TABS.map((id) => {
		const items = KINDS.flatMap((kind) =>
			tabOf(kind) === id ? sources.value.filter((s) => s.kind === kind) : [],
		);
		return {
			id,
			name: t(`layout.photos.kinds.${id === "quick" ? "favourites" : id}`),
			items,
			chosen: items.filter((s) => chosen.value.has(key(s))).length,
		};
	}).filter((g) => g.items.length),
);
const tabs = computed(() => [
	{
		id: "photos",
		label: counted(t("layout.photos.photosTab"), chosen.value.size),
	},
	{ id: "slideshow", label: t("layout.photos.slideshow") },
]);
const tab = ref("photos");
/** A count, so a choice in a group that is not showing is not forgotten. */
const counted = (name: string, count: number) =>
	count ? t("layout.photos.tabChosen", { name, count }) : name;
const picked = ref("");
const group = computed(
	() => groups.value.find((g) => g.id === picked.value) ?? groups.value[0],
);
const special = (kind: string) => kind === "favourites" || kind === "memories";
const key = (s: SourceSelector | PhotoSource) =>
	`${s.kind}:${special(s.kind) ? "" : (s.id ?? "")}`;
const chosen = computed(() => new Set((current.value?.sources ?? []).map(key)));
const label = (s: PhotoSource) =>
	s.kind === "favourites"
		? t("widgets.photo.favourites")
		: s.kind === "memories"
			? t("widgets.photo.onThisDay")
			: s.name;

function save(patch: Partial<SlideshowSettings>) {
	if (props.element)
		void invoke("photos.configure", {
			element: props.element,
			settings: patch,
		});
}
function toggleSource(s: PhotoSource) {
	const list = current.value?.sources ?? [];
	const next = chosen.value.has(key(s))
		? list.filter((x) => key(x) !== key(s))
		: [...list, { kind: s.kind, ...(special(s.kind) ? {} : { id: s.id }) }];
	save({ sources: next.length ? next : [{ kind: "favourites" }] });
}
const INTERVALS = [10, 15, 20, 30, 45, 60, 120, 300, 600];
function step(delta: number) {
	const now = current.value?.intervalSec ?? 30;
	const at = INTERVALS.findIndex((s) => s >= now);
	const next =
		INTERVALS[
			Math.min(
				INTERVALS.length - 1,
				Math.max(0, (at < 0 ? INTERVALS.length - 1 : at) + delta),
			)
		]!;
	save({ intervalSec: next });
}
const order = computed({
	get: () => current.value?.order ?? "shuffle",
	set: (o: string) => save({ order: o as SlideshowSettings["order"] }),
});
const flag = (
	k: "pair" | "caption" | "motion" | "videos" | "pauseWhenDimmed",
) =>
	computed({
		get: () => current.value?.[k] ?? false,
		set: (v: boolean) => save({ [k]: v }),
	});
const pair = flag("pair");
const caption = flag("caption");
const motion = flag("motion");
const videos = flag("videos");
const pauseWhenDimmed = flag("pauseWhenDimmed");
</script>

<template>
	<SkyDialog
		:open="!!element"
		:title="t('layout.photos.title')"
		@close="emit('close')"
	>
		<div v-if="current" class="ps">
			<SkyTabs v-model="tab" :tabs="tabs" :label="t('layout.photos.tabs')" />
			<!-- One height for every tab: only a long group scrolls, never the dialog. -->
			<div class="ps__panel" role="tabpanel">
				<template v-if="tab === 'photos'">
					<p v-if="!group" class="ps__muted">
						{{ t("layout.photos.noSources") }}
					</p>
					<template v-else>
						<h4 class="ps__heading">{{ t("layout.photos.from") }}</h4>
						<div class="ps__sources">
							<div
								class="ps__groups"
								role="tablist"
								aria-orientation="vertical"
								:aria-label="t('layout.photos.from')"
							>
								<button
									v-for="g in groups"
									:key="g.id"
									type="button"
									role="tab"
									class="ps__group"
									:aria-selected="g.id === group.id"
									:data-photo-group="g.id"
									@click="picked = g.id"
								>
									<SkyIcon
										:name="ICON[g.id === 'quick' ? 'favourites' : g.id]"
										:size="28"
									/>
									<span class="ps__group-name">{{
										counted(g.name, g.chosen)
									}}</span>
								</button>
							</div>
							<SkyChips
								:key="group.id"
								class="ps__chips"
								role="tabpanel"
								:label="group.name"
							>
								<SkyChip
									v-for="s in group.items"
									:key="key(s)"
									:label="label(s)"
									:icon="ICON[s.kind as keyof typeof ICON]"
									:model-value="chosen.has(key(s))"
									@update:model-value="toggleSource(s)"
								/>
							</SkyChips>
						</div>
					</template>
				</template>
				<template v-else>
					<h4 class="ps__heading">{{ t("layout.photos.order") }}</h4>
					<SkyChoice
						v-model="order"
						:label="t('layout.photos.order')"
						:options="
							(['shuffle', 'newest', 'oldest'] as const).map((id) => ({
								id,
								label: t(`layout.photos.orders.${id}`),
							}))
						"
					/>
					<h4 class="ps__heading">{{ t("layout.photos.interval") }}</h4>
					<div class="ps__stepper">
						<SkyButton
							icon="minus"
							icon-only
							:label="t('layout.photos.shorter')"
							@click="step(-1)"
						/>
						<span>{{
							t("layout.photos.seconds", { seconds: current.intervalSec })
						}}</span>
						<SkyButton
							icon="plus"
							icon-only
							:label="t('layout.photos.longer')"
							@click="step(1)"
						/>
					</div>
					<SkyToggle v-model="pair" :label="t('layout.photos.pair')" />
					<SkyToggle v-model="caption" :label="t('layout.photos.caption')" />
					<SkyToggle v-model="motion" :label="t('layout.photos.motion')" />
					<SkyToggle v-model="videos" :label="t('layout.photos.videos')" />
					<SkyToggle
						v-model="pauseWhenDimmed"
						:label="t('layout.photos.pauseWhenDimmed')"
					/>
				</template>
			</div>
		</div>
		<template #actions>
			<SkyButton
				variant="primary"
				:label="t('common.done')"
				@click="emit('close')"
			/>
		</template>
	</SkyDialog>
</template>

<style scoped>
.ps {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
}
.ps__heading {
	margin-block: var(--sky-space-2) 0;
	color: var(--sky-text-muted);
	font-size: var(--sky-text-body);
}
.ps__panel {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
	block-size: 720px;
	min-inline-size: min(760px, 100%);
}
.ps__sources {
	flex: 1;
	display: flex;
	gap: var(--sky-space-2);
	min-block-size: 0;
}
/* A side list joined to the chips beside it: these are parts of one choice. */
.ps__groups {
	flex: none;
	display: flex;
	flex-direction: column;
	inline-size: 250px;
	padding-inline-end: var(--sky-space-1);
	border-inline-end: 2px solid var(--sky-border);
}
.ps__group {
	display: flex;
	align-items: center;
	gap: var(--sky-space-1);
	min-block-size: var(--sky-hit-min);
	padding-inline: var(--sky-space-2);
	border: 0;
	border-radius: var(--sky-radius-control);
	background: none;
	color: var(--sky-text-muted);
	font: inherit;
	font-size: var(--sky-text-body);
	text-align: start;
	cursor: pointer;
	touch-action: manipulation;
}
.ps__group[aria-selected="true"] {
	background: var(--sky-surface-muted);
	box-shadow: inset 6px 0 0 var(--sky-accent);
	color: var(--sky-text);
	font-weight: var(--sky-weight-bold);
}
:global([dir="rtl"] .ps__group[aria-selected="true"]) {
	box-shadow: inset -6px 0 0 var(--sky-accent);
}
.ps__group:focus-visible {
	outline: 4px solid var(--sky-focus);
	outline-offset: -4px;
}
.ps__group-name {
	min-inline-size: 0;
	overflow-wrap: anywhere;
}
.ps__sources .ps__chips {
	flex: 1;
	max-block-size: 100%;
}
.ps__stepper {
	display: flex;
	align-items: center;
	gap: var(--sky-space-2);
	font-size: var(--sky-text-body);
}
.ps__muted {
	color: var(--sky-text-muted);
}
</style>
