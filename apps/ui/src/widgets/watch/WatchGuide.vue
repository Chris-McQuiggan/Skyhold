<script setup lang="ts">
/**
 * The Live TV guide (docs/plugins/jellyfin.md, Watch widget, Guide): channels down the side and
 * time across, starting at the current half hour with a "now" line. The grid scrolls by drag and
 * by Earlier and Later; Now returns to the present. Favourite channels come first. Tapping a
 * programme opens its details (Watch when on now, Record). When the provider answers from its
 * cache, the guide says how old it is and Watch is off.
 */
import type { Channel, Programme, VideoQueries } from "@skyhold/sdk";
import { SkyButton, SkyScrollArea } from "@skyhold/ui-kit";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { formatAge, useCapabilityQuery } from "../../capabilities";
import { useSettings } from "../../settings";
import { useNow } from "../../time";
import {
	formatClock,
	GUIDE_HOURS_SHOWN,
	GUIDE_PX_PER_MIN,
	halfHour,
	isOn,
	placement,
} from "./model";

const props = defineProps<{ channels: Channel[] }>();
const emit = defineEmits<{
	open: [programme: Programme];
	stale: [cachedAt: string | null];
}>();

const { t } = useI18n();
const ask = useCapabilityQuery();
const settings = useSettings();
const now = useNow();
const nowMs = computed(() => now.value.epochMilliseconds);

const origin = ref(halfHour(Date.now()));
const end = computed(() => origin.value + GUIDE_HOURS_SHOWN * 3_600_000);
const rows = ref<Record<string, Programme[]>>({});
const cachedAt = ref<string | null>(null);
const failed = ref(false);
const next = ref<string | undefined>();

const ordered = computed(() =>
	[...props.channels].sort(
		(a, b) => Number(!!b.favourite) - Number(!!a.favourite),
	),
);
const shown = computed(() =>
	ordered.value.filter((c) => rows.value[c.id] !== undefined),
);

async function load(more = false) {
	const from = new Date(origin.value).toISOString();
	const to = new Date(end.value).toISOString();
	const r = await ask<VideoQueries["tv.guide"]["result"]>(
		"tv.live",
		"tv.guide",
		{
			from,
			to,
			limit: 50,
			...(more && next.value ? { cursor: next.value } : {}),
		},
	);
	if (!r.ok) {
		failed.value = true;
		return;
	}
	failed.value = false;
	const out = more ? { ...rows.value } : {};
	for (const row of r.result.rows) out[row.channelId] = row.programmes;
	rows.value = out;
	next.value = r.result.next;
	cachedAt.value = r.result.cachedAt ?? null;
	emit("stale", cachedAt.value);
}
watch(origin, () => void load(), { immediate: true });
// Now and next moves on the minute; refetch the window on the half hour.
watch(
	() => halfHour(nowMs.value),
	(half) => {
		if (half > origin.value && half - origin.value < 3_600_000) void load();
	},
);

const slots = computed(() => {
	const out: number[] = [];
	for (let t = origin.value; t < end.value; t += 1_800_000) out.push(t);
	return out;
});
const widthPx = GUIDE_HOURS_SHOWN * 60 * GUIDE_PX_PER_MIN;
const nowLine = computed(() =>
	nowMs.value >= origin.value && nowMs.value < end.value
		? ((nowMs.value - origin.value) / 60_000) * GUIDE_PX_PER_MIN
		: null,
);
const time = (ms: number) =>
	formatClock(
		new Date(ms).toISOString(),
		settings.value.locale,
		settings.value.timeZone,
	);
const shift = (hours: number) => {
	const target = origin.value + hours * 3_600_000;
	// Not before the present half hour: the guide has no past.
	origin.value = Math.max(halfHour(nowMs.value), target);
};
</script>

