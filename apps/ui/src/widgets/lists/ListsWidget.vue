<script setup lang="ts">
/**
 * Lists widget (design 8.4, ADR-023): shopping and to-do lists from every `lists` provider, side
 * by side. Items are ticked, added and removed with the `lists.*` commands. The provider stays
 * authoritative, so a change shows as pending until its next update confirms or contradicts it.
 *
 * As a layout element it is a glance (ListsGlance): chosen lists, one at a time. As an app, the list
 * it is on is in its snapshot, where the core puts the one that someone asks for by voice.
 */
import type { ListsSnapshot } from "@skyhold/core";
import type { ShoppingList } from "@skyhold/sdk";
import { SkyButton, SkyIcon, SkyScrollArea, SkyTabs } from "@skyhold/ui-kit";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useInvoke } from "../../bridge/useCore";
import { formatAge } from "../../capabilities";
import { useSettings } from "../../settings";
import { useNow } from "../../time";
import ElementPlaceholder from "../ElementPlaceholder.vue";
import TextField from "../TextField.vue";
import { configuredOf } from "../../dock/apps";
import { useSideNav, useWidget } from "../context";
import ListsGlance from "./ListsGlance.vue";
import { useListItems } from "./useListItems";
import { useLists, useOpenOnList, type ShownList } from "./useLists";
import { useToast } from "../../toast";

const { t } = useI18n();
const invoke = useInvoke();
const settings = useSettings();
const now = useNow();
const lists = useLists();

const { instance, saveSnapshot } = useWidget();
const sideNav = useSideNav();
const openOnList = useOpenOnList();

const selectedId = computed(
	() => (instance.value.snapshot as ListsSnapshot | undefined)?.list,
);
const select = (list: string) => saveSnapshot({ list } satisfies ListsSnapshot);
// Opened by tapping the glance: start on the list it was showing.
watch(
	openOnList,
	(id) => {
		// The type's own app is what the tap opens, not another Lists app (ADR-029).
		if (!id || instance.value.element) return;
		if (configuredOf(instance.value) !== instance.value.type) return;
		select(id);
		openOnList.value = null;
	},
	{ immediate: true },
);
const selected = computed<ShownList | undefined>(
	() =>
		lists.value.find((l) => l.list.id === selectedId.value) ?? lists.value[0],
);
const tabs = computed(() =>
	lists.value.map((l) => ({ id: l.list.id, label: l.list.name })),
);
const tab = computed({
	get: () => selected.value?.list.id ?? "",
	set: select,
});

const { sections, openCount, editable, change } = useListItems(selected);
const adding = ref<Array<{ key: number; list: string; text: string }>>([]);
const toast = useToast();
let nextKey = 1;
// The provider's next update confirms or contradicts what is being added.
watch(
	() => selected.value?.list,
	() => (adding.value = []),
);
const showChecked = ref(false);

const draft = ref("");
async function add(): Promise<void> {
	const list = selected.value?.list;
	const text = draft.value.trim();
	if (!list || !text || !editable.value) return;
	const key = nextKey++;
	adding.value = [...adding.value, { key, list: list.id, text }];
	draft.value = "";
	const result = await invoke("lists.add", { list: list.id, text });
	if (result.status !== "ok") {
		adding.value = adding.value.filter((a) => a.key !== key);
		draft.value = text;
		toast(t("widgets.list.failed"), "lists.result");
	}
}

const pendingAdds = computed(() =>
	adding.value.filter((a) => a.list === selected.value?.list.id),
);

function listLabel(list: ShoppingList): string {
	return list.kind === "todo"
		? t("widgets.list.todo")
		: t("widgets.list.shopping");
}
</script>

