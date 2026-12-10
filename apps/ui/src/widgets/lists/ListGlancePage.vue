<script setup lang="ts">
/** One list in the glance: its name, how much is left, and its open items, large, to tick. */
import { SkyIcon, SkyScrollArea } from "@skyhold/ui-kit";
import { ref, toRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { formatAge } from "../../capabilities";
import { useSettings } from "../../settings";
import { useNow } from "../../time";
import { useListItems } from "./useListItems";
import type { ShownList } from "./useLists";

const props = defineProps<{ shown: ShownList; current: boolean }>();
const { t } = useI18n();
const settings = useSettings();
const now = useNow();
const { sections, openCount, editable, change } = useListItems(
	toRef(props, "shown"),
);

const area = ref<InstanceType<typeof SkyScrollArea> | null>(null);
const toTop = () => area.value?.viewport?.scrollTo({ top: 0 });
// A list always comes into view from its top.
watch(
	() => props.current,
	(current) => current && toTop(),
);
defineExpose({ toTop });
</script>

<template>
	<section class="page" :aria-label="shown.list.name">
		<header class="page__head">
			<h2 class="page__title">{{ shown.list.name }}</h2>
			<span class="page__meta">{{
				t("widgets.list.remaining", { count: openCount }, openCount)
			}}</span>
		</header>
		<p v-if="shown.stale && shown.updatedAt" class="page__stale">
			{{
				t("widgets.list.staleShort", {
					age: formatAge(
						shown.updatedAt,
						now.epochMilliseconds,
						settings.locale,
					),
				})
			}}
		</p>
		<SkyScrollArea ref="area" class="page__body">
			<div>
				<p v-if="openCount === 0" class="page__empty">
					{{ t("widgets.list.empty") }}
				</p>
				<template v-for="section in sections.open" :key="section.id">
					<h3 v-if="section.title" class="page__group">{{ section.title }}</h3>
					<ul class="page__items">
						<li v-for="row in section.rows" :key="row.item.id">
							<button
								v-if="editable"
								type="button"
								role="checkbox"
								class="page__item"
								:class="{ 'page__item--pending': row.pending }"
								:aria-checked="row.checked"
								:disabled="row.pending"
								@click.stop="change(row, row.checked ? 'uncheck' : 'check')"
							>
								<span class="page__box"
									><SkyIcon v-if="row.checked" name="check" :size="24"
								/></span>
								<span class="page__text">{{ row.item.text }}</span>
							</button>
							<div v-else class="page__item">
								<span class="page__text">{{ row.item.text }}</span>
							</div>
						</li>
					</ul>
				</template>
			</div>
		</SkyScrollArea>
	</section>
</template>

<style scoped>
.page {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
	box-sizing: border-box;
	padding: var(--sky-space-3) var(--sky-space-3) 0;
}
.page__head {
	display: flex;
	align-items: baseline;
	justify-content: space-between;
	gap: var(--sky-space-2);
}
.page__title {
	min-inline-size: 0;
	margin: 0;
	overflow: hidden;
	font-size: var(--sky-text-large);
	text-overflow: ellipsis;
	white-space: nowrap;
}
.page__meta {
	flex: none;
	color: var(--sky-text-muted);
	font-size: var(--sky-text-body);
}
.page__stale {
	margin: 0;
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
.page__body {
	flex: 1;
}
.page__empty {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-body);
}
.page__group {
	margin-block: var(--sky-space-1) 0;
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
.page__items {
	margin: 0;
	padding: 0;
	list-style: none;
}
.page__item {
	display: flex;
	align-items: center;
	gap: var(--sky-space-2);
	box-sizing: border-box;
	inline-size: 100%;
	min-block-size: var(--sky-hit-min);
	padding: 0;
	border: 0;
	background: none;
	color: inherit;
	font: inherit;
	font-size: var(--sky-text-large);
	text-align: start;
}
button.page__item {
	cursor: pointer;
}
.page__item--pending {
	opacity: 0.55;
}
.page__box {
	display: inline-flex;
	flex: none;
	align-items: center;
	justify-content: center;
	inline-size: 32px;
	block-size: 32px;
	border: 3px solid var(--sky-border);
	border-radius: var(--sky-radius-s);
}
.page__text {
	min-inline-size: 0;
	overflow-wrap: anywhere;
}
@container lists-glance (max-inline-size: 340px) {
	.page {
		padding: var(--sky-space-2) var(--sky-space-2) 0;
	}
	.page__head {
		flex-direction: column;
		gap: 0;
	}
	.page__title {
		max-inline-size: 100%;
	}
	.page__item {
		gap: var(--sky-space-1);
		font-size: var(--sky-text-body);
	}
}
</style>