<template>
	<div class="guide" data-watch-guide>
		<p v-if="cachedAt" class="guide__note">
			{{
				t("widgets.watchView.guideCached", {
					age: formatAge(Date.parse(cachedAt), nowMs, settings.locale),
				})
			}}
		</p>
		<p v-else-if="failed" class="guide__note">
			{{ t("widgets.watchView.unavailable") }}
		</p>
		<SkyScrollArea class="guide__scroll">
			<div class="guide__grid" :style="{ '--guide-width': `${widthPx}px` }">
				<div class="guide__head">
					<span class="guide__corner" />
					<div class="guide__times">
						<span
							v-for="s in slots"
							:key="s"
							class="guide__time"
							:style="{ inlineSize: `${30 * GUIDE_PX_PER_MIN}px` }"
							>{{ time(s) }}</span
						>
					</div>
				</div>
				<div v-for="c in shown" :key="c.id" class="guide__row">
					<div class="guide__channel">
						<img v-if="c.logo" :src="c.logo.small" alt="" loading="lazy" />
						<span>
							<small v-if="c.number">{{ c.number }}</small>
							{{ c.name }}
						</span>
					</div>
					<div class="guide__line">
						<template v-for="p in rows[c.id]" :key="p.id">
							<button
								v-if="placement(p, origin, end)"
								type="button"
								class="guide__programme"
								:class="{ 'guide__programme--on': isOn(p, nowMs) }"
								:style="{
									insetInlineStart: `${placement(p, origin, end)!.start}px`,
									inlineSize: `${placement(p, origin, end)!.size}px`,
								}"
								@click="emit('open', p)"
							>
								<span class="guide__title">{{ p.title }}</span>
								<span
									v-if="p.timer || p.seriesTimer"
									class="guide__mark"
									:class="{ 'guide__mark--series': p.seriesTimer }"
									:aria-label="
										p.seriesTimer
											? t('widgets.watchView.seriesRecording')
											: t('widgets.watchView.recording')
									"
								/>
							</button>
						</template>
						<span
							v-if="nowLine !== null"
							class="guide__now"
							:style="{ insetInlineStart: `${nowLine}px` }"
						/>
					</div>
				</div>
			</div>
		</SkyScrollArea>
		<nav class="guide__nav">
			<SkyButton
				icon="previous"
				:label="t('widgets.watchView.earlier')"
				:disabled="origin <= halfHour(nowMs)"
				@click="shift(-2)"
			/>
			<SkyButton
				:label="t('widgets.watchView.now')"
				@click="origin = halfHour(nowMs)"
			/>
			<SkyButton
				icon="next"
				:label="t('widgets.watchView.later')"
				@click="shift(2)"
			/>
			<SkyButton
				v-if="next"
				:label="t('widgets.watchView.moreChannels')"
				@click="load(true)"
			/>
		</nav>
	</div>
</template>

<style scoped>
.guide {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
	block-size: 100%;
	min-block-size: 0;
}
.guide__note {
	margin: 0;
	color: var(--sky-text-muted);
}
.guide__scroll {
	flex: 1;
}
.guide__grid {
	--channel-width: 9rem;
	display: grid;
	inline-size: max-content;
}
.guide__head,
.guide__row {
	display: grid;
	grid-template-columns: var(--channel-width) var(--guide-width);
}
.guide__head {
	position: sticky;
	inset-block-start: 0;
	z-index: 2;
	background: var(--sky-surface);
}
.guide__corner,
.guide__channel {
	position: sticky;
	inset-inline-start: 0;
	z-index: 1;
	background: var(--sky-surface);
}
.guide__times {
	display: flex;
}
.guide__time {
	padding-inline-start: var(--sky-space-1);
	border-inline-start: 1px solid var(--sky-border);
	color: var(--sky-text-muted);
}
.guide__channel {
	display: flex;
	align-items: center;
	gap: var(--sky-space-1);
	min-block-size: var(--sky-hit-min);
	padding-inline: var(--sky-space-1);
	border-block-end: 1px solid var(--sky-border);
}
.guide__channel img {
	inline-size: 2.5rem;
	block-size: 2.5rem;
	object-fit: contain;
}
.guide__line {
	position: relative;
	min-block-size: var(--sky-hit-min);
	border-block-end: 1px solid var(--sky-border);
}
.guide__programme {
	position: absolute;
	inset-block: 2px;
	display: flex;
	align-items: center;
	gap: var(--sky-space-1);
	padding-inline: var(--sky-space-2);
	overflow: hidden;
	border: 1px solid var(--sky-border);
	border-radius: var(--sky-radius-m);
	background: var(--sky-surface-muted);
	color: inherit;
	font: inherit;
	text-align: start;
}
.guide__programme--on {
	border-color: var(--sky-accent);
}
.guide__title {
	overflow: hidden;
	white-space: nowrap;
	text-overflow: ellipsis;
}
.guide__mark {
	flex: none;
	inline-size: 0.75rem;
	block-size: 0.75rem;
	border-radius: 50%;
	background: var(--sky-danger);
}
.guide__mark--series {
	box-shadow:
		0 0 0 3px var(--sky-surface),
		0 0 0 5px var(--sky-danger);
}
.guide__now {
	position: absolute;
	inset-block: 0;
	inline-size: 2px;
	background: var(--sky-accent);
	pointer-events: none;
}
.guide__nav {
	display: flex;
	flex-wrap: wrap;
	gap: var(--sky-hit-gap);
}
</style>
