<script setup lang="ts">
/**
 * Settings of one placed element, opened from the element in edit mode: whether it scrolls when
 * it does not fit (ADR-024), and the settings its type declares (ADR-025), such as the
 * calendar's view and month titles, which lists the Lists element shows, the weather's pages,
 * and the Commute element's pages and app.
 * Each element in each layout has its own. Changes apply at once (`layout.configure`, UI-only,
 * edit mode only, so behind the settings PIN when one is set).
 */
import type { ElementOptions } from "@skyhold/core";
import { SkyButton, SkyChoice, SkyDialog, SkyToggle } from "@skyhold/ui-kit";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { useInvoke } from "../bridge/useCore";
import CommuteElementSettings from "./CommuteElementSettings.vue";
import CamerasElementSettings from "./CamerasElementSettings.vue";
import ListsElementSettings from "./ListsElementSettings.vue";

export interface ElementSettingsTarget {
	bandId: string;
	slotId: string;
	type: string;
	options: ElementOptions;
	/** Whether it scrolls when it does not fit; null when its type cannot scroll. */
	scroll: boolean | null;
}

const props = defineProps<{ target: ElementSettingsTarget | null }>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const invoke = useInvoke();

const options = computed(() => props.target?.options ?? {});
function save(patch: ElementOptions) {
	if (!props.target) return;
	void invoke("layout.configure", {
		bandId: props.target.bandId,
		slotId: props.target.slotId,
		options: patch,
	});
}
const option = <T extends string | number | boolean>(key: string) =>
	computed({
		get: () => options.value[key] as T,
		set: (value: T) => save({ [key]: value }),
	});

const scroll = computed({
	get: () => props.target?.scroll === true,
	set: (scroll: boolean) => {
		if (props.target)
			void invoke("layout.configure", {
				bandId: props.target.bandId,
				slotId: props.target.slotId,
				scroll,
			});
	},
});
const view = option<string>("view");
const monthTitles = option<boolean>("monthTitles");
const defaultPage = option<string>("defaultPage");
const turnPages = option<boolean>("turnPages");
const MIN_TITLE = { min: 10, max: 24 };
const minTitlePx = computed(() => Number(options.value.monthMinTitlePx ?? 12));
const nudgeMinTitle = (delta: 1 | -1) =>
	save({
		monthMinTitlePx: Math.min(
			MIN_TITLE.max,
			Math.max(MIN_TITLE.min, minTitlePx.value + delta),
		),
	});
const title = computed(() =>
	props.target
		? t("layout.elementSettings.title", {
				name: t(`widgets.${props.target.type}`),
			})
		: "",
);
</script>

<template>
	<SkyDialog :open="!!target" :title="title" @close="emit('close')">
		<div v-if="target" class="es" :data-element-settings-for="target.type">
			<SkyToggle
				v-if="target.scroll !== null"
				v-model="scroll"
				:label="t('layout.elementSettings.scroll')"
				data-scroll-toggle
			/>
			<template v-if="target.type === 'agenda'">
				<div class="es__field">
					<span class="es__caption">{{
						t("layout.elementSettings.calendarView")
					}}</span>
					<SkyChoice
						v-model="view"
						:label="t('layout.elementSettings.calendarView')"
						:options="
							(['agenda', 'day', 'week', 'month'] as const).map((id) => ({
								id,
								label: t(`data.calendar.views.${id}`),
							}))
						"
					/>
				</div>
				<template v-if="view === 'month'">
					<SkyToggle
						v-model="monthTitles"
						:label="t('layout.elementSettings.monthTitles')"
					/>
					<div v-if="monthTitles" class="es__field">
						<span class="es__caption">{{
							t("layout.elementSettings.monthMinTitle")
						}}</span>
						<div class="es__stepper">
							<SkyButton
								icon="minimise"
								icon-only
								:label="t('layout.elementSettings.smaller')"
								:disabled="minTitlePx <= MIN_TITLE.min"
								@click="nudgeMinTitle(-1)"
							/>
							<span
								class="es__value"
								:style="{ fontSize: `${minTitlePx}px` }"
								>{{ t("layout.elementSettings.px", { px: minTitlePx }) }}</span
							>
							<SkyButton
								icon="plus"
								icon-only
								:label="t('layout.elementSettings.larger')"
								:disabled="minTitlePx >= MIN_TITLE.max"
								@click="nudgeMinTitle(1)"
							/>
						</div>
					</div>
				</template>
			</template>
			<ListsElementSettings
				v-else-if="target.type === 'lists'"
				:options="options"
				@save="save"
			/>
			<CamerasElementSettings
				v-else-if="target.type === 'cameras'"
				:options="options"
				@save="save"
			/>
			<template v-else-if="target.type === 'weather'">
				<div class="es__field">
					<span class="es__caption">{{
						t("layout.elementSettings.weatherPage")
					}}</span>
					<SkyChoice
						v-model="defaultPage"
						:label="t('layout.elementSettings.weatherPage')"
						:options="
							(['now', 'days'] as const).map((id) => ({
								id,
								label: t(`layout.elementSettings.weatherPages.${id}`),
							}))
						"
					/>
				</div>
				<SkyToggle
					v-model="turnPages"
					:label="t('layout.elementSettings.weatherTurnPages')"
					data-turn-pages
				/>
			</template>
			<CommuteElementSettings
				v-else-if="target.type === 'commute'"
				:options="options"
				@save="save"
			/>
		</div>
		<template #actions>
			<SkyButton
				variant="primary"
				:label="t('common.close')"
				@click="emit('close')"
			/>
		</template>
	</SkyDialog>
</template>

<style scoped>
.es {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-3);
	min-inline-size: 560px;
	max-inline-size: 100%;
}
.es__field {
	display: flex;
	flex-direction: column;
	gap: 6px;
}
.es__caption {
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
.es__stepper {
	display: flex;
	align-items: center;
	gap: var(--sky-hit-gap);
}
.es__value {
	min-inline-size: 5em;
	text-align: center;
}
</style>
