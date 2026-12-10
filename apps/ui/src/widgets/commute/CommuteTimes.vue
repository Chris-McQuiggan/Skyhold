<script setup lang="ts">
/** Travel times: slower than usual is said in words, not only by colour (design 8.1). */
import { useI18n } from "vue-i18n";
import TickerText from "../TickerText.vue";
import CommuteAge from "./CommuteAge.vue";
import type { Destination, Shown } from "./useCommute";

defineProps<{ items: Array<Shown<Destination>> }>();
const { t } = useI18n();
const difference = (d: Destination) =>
	d.usualMinutes === undefined ? null : d.minutes - d.usualMinutes;
</script>

<template>
	<div class="times">
		<div v-for="s in items" :key="s.key" class="times__row">
			<TickerText class="times__name" :text="s.item?.name ?? s.id" />
			<template v-if="s.item">
				<strong class="times__minutes">{{
					t("data.minutes", { minutes: s.item.minutes })
				}}</strong>
				<span
					v-if="difference(s.item) !== null"
					class="times__delta"
					:class="{ 'times__delta--slow': difference(s.item)! >= 3 }"
				>
					{{
						difference(s.item)! >= 3
							? t("data.slower", { minutes: difference(s.item) })
							: difference(s.item)! <= -3
								? t("data.faster", { minutes: -difference(s.item)! })
								: t("data.asUsual")
					}}
				</span>
			</template>
			<span v-else class="times__delta">{{
				t("data.commute.unavailable")
			}}</span>
		</div>
		<CommuteAge :items="items" />
	</div>
</template>

<style scoped>
.times {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
}
.times__row {
	display: grid;
	grid-template-columns: minmax(0, 1fr) auto;
	gap: 2px var(--sky-space-2);
	font-size: var(--sky-text-body);
}
.times__minutes {
	font-size: var(--sky-text-large);
}
.times__delta {
	grid-column: 1 / -1;
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
.times__delta--slow {
	justify-self: start;
	padding: 2px var(--sky-space-1);
	border-radius: var(--sky-radius-s);
	background: var(--sky-warning-bg);
	color: var(--sky-warning-text);
}
</style>
