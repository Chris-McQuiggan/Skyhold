<script setup lang="ts">
/**
 * The Commute element's own settings (ADR-034): which app it shows, its pages, whether they turn,
 * and the page shown. Where each page's data comes from is the app's, set up on the admin remote.
 */
import {
	COMMUTE_PAGES,
	commutePages,
	type CommutePageId,
	type ConfiguredWidget,
	type ElementOptions,
} from "@skyhold/core";
import {
	SkyButton,
	SkyChip,
	SkyChips,
	SkyChoice,
	SkyToggle,
} from "@skyhold/ui-kit";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState } from "../bridge/useCore";
import RotateEverySetting from "./RotateEverySetting.vue";

const PAGES = Object.keys(COMMUTE_PAGES) as CommutePageId[];

const props = defineProps<{ options: ElementOptions }>();
const emit = defineEmits<{ save: [patch: ElementOptions] }>();
const { t } = useI18n();
const configured = useCoreState<Record<string, ConfiguredWidget>>(
	"settings.widgets",
	{},
);

const toggle = (key: string) =>
	computed({
		get: () => props.options[key] !== false,
		set: (on: boolean) => emit("save", { [key]: on }),
	});
const carousel = toggle("carousel");
const rotate = toggle("rotate");
const page = computed({
	get: () => String(props.options.page ?? "times"),
	set: (page: string) => emit("save", { page }),
});
const none = computed(() => commutePages(props.options).length === 0);

const chosenApp = computed(
	() => (props.options.app as readonly string[] | undefined)?.[0] ?? "commute",
);
const apps = computed(() => {
	const all = Object.values(configured.value)
		.filter((w) => w.type === "commute")
		.map((w) => ({ id: w.id, label: w.name ?? t("widgets.commute") }));
	// A removed app stays chosen until another is.
	if (!all.some((a) => a.id === chosenApp.value))
		all.push({
			id: chosenApp.value,
			label: t("layout.elementSettings.commuteAppGone"),
		});
	return all;
});
const app = computed({
	get: () => chosenApp.value,
	set: (id: string) => emit("save", { app: id === "commute" ? [] : [id] }),
});

const rows = computed(() => Number(props.options.departureRows ?? 3));
</script>

<template>
	<div v-if="apps.length > 1" class="ces__field">
		<span class="ces__caption">{{
			t("layout.elementSettings.commuteApp")
		}}</span>
		<SkyChoice
			v-model="app"
			:label="t('layout.elementSettings.commuteApp')"
			:options="apps"
			data-commute-app
		/>
	</div>
	<SkyToggle
		v-model="carousel"
		:label="t('layout.elementSettings.commuteCarousel')"
		data-commute-carousel
	/>
	<div v-if="carousel" class="ces__field">
		<span class="ces__caption">{{
			t("layout.elementSettings.commutePages")
		}}</span>
		<SkyChips :label="t('layout.elementSettings.commutePages')">
			<SkyChip
				v-for="id in PAGES"
				:key="id"
				:label="t(`data.commute.pages.${id}`)"
				:model-value="options[COMMUTE_PAGES[id].option] !== false"
				:data-commute-page="id"
				@update:model-value="
					emit('save', {
						[COMMUTE_PAGES[id].option]:
							options[COMMUTE_PAGES[id].option] === false,
					})
				"
			/>
		</SkyChips>
		<p v-if="none" class="ces__note">
			{{ t("layout.elementSettings.commuteNoPages") }}
		</p>
	</div>
	<div class="ces__field">
		<span class="ces__caption">{{
			carousel
				? t("layout.elementSettings.commuteFirst")
				: t("layout.elementSettings.commuteOnly")
		}}</span>
		<SkyChoice
			v-model="page"
			:label="t('layout.elementSettings.commuteOnly')"
			:options="
				PAGES.map((id) => ({ id, label: t(`data.commute.pages.${id}`) }))
			"
		/>
	</div>
	<SkyToggle
		v-if="carousel"
		v-model="rotate"
		:label="t('layout.elementSettings.commuteRotate')"
		data-commute-rotate
	/>
	<RotateEverySetting
		v-if="carousel && rotate"
		:options="options"
		:label="t('layout.elementSettings.commuteRotateEvery')"
		@save="emit('save', $event)"
	/>
	<div class="ces__field">
		<span class="ces__caption">{{
			t("layout.elementSettings.commuteRows")
		}}</span>
		<div class="ces__stepper">
			<SkyButton
				icon="minus"
				icon-only
				:label="t('layout.elementSettings.fewer')"
				:disabled="rows <= 1"
				@click="emit('save', { departureRows: rows - 1 })"
			/>
			<span class="ces__value">{{ rows }}</span>
			<SkyButton
				icon="plus"
				icon-only
				:label="t('layout.elementSettings.more')"
				:disabled="rows >= 10"
				@click="emit('save', { departureRows: rows + 1 })"
			/>
		</div>
	</div>
</template>

<style scoped>
.ces__field {
	display: flex;
	flex-direction: column;
	gap: 6px;
}
.ces__caption,
.ces__note {
	margin: 0;
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
.ces__stepper {
	display: flex;
	align-items: center;
	gap: var(--sky-hit-gap);
}
.ces__value {
	min-inline-size: 8em;
	text-align: center;
}
</style>
