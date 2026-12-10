<script setup lang="ts">
/**
 * Settings › Settings PIN (design 8): set, change or remove the optional PIN, and lock settings
 * again now. Entering, confirming and the current PIN all use the PIN pad.
 */
import type { PinState } from "@skyhold/core";
import { SkyButton } from "@skyhold/ui-kit";
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../bridge/useCore";
import PinPad from "../overlay/PinPad.vue";
import { useToast } from "../toast";

type Step = "current" | "new" | "confirm";
const { t } = useI18n();
const invoke = useInvoke();
const pin = useCoreState<PinState | null>("settings.pin", null);
const flow = ref<{
	action: "set" | "clear";
	step: Step;
	current?: string;
	next?: string;
} | null>(null);
const error = ref<string | null>(null);
const toast = useToast();

const title = computed(() =>
	!flow.value
		? ""
		: flow.value.step === "current"
			? t("settings.pin.current")
			: flow.value.step === "new"
				? t("settings.pin.new")
				: t("settings.pin.confirm"),
);

function begin(action: "set" | "clear") {
	error.value = null;
	flow.value = { action, step: pin.value?.set ? "current" : "new" };
}

async function submit(value: string) {
	const f = flow.value;
	if (!f) return;
	error.value = null;
	if (f.step === "current") {
		if (f.action === "clear") {
			const r = await invoke("pin.clear", { current: value });
			return finish(r.status === "ok" ? "removed" : r);
		}
		flow.value = { ...f, step: "new", current: value };
		return;
	}
	if (f.step === "new") {
		flow.value = { ...f, step: "confirm", next: value };
		return;
	}
	if (value !== f.next) {
		error.value = t("settings.pin.mismatch");
		flow.value = { ...f, step: "new" };
		return;
	}
	const r = await invoke("pin.set", {
		pin: value,
		...(f.current ? { current: f.current } : {}),
	});
	finish(r.status === "ok" ? "saved" : r);
}

function finish(
	outcome: "saved" | "removed" | { status: string; code?: string },
) {
	if (typeof outcome === "string") {
		flow.value = null;
		toast(t(`settings.pin.${outcome}`), "settings.pin");
		return;
	}
	error.value = t(
		`common.pin.errors.${outcome.code === "wrong-pin" || outcome.code === "locked-out" ? outcome.code : "failed"}`,
	);
	if (flow.value)
		flow.value = {
			action: flow.value.action,
			step: pin.value?.set ? "current" : "new",
		};
}
</script>

<template>
	<div class="pin-settings">
		<span class="pin-settings__caption">{{ t("settings.pin.title") }}</span>
		<p class="pin-settings__state">
			{{ pin?.set ? t("settings.pin.on") : t("settings.pin.off") }}
		</p>
		<div class="pin-settings__row">
			<SkyButton
				:label="pin?.set ? t('settings.pin.change') : t('settings.pin.set')"
				@click="begin('set')"
			/>
			<SkyButton
				v-if="pin?.set"
				variant="danger"
				:label="t('settings.pin.remove')"
				@click="begin('clear')"
			/>
			<SkyButton
				v-if="pin?.set"
				icon="check"
				:label="t('settings.pin.lock')"
				@click="invoke('pin.lock', {})"
			/>
		</div>
		<PinPad
			:open="!!flow"
			:title="title"
			:error="error"
			@submit="submit"
			@close="flow = null"
		/>
	</div>
</template>

<style scoped>
.pin-settings {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
}
.pin-settings__caption {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
.pin-settings__state {
	margin: 0;
	font-size: var(--sky-text-body);
}
.pin-settings__row {
	display: flex;
	flex-wrap: wrap;
	gap: var(--sky-hit-gap);
}
</style>
