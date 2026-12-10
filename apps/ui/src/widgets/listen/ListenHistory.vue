<script setup lang="ts">
/**
 * Where a book or episode has been listened to (docs/plugins/audiobookshelf.md, D10), to put a
 * wrong place right: sessions on any device, and places that moved from this hub. Each row can be
 * gone back to; the place that replaces joins the history, so that can be undone too.
 */
import type { SpokenHistoryEntry } from "@skyhold/sdk";
import { SkyButton, SkyDialog } from "@skyhold/ui-kit";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { useSettings } from "../../settings";
import { formatShortDate, formatTime, useNow } from "../../time";
import { clock } from "../music/usePlayers";
import { hoursMinutes, returnPlace } from "./model";

const props = defineProps<{
	open: boolean;
	title: string;
	/** Null while loading; undefined when it could not be read. */
	entries: SpokenHistoryEntry[] | null | undefined;
	/** The provider was unreachable: only what moved on this hub. */
	partial?: boolean;
	/** The place now, which needs no going back to. */
	place: number | null;
	canReturn: boolean;
	busy: boolean;
}>();
const emit = defineEmits<{ close: []; back: [seconds: number] }>();
const { t, locale } = useI18n();
const settings = useSettings();
const now = useNow();

function when(iso: string): string {
	const zone = settings.value.timeZone;
	const at = Temporal.Instant.from(iso);
	const day = at.toZonedDateTimeISO(zone).toPlainDate();
	const days = now.value.toZonedDateTimeISO(zone).toPlainDate().since(day).days;
	const time = formatTime(at, locale.value, zone);
	if (days === 0) return t("widgets.listenView.history.today", { time });
	if (days === 1) return t("widgets.listenView.history.yesterday", { time });
	return t("widgets.listenView.history.on", {
		day: formatShortDate(at, locale.value, zone),
		time,
	});
}
function what(e: SpokenHistoryEntry): string {
	if (e.reason)
		return t(`widgets.listenView.history.reasons.${e.reason}`, {
			from: clock(e.fromSec),
			to: clock(e.toSec),
		});
	return e.here
		? t("widgets.listenView.history.here")
		: (e.device ?? t("widgets.listenView.history.otherDevice"));
}
function listened(e: SpokenHistoryEntry): string | null {
	if (!e.listenedSec) return null;
	const { h, m } = hoursMinutes(e.listenedSec);
	return t("widgets.listenView.history.listened", {
		time: h
			? t("widgets.listenView.hoursMinutes", { h, m })
			: t("widgets.listenView.minutes", { m }),
	});
}
const rows = computed(() =>
	(props.entries ?? []).map((e) => {
		const to = returnPlace(e);
		return {
			e,
			to,
			current: props.place !== null && Math.abs(to - props.place) < 5,
			detail: [when(e.at), listened(e)].filter(Boolean).join(" · "),
		};
	}),
);
</script>

<template>
	<SkyDialog :open="open" :title="title" @close="emit('close')">
		<p v-if="entries === null" class="history__muted">
			{{ t("widgets.listenView.history.loading") }}
		</p>
		<p v-else-if="entries === undefined" class="history__muted">
			{{ t("widgets.listenView.history.failed") }}
		</p>
		<template v-else>
			<p v-if="partial" class="history__muted" data-history-partial>
				{{ t("widgets.listenView.history.partial") }}
			</p>
			<p v-if="!rows.length" class="history__muted">
				{{ t("widgets.listenView.history.none") }}
			</p>
			<ul class="history">
				<li v-for="(r, n) in rows" :key="n" class="history__row" data-history>
					<span class="history__text">
						<strong>{{ what(r.e) }}</strong>
						<span v-if="!r.e.reason" class="history__place">{{
							t("widgets.listenView.history.range", {
								from: clock(r.e.fromSec),
								to: clock(r.e.toSec),
							})
						}}</span>
						<small class="history__muted">{{ r.detail }}</small>
					</span>
					<small v-if="r.current" class="history__muted">{{
						t("widgets.listenView.history.current")
					}}</small>
					<SkyButton
						v-else-if="canReturn"
						:label="
							t('widgets.listenView.history.goBack', { time: clock(r.to) })
						"
						:disabled="busy"
						data-history-back
						@click="emit('back', r.to)"
					/>
				</li>
			</ul>
		</template>
		<template #actions>
			<SkyButton
				:label="t('widgets.listenView.history.close')"
				@click="emit('close')"
			/>
		</template>
	</SkyDialog>
</template>

<style scoped>
.history {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
	margin: 0;
	padding: 0;
	list-style: none;
}
.history__row {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
	gap: var(--sky-space-1) var(--sky-space-2);
	padding-block: var(--sky-space-1);
	border-block-end: 1px solid var(--sky-surface-muted);
}
.history__text {
	display: flex;
	flex: 1 1 240px;
	flex-direction: column;
	min-inline-size: 0;
	overflow-wrap: anywhere;
}
.history__place {
	font-variant-numeric: tabular-nums;
}
.history__muted {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
</style>