<template>
	<ElementPlaceholder v-if="lists.length === 0" />
	<ListsGlance v-else-if="instance.element" :lists="lists" />
	<div
		v-else
		class="lists"
		:class="{
			'lists--stale': selected?.stale,
			'side-nav': sideNav && tabs.length > 1,
		}"
	>
		<!-- Shown last (CSS order): navigation sits at the bottom, within reach; in an app, in a
		     column beside the content (useSideNav). -->
		<SkyTabs
			v-if="tabs.length > 1"
			v-model="tab"
			class="lists__nav"
			:class="{ 'side-nav__nav': sideNav }"
			:tabs="tabs"
			:vertical="sideNav"
			:label="t('widgets.list.choose')"
		/>
		<div v-if="selected" class="lists__header">
			<h2 class="lists__title">{{ selected.list.name }}</h2>
			<span class="lists__meta">
				{{ listLabel(selected.list) }} ·
				{{ t("widgets.list.remaining", { count: openCount }, openCount) }}
			</span>
		</div>
		<p v-if="selected?.stale && selected.updatedAt" class="lists__notice">
			{{
				t("widgets.list.lastKnown", {
					age: formatAge(
						selected.updatedAt,
						now.epochMilliseconds,
						settings.locale,
					),
				})
			}}
		</p>
		<p v-else-if="selected?.list.readOnly" class="lists__notice">
			{{ t("widgets.list.readOnly") }}
		</p>

		<form v-if="editable" class="lists__add" @submit.prevent="add">
			<TextField
				v-model="draft"
				:maxlength="200"
				:label="t('widgets.list.addLabel')"
				:placeholder="t('widgets.list.addPlaceholder')"
				:enter-label="t('widgets.list.add')"
				@enter="add"
			/>
			<SkyButton
				variant="primary"
				icon="plus"
				:label="t('widgets.list.add')"
				:disabled="!draft.trim()"
				@click="add"
			/>
		</form>

		<SkyScrollArea class="lists__body">
			<p
				v-if="openCount === 0 && pendingAdds.length === 0"
				class="lists__empty"
			>
				{{ t("widgets.list.empty") }}
			</p>
			<section v-for="section in sections.open" :key="section.id">
				<h3 v-if="section.title" class="lists__group">{{ section.title }}</h3>
				<ul class="lists__items">
					<li
						v-for="row in section.rows"
						:key="row.item.id"
						class="lists__item"
						:class="{ 'lists__item--pending': row.pending }"
					>
						<button
							type="button"
							class="lists__tick"
							role="checkbox"
							:aria-checked="row.checked"
							:disabled="!editable || row.pending"
							@click="change(row, row.checked ? 'uncheck' : 'check')"
						>
							<span class="lists__box"
								><SkyIcon v-if="row.checked" name="check" :size="28"
							/></span>
							<span class="lists__text">
								{{ row.item.text }}
								<small v-if="row.item.sources?.length" class="lists__sources">
									{{ row.item.sources.join(", ") }}
								</small>
							</span>
						</button>
						<SkyButton
							v-if="editable"
							variant="quiet"
							icon="trash"
							icon-only
							:label="t('widgets.list.remove', { item: row.item.text })"
							:disabled="row.pending"
							@click="change(row, 'remove')"
						/>
					</li>
				</ul>
			</section>
			<ul v-if="pendingAdds.length" class="lists__items">
				<li
					v-for="a in pendingAdds"
					:key="a.key"
					class="lists__item lists__item--pending"
				>
					<span class="lists__tick">
						<span class="lists__box" />
						<span class="lists__text">{{ a.text }}</span>
					</span>
				</li>
			</ul>
			<template v-if="sections.done.length">
				<SkyButton
					variant="quiet"
					:icon="showChecked ? 'chevronUp' : 'chevronDown'"
					:label="
						t(
							'widgets.list.checked',
							{ count: sections.done.length },
							sections.done.length,
						)
					"
					@click="showChecked = !showChecked"
				/>
				<ul v-if="showChecked" class="lists__items lists__items--done">
					<li
						v-for="row in sections.done"
						:key="row.item.id"
						class="lists__item"
						:class="{ 'lists__item--pending': row.pending }"
					>
						<button
							type="button"
							class="lists__tick"
							role="checkbox"
							:aria-checked="row.checked"
							:disabled="!editable || row.pending"
							@click="change(row, row.checked ? 'uncheck' : 'check')"
						>
							<span class="lists__box"
								><SkyIcon v-if="row.checked" name="check" :size="28"
							/></span>
							<span class="lists__text">{{ row.item.text }}</span>
						</button>
						<SkyButton
							v-if="editable"
							variant="quiet"
							icon="trash"
							icon-only
							:label="t('widgets.list.remove', { item: row.item.text })"
							:disabled="row.pending"
							@click="change(row, 'remove')"
						/>
					</li>
				</ul>
			</template>
		</SkyScrollArea>
	</div>
</template>

<style scoped>
.lists {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
	block-size: 100%;
	min-block-size: 0;
	box-sizing: border-box;
}
.lists__nav {
	order: 1;
	padding-block-start: var(--sky-space-1);
	border-block-start: 1px solid var(--sky-border);
}
.lists__header {
	display: flex;
	align-items: baseline;
	flex-wrap: wrap;
	gap: var(--sky-space-2);
}
.lists__title {
	margin: 0;
	font-size: var(--sky-text-heading);
}
.lists__meta,
.lists__sources {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
.lists__sources {
	display: block;
}
.lists__notice {
	margin: 0;
	padding: var(--sky-space-1) var(--sky-space-2);
	border-radius: var(--sky-radius-s);
	background: var(--sky-warning-bg);
	color: var(--sky-warning-text);
	font-size: var(--sky-text-body);
}
.lists__add {
	display: flex;
	gap: var(--sky-hit-gap);
}
.lists__body {
	flex: 1;
}
.lists__empty {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-body);
}
.lists__group {
	margin-block: var(--sky-space-2) var(--sky-space-1);
	font-size: var(--sky-text-body);
	color: var(--sky-text-muted);
}
.lists__items {
	margin: 0;
	padding: 0;
	list-style: none;
}
.lists__item {
	display: flex;
	align-items: center;
	gap: var(--sky-hit-gap);
	border-block-end: 1px solid var(--sky-border);
}
.lists__item--pending {
	opacity: 0.55;
}
.lists__tick {
	display: flex;
	flex: 1;
	align-items: center;
	gap: var(--sky-space-2);
	min-block-size: var(--sky-hit-min);
	padding: 0;
	border: 0;
	background: none;
	color: inherit;
	font: inherit;
	font-size: var(--sky-text-body);
	text-align: start;
	cursor: pointer;
	touch-action: manipulation;
}
.lists__box {
	display: inline-flex;
	flex: none;
	align-items: center;
	justify-content: center;
	inline-size: 40px;
	block-size: 40px;
	border: 3px solid var(--sky-border);
	border-radius: var(--sky-radius-s);
}
.lists__items--done .lists__text {
	text-decoration: line-through;
	color: var(--sky-text-muted);
}
</style>
