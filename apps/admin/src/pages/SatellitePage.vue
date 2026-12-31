<script setup lang="ts">
/**
 * Voice satellite (ADR-048): makes the hub a microphone and a voice in the room for Home Assistant.
 * Installing takes minutes, so the page follows it. The key that Home Assistant asks for is shown
 * only when asked for, and is gone when the page is left.
 */
import { computed, onMounted, onScopeDispose, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import type {
	SatelliteChange,
	SatelliteInfo,
} from "@skyhold/shell/admin-contract";
import { op } from "../api";
import { formatTime, saysText } from "../i18n";
import { useAction, useOp } from "../use";

const FOLLOW_MS = 2_000;

const { t } = useI18n();
const { data, error, load } = useOp("satellite.read");
const action = useAction();
const form = reactive({ name: "", volume: 100 });
const key = ref("");
const removing = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;

const busy = computed(() => action.busy.value || !!data.value?.working);
/** The one to install at first: what this Skyhold was tested with. */
const first = computed(() => data.value?.tested ?? "");
const untested = computed(
	() => !!data.value?.newer && data.value.newer !== data.value.tested,
);

function take(info: SatelliteInfo | undefined) {
	if (info) data.value = info;
}
watch(data, (info, before) => {
	if (!info) return;
	if (info.name !== before?.name)
		form.name = info.name ?? (form.name || t("satellite.defaultName"));
	if (info.volume !== before?.volume) form.volume = info.volume;
	clearTimeout(timer);
	// Also until Home Assistant has found it, so that the page says so when it has.
	if (info.working || (info.release && !info.connected))
		timer = setTimeout(() => void load(), FOLLOW_MS);
});
onMounted(load);
onScopeDispose(() => clearTimeout(timer));

const install = async (release: string) =>
	take(
		await action.run(() =>
			op("satellite.install", {
				release,
				...(data.value?.release ? {} : { name: form.name.trim() }),
			}),
		),
	);
const change = async (patch: SatelliteChange) =>
	take(
		await action.run(
			() => op("satellite.update", patch),
			() => t("satellite.saved"),
		),
	);
const check = async () => take(await action.run(() => op("satellite.check")));
async function showKey() {
	key.value = (await action.run(() => op("satellite.key")))?.key ?? "";
}
async function remove() {
	removing.value = false;
	key.value = "";
	take(
		await action.run(
			() => op("satellite.remove"),
			() => t("satellite.removed"),
		),
	);
}
</script>

<template>
	<h1>{{ t("nav.satellite") }}</h1>
	<p class="muted">{{ t("satellite.intro") }}</p>
	<p v-if="error" class="error">{{ error }}</p>
	<template v-if="data">
		<div v-if="data.working" class="banner" role="status" data-working>
			{{ t(`satellite.working.${data.working}`) }}
		</div>
		<p v-if="data.problem" class="error" role="alert" data-problem>
			{{ saysText(data.problem, "") }}
		</p>

		<form
			v-if="!data.release"
			class="card"
			data-satellite-install
			@submit.prevent="install(first)"
		>
			<h2>{{ t("satellite.installTitle") }}</h2>
			<p>{{ t("satellite.about") }}</p>
			<p class="muted">{{ t("satellite.listens") }}</p>
			<label>
				<span>{{ t("satellite.name") }}</span>
				<input v-model="form.name" required maxlength="40" autocomplete="off" />
			</label>
			<p class="muted">{{ t("satellite.nameHint") }}</p>
			<button type="submit" class="primary" :disabled="busy">
				{{ t("satellite.install", { release: first }) }}
			</button>
		</form>

		<template v-else>
			<section class="card" data-satellite-status>
				<h2>{{ data.name }}</h2>
				<p v-if="!data.running" class="error">
					{{ t("satellite.notRunning") }}
				</p>
				<template v-else-if="!data.connected">
					<p data-connect>{{ t("satellite.connect") }}</p>
				</template>
				<p v-else class="ok">{{ t("satellite.connected") }}</p>
				<p v-if="data.connected && !data.microphoneOn" class="muted">
					{{ t("satellite.microphoneOff") }}
				</p>
				<template v-if="key">
					<p>
						{{ t("satellite.key") }} <code data-key>{{ key }}</code>
					</p>
					<button type="button" @click="key = ''">
						{{ t("satellite.hideKey") }}
					</button>
				</template>
				<button
					v-else
					type="button"
					:disabled="busy"
					data-show-key
					@click="showKey"
				>
					{{ t("satellite.showKey") }}
				</button>
			</section>

			<form
				class="card"
				data-satellite-settings
				@submit.prevent="change({ name: form.name.trim() })"
			>
				<h2>{{ t("satellite.settings") }}</h2>
				<label>
					<span>{{ t("satellite.microphone") }}</span>
					<select
						:value="data.microphone ?? ''"
						:disabled="busy"
						data-microphone
						@change="
							change({
								microphone: ($event.target as HTMLSelectElement).value || null,
							})
						"
					>
						<option value="">{{ t("satellite.usualMicrophone") }}</option>
						<option
							v-if="
								data.microphone &&
								!data.microphones.some((m) => m.id === data!.microphone)
							"
							:value="data.microphone"
						>
							{{ t("satellite.missingMicrophone", { name: data.microphone }) }}
						</option>
						<option v-for="m in data.microphones" :key="m.id" :value="m.id">
							{{ m.name }}
						</option>
					</select>
				</label>
				<p
					v-if="data.running && !data.microphones.length"
					class="error"
					data-no-microphone
				>
					{{ t("satellite.noMicrophone") }}
				</p>
				<label>
					<input
						type="checkbox"
						:checked="data.echoCancel"
						:disabled="busy"
						data-echo
						@change="
							change({
								echoCancel: ($event.target as HTMLInputElement).checked,
							})
						"
					/>
					{{ t("satellite.echoCancel") }}
				</label>
				<p class="muted">{{ t("satellite.echoHint") }}</p>
				<label>
					<span>{{ t("satellite.volume") }}</span>
					<input
						v-model.number="form.volume"
						type="range"
						min="0"
						max="100"
						:disabled="busy"
						data-volume
						@change="change({ volume: form.volume })"
					/>
					<output>{{ t("satellite.percent", { value: form.volume }) }}</output>
				</label>
				<label>
					<span>{{ t("satellite.name") }}</span>
					<input
						v-model="form.name"
						required
						maxlength="40"
						autocomplete="off"
					/>
				</label>
				<button
					type="submit"
					:disabled="busy || form.name.trim() === data.name"
				>
					{{ t("satellite.rename") }}
				</button>
			</form>

			<section class="card" data-satellite-updates>
				<h2>{{ t("satellite.updates") }}</h2>
				<p>{{ t("satellite.installed", { release: data.release }) }}</p>
				<p v-if="data.checkedAt" class="muted">
					{{ t("updates.checked", { at: formatTime(data.checkedAt) }) }}
				</p>
				<template v-if="data.newer">
					<p class="ok">{{ t("satellite.newer", { release: data.newer }) }}</p>
					<p v-if="untested" class="muted" data-untested>
						{{ t("satellite.untested", { release: data.tested }) }}
					</p>
				</template>
				<p v-else-if="data.checkedAt">{{ t("satellite.upToDate") }}</p>
				<button type="button" :disabled="busy" @click="check">
					{{ t("updates.check") }}
				</button>
				<button
					v-if="data.newer"
					type="button"
					class="primary"
					:disabled="busy"
					data-update
					@click="install(data.newer)"
				>
					{{ t("satellite.install", { release: data.newer }) }}
				</button>
			</section>

			<section class="card">
				<h2>{{ t("satellite.removeTitle") }}</h2>
				<p class="muted">{{ t("satellite.removeHint") }}</p>
				<button
					v-if="!removing"
					type="button"
					:disabled="busy"
					data-remove
					@click="removing = true"
				>
					{{ t("satellite.remove") }}
				</button>
				<template v-else>
					<button
						type="button"
						class="danger"
						:disabled="busy"
						data-remove-confirm
						@click="remove"
					>
						{{ t("satellite.removeConfirm") }}
					</button>
					<button type="button" @click="removing = false">
						{{ t("common.cancel") }}
					</button>
				</template>
			</section>
		</template>
	</template>
	<p v-if="action.error.value" class="error" role="alert">
		{{ action.error.value }}
	</p>
	<p v-if="action.result.value" class="ok" role="status">
		{{ action.result.value }}
	</p>
</template>

<style scoped>
code {
	overflow-wrap: anywhere;
	user-select: all;
}
</style>
