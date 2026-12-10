<script setup lang="ts">
/**
 * On every page but Kiosk: a kiosk change being tested (with its countdown), or one that was
 * undone and not yet read about. After the restart a test causes, sign-in lands on Overview, so
 * this is how the administrator finds Keep in time.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { op } from "./api";
import { formatClock, formatTime } from "./i18n";
import type { KioskView } from "@skyhold/system/protocol";
import { countdown, markOutcomeSeen, outcomeSeen } from "./kiosk";

const props = defineProps<{ hidden: boolean }>();
const emit = defineEmits<{ open: [event: Event] }>();
const { t } = useI18n();
const view = ref<KioskView | null>(null);
const now = ref(Date.now());
let skew = 0;
let ticker: ReturnType<typeof setInterval> | null = null;

async function load() {
	try {
		const v = await op("kiosk.read");
		skew = v.now - Date.now();
		view.value = v;
	} catch {
		// Not the appliance, or the helper is not running: nothing to say here.
		view.value = null;
	}
}
onMounted(() => {
	void load();
	ticker = setInterval(() => (now.value = Date.now()), 1000);
});
onBeforeUnmount(() => ticker && clearInterval(ticker));
// Coming back from the Kiosk page: the change may have been kept or read about there.
watch(
	() => props.hidden,
	(hidden) => {
		if (!hidden && view.value) void load();
	},
);

const dismissed = ref(false);
const trial = computed(() => view.value?.trial ?? null);
const undone = computed(() => {
	const l = view.value?.last;
	return l && l.result !== "kept" && !dismissed.value && !outcomeSeen(l.at)
		? l
		: null;
});
function dismiss() {
	if (undone.value) markOutcomeSeen(undone.value.at);
	dismissed.value = true;
}
</script>

<template>
	<p
		v-if="!props.hidden && trial"
		class="banner"
		role="status"
		data-kiosk-notice
	>
		{{
			t("kiosk.banner.trial", {
				time: formatClock(trial.deadline),
				left: countdown(trial.deadline - (now + skew)),
			})
		}}
		<a href="/kiosk" @click="emit('open', $event)">{{
			t("kiosk.banner.open")
		}}</a>
	</p>
	<p
		v-else-if="!props.hidden && undone"
		class="banner"
		role="alert"
		data-kiosk-notice
	>
		{{ t("kiosk.banner.reverted", { time: formatTime(undone.at) }) }}
		<a href="/kiosk" @click="emit('open', $event)">{{
			t("kiosk.banner.open")
		}}</a>
		<button type="button" @click="dismiss">
			{{ t("kiosk.banner.dismiss") }}
		</button>
	</p>
</template>
