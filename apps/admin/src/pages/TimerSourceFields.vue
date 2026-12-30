<script setup lang="ts">
/**
 * Where the hub's timers are kept (ADR-049): the choice, and where they are now and why. What is
 * in use is the hub's own account of it, so it stays as it is until the page is saved.
 */
import type { TimerSourceSetting, TimerSourceView } from "@skyhold/core";
import { computed } from "vue";
import { useI18n } from "vue-i18n";

const setting = defineModel<TimerSourceSetting>({ required: true });
const { view } = defineProps<{ view: TimerSourceView }>();
const { t } = useI18n();

/** A list's ID, or one of the two choices that are none. */
const chosen = computed({
	get: () =>
		setting.value.use === "list" ? setting.value.list : setting.value.use,
	set: (id) => {
		setting.value =
			id === "automatic" || id === "hub"
				? { use: id }
				: { use: "list", list: id };
	},
});
const listId = computed(() =>
	setting.value.use === "list" ? setting.value.list : null,
);
const list = computed(() => view.lists.find((l) => l.id === listId.value));
/** A chosen list that is not there now stays the choice. */
const missing = computed(() => {
	if (!listId.value || list.value) return null;
	return view.list?.id === listId.value ? view.list.name : listId.value;
});

/** Whose list it is only has to be said here when no voice assistant says so. */
const asksWhose = computed(() => !!list.value && list.value.own === undefined);
const own = computed({
	get: () => setting.value.use === "list" && setting.value.own === true,
	set: (on: boolean) => {
		if (setting.value.use !== "list") return;
		const { use, list } = setting.value;
		setting.value = { use, list, ...(on ? { own: true } : {}) };
	},
});

/** A list's name, with what tells it from others. */
const nameOf = (l: (typeof view.lists)[number]) => {
	const { name, id } = l;
	if (l.own) return t("panel.timerSource.ownList", { name });
	return view.lists.some((other) => other !== l && other.name === name)
		? t("panel.timerSource.sameName", { name, id })
		: name;
};

/** Where they are now, and what follows from that, in whole sentences. */
const now = computed(() => {
	const { list: used, why, next, away, silences, assistant } = view;
	const say = (key: string, name = "") =>
		t(`panel.timerSource.now.${key}`, { name });
	const reason = next ? "until" : why;
	const said = [
		used ? say(`list.${reason}`, used.name) : say(`hub.${reason}`),
		next && say(`next.${why}`, next === "hub" ? "" : next.name),
		away && say("away"),
		used && !used.own && say("another"),
		used && !away && say(silences ? "silences" : "cannotSilence"),
		!used && why === "chosen" && assistant && say("byVoice"),
	];
	return said.filter((one) => typeof one === "string");
});
</script>

<template>
	<label>
		<span>{{ t("panel.timerSource.title") }}</span>
		<select v-model="chosen" data-timer-source>
			<option value="automatic">{{ t("panel.timerSource.automatic") }}</option>
			<option value="hub">{{ t("panel.timerSource.hub") }}</option>
			<optgroup
				v-if="view.lists.length || missing"
				:label="t('panel.timerSource.lists')"
			>
				<option v-for="l in view.lists" :key="l.id" :value="l.id">
					{{ nameOf(l) }}
				</option>
				<option v-if="missing" :value="listId" data-timer-source-missing>
					{{ t("panel.timerSource.missing", { name: missing }) }}
				</option>
			</optgroup>
		</select>
	</label>
	<template v-if="asksWhose">
		<label
			><input v-model="own" type="checkbox" data-timer-source-own />
			{{ t("panel.timerSource.own") }}</label
		>
		<p class="muted">{{ t("panel.timerSource.ownHint") }}</p>
	</template>
	<p class="muted">{{ t("panel.timerSource.hint") }}</p>
	<ul class="muted" data-timer-source-now>
		<li v-for="said in now" :key="said">{{ said }}</li>
	</ul>
</template>
