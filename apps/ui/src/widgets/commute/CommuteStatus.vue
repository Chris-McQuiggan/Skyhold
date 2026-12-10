<script setup lang="ts">
/** Line status: every line in its place, its status in words, disruptions highlighted. */
import type { TransitLine } from "@skyhold/sdk";
import { useI18n } from "vue-i18n";
import TickerText from "../TickerText.vue";
import CommuteAge from "./CommuteAge.vue";
import { isDisrupted } from "./transit";
import type { Shown } from "./useCommute";

defineProps<{ items: Array<Shown<TransitLine>> }>();
const { t } = useI18n();
</script>

<template>
	<div class="lines">
		<span class="lines__caption">{{ t("data.transit.title") }}</span>
		<ul class="lines__lines">
			<li
				v-for="s in items"
				:key="s.key"
				class="lines__line"
				:class="{
					'lines__line--disrupted': s.item && isDisrupted(s.item.status),
				}"
				:data-commute-line="s.key"
			>
				<div class="lines__line-body">
					<span
						class="lines__swatch"
						:style="
							s.item?.colour ? { backgroundColor: s.item.colour } : undefined
						"
						aria-hidden="true"
					/>
					<span class="lines__line-name">
						<TickerText :text="s.item?.name ?? s.id" />
						<span v-if="s.item?.scope === 'operator'" class="lines__scope">{{
							t("data.commute.wholeCompany")
						}}</span>
					</span>
					<span class="lines__status">{{
						s.item
							? t(`data.transit.statuses.${s.item.status}`)
							: t("data.commute.unavailable")
					}}</span>
				</div>
			</li>
		</ul>
		<CommuteAge :items="items" />
	</div>
</template>

<style scoped>
.lines {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
}
.lines__caption,
.lines__scope {
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
.lines__scope {
	display: block;
}
/*
 * Lines read down each column, and the element adds columns as it widens. Each column is wide
 * enough for a name and its status on one line; every line in a column picks the same layout
 * from the column's width, so statuses never alternate between beside and under their names.
 */
.lines__lines {
	columns: 16em;
	column-gap: var(--sky-space-3);
	margin: 0;
	padding: 0;
	list-style: none;
	font-size: var(--sky-text-body);
}
.lines__line {
	container-type: inline-size;
	break-inside: avoid;
	padding-block: 2px;
}
/* Narrow: the status sits under the name. A long name moves along. */
.lines__line-body {
	display: grid;
	grid-template-columns: auto minmax(0, 1fr);
	grid-template-areas:
		"swatch name"
		"swatch status";
	column-gap: var(--sky-space-2);
	align-items: center;
}
/* Wide enough: name and status on one line, statuses aligned at the end. */
@container (min-inline-size: 15em) {
	.lines__line-body {
		grid-template-columns: auto minmax(0, 1fr) auto;
		grid-template-areas: "swatch name status";
	}
}
.lines__swatch {
	grid-area: swatch;
	align-self: stretch;
	inline-size: 0.5rem;
	min-block-size: 1.2em;
	border-radius: 2px;
	/* Keeps dark line colours (the Northern line's black) visible on a dark surface. */
	outline: 1px solid var(--sky-border);
	background: var(--sky-surface-muted);
}
.lines__line-name {
	grid-area: name;
	line-height: 1.25;
}
.lines__status {
	grid-area: status;
	justify-self: start;
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
	white-space: nowrap;
}
@container (min-inline-size: 15em) {
	.lines__status {
		justify-self: end;
	}
}
.lines__line--disrupted .lines__status {
	padding: 0 var(--sky-space-1);
	border-radius: var(--sky-radius-s);
	background: var(--sky-warning-bg);
	color: var(--sky-warning-text);
	font-weight: var(--sky-weight-bold);
}
</style>
