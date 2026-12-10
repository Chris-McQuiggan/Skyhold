<script setup lang="ts">
/**
 * The time zone (design 8, i18n), in Settings › General and setup: a region, then a place in it.
 * Places are the IANA names, which are identifiers rather than translated text.
 */
import { SkyButton, SkyScrollArea } from "@skyhold/ui-kit";
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useInvoke } from "../bridge/useCore";
import { useSettings } from "../settings";
import { formatTime, useNow } from "../time";

const { t } = useI18n();
const invoke = useInvoke();
const settings = useSettings();
const now = useNow();
const choosing = ref(false);
const failed = ref(false);
const region = ref("");

const OTHER = "UTC";
const regionOf = (zone: string) =>
	zone.includes("/") ? zone.slice(0, zone.indexOf("/")) : OTHER;
const placeOf = (zone: string) =>
	zone.slice(zone.indexOf("/") + 1).replaceAll("_", " ");
const zones = [...new Set([...Intl.supportedValuesOf("timeZone"), "UTC"])];
const regions = [...new Set(zones.map(regionOf))];
const places = computed(() =>
	zones.filter((z) => regionOf(z) === region.value),
);
const clock = computed(() =>
	formatTime(now.value, settings.value.locale, settings.value.timeZone),
);

function start() {
	region.value = regionOf(settings.value.timeZone);
	choosing.value = !choosing.value;
}
async function choose(timeZone: string) {
	const result = await invoke("settings.update", { timeZone });
	failed.value = result.status !== "ok";
	if (!failed.value) choosing.value = false;
}
</script>

<template>
	<div class="tz" data-settings="time-zone">
		<span class="tz__note">{{ t("setup.timeZone.title") }}</span>
		<div class="tz__row">
			<strong>{{ placeOf(settings.timeZone) }}</strong>
			<span>{{ t("setup.timeZone.now", { time: clock }) }}</span>
			<SkyButton
				:label="t('setup.timeZone.change')"
				:aria-expanded="choosing"
				data-time-zone-change
				@click="start"
			/>
		</div>
		<template v-if="choosing">
			<div
				class="tz__row"
				role="group"
				:aria-label="t('setup.timeZone.regions')"
			>
				<SkyButton
					v-for="r in regions"
					:key="r"
					:label="r"
					:pressed="r === region"
					@click="region = r"
				/>
			</div>
			<SkyScrollArea :key="region" class="tz__places">
				<div class="tz__row">
					<SkyButton
						v-for="z in places"
						:key="z"
						:label="placeOf(z)"
						:pressed="z === settings.timeZone"
						:data-zone="z"
						@click="choose(z)"
					/>
				</div>
			</SkyScrollArea>
		</template>
		<small v-if="failed" class="tz__note" role="alert">{{
			t("setup.failed")
		}}</small>
	</div>
</template>

<style scoped>
.tz {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
}
.tz__note {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
.tz__row {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--sky-hit-gap);
}
.tz__places {
	block-size: 320px;
}
</style>
