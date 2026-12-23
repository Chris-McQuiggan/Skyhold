<script setup lang="ts">
/**
 * Find and choose from a plugin's choices (ADR-031): what is typed is sent to
 * `plugins.lookup` after a pause, or, with `local`, the choices are loaded once and filtered
 * here. Choosing emits the item; the form decides what to store.
 */
import type { LookupItem } from "@skyhold/sdk";
import { computed, onBeforeUnmount, ref } from "vue";
import { useI18n } from "vue-i18n";
import { op } from "../api";
import { saysText } from "../i18n";
import { message } from "../use";

const props = withDefaults(
	defineProps<{
		instanceId: string;
		kind: string;
		label: string;
		/** Load every choice once and filter here, rather than asking for each word typed. */
		local?: boolean;
		/** Ids not to offer, such as those already chosen. */
		exclude?: readonly string[];
		/** With `local`, what the choices are about, such as a station's id. */
		about?: string;
	}>(),
	{ local: false, exclude: () => [] },
);
const emit = defineEmits<{ choose: [item: LookupItem] }>();
const { t } = useI18n();

const text = ref("");
const items = ref<LookupItem[]>([]);
const notice = ref("");
const error = ref("");
const busy = ref(false);
const loaded = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
let asked = 0;

async function ask(query?: string) {
	const mine = ++asked;
	busy.value = true;
	try {
		const r = await op("plugins.lookup", {
			instanceId: props.instanceId,
			kind: props.kind,
			...(query ? { query } : {}),
		});
		if (mine !== asked) return;
		if (r.ok) {
			items.value = r.items;
			notice.value = r.notice ?? "";
			error.value = "";
			loaded.value = true;
		} else {
			items.value = [];
			notice.value = "";
			error.value = saysText("says" in r ? r.says : undefined, r.message);
		}
	} catch (e) {
		if (mine === asked) error.value = message(e);
	} finally {
		if (mine === asked) busy.value = false;
	}
}

function typed() {
	if (props.local) {
		if (!loaded.value && !busy.value) void ask(props.about);
		return;
	}
	clearTimeout(timer);
	const q = text.value.trim();
	if (q.length < 2) {
		items.value = [];
		error.value = "";
		return;
	}
	timer = setTimeout(() => void ask(q), 350);
}
onBeforeUnmount(() => clearTimeout(timer));

const shown = computed(() => {
	const q = text.value.trim().toLowerCase();
	const left = items.value.filter((i) => !props.exclude.includes(i.id));
	if (!props.local) return left;
	return q
		? left.filter(
				(i) =>
					i.name.toLowerCase().includes(q) ||
					i.id.toLowerCase().includes(q) ||
					(i.detail ?? "").toLowerCase().includes(q),
			)
		: left;
});

function choose(item: LookupItem) {
	emit("choose", item);
	if (!props.local) {
		text.value = "";
		items.value = [];
	}
}
</script>

<template>
	<div class="lookup" :data-lookup="kind">
		<label>
			<span>{{ label }}</span>
			<input
				v-model="text"
				type="search"
				autocomplete="off"
				spellcheck="false"
				:placeholder="local ? t('lookup.filter') : t('lookup.typeTwo')"
				@input="typed"
				@focus="local && typed()"
			/>
		</label>
		<p v-if="busy" class="muted" role="status">{{ t("lookup.searching") }}</p>
		<p v-if="error" class="error">{{ error }}</p>
		<ul v-if="shown.length" class="choices">
			<li v-for="item in shown" :key="item.id">
				<button type="button" :data-choice="item.id" @click="choose(item)">
					{{ item.name }}
				</button>
				<span v-if="item.detail" class="muted"> {{ item.detail }}</span>
			</li>
		</ul>
		<p
			v-else-if="!busy && !error && (local ? loaded : text.trim().length >= 2)"
			class="muted"
		>
			{{ t("lookup.none") }}
		</p>
		<p v-if="notice" class="muted" data-notice>{{ notice }}</p>
	</div>
</template>

<style scoped>
.choices {
	list-style: none;
	padding: 0;
	margin-block: 0.25rem;
	max-block-size: 16rem;
	overflow-y: auto;
}
.choices li {
	padding-block: 0.15rem;
}
</style>
