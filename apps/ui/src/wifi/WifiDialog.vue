<script setup lang="ts">
/**
 * The guest Wi-Fi popup (design 7.4): a QR code to join with, the network's name, and its password
 * behind a tap. The password is asked for when the popup opens and forgotten when it closes, and
 * a password left showing is hidden again after a while.
 */
import type { WifiState } from "@skyhold/core";
import { SkyButton, SkyDialog, ICONS } from "@skyhold/ui-kit";
import { computed, onUnmounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../bridge/useCore";
import { wifiPayload } from "./payload";
import { qrMatrix } from "./qr";
import { qrShape } from "./shape";

const HIDE_AFTER_MS = 60_000;
/** Light modules around the code, which scanners need. */
const QUIET = 4;

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const invoke = useInvoke();
const network = useCoreState<WifiState>("settings.wifi", null);

const password = ref<string | null>(null);
const loaded = ref(false);
const failed = ref(false);
const shown = ref(false);
let request = 0;
let hideTimer: ReturnType<typeof setTimeout> | undefined;

function hide() {
	clearTimeout(hideTimer);
	shown.value = false;
}
function toggle() {
	if (shown.value) return hide();
	shown.value = true;
	hideTimer = setTimeout(hide, HIDE_AFTER_MS);
}
function forget() {
	request++;
	hide();
	password.value = null;
	loaded.value = false;
	failed.value = false;
}
watch(
	[() => props.open, network],
	async ([open, current]) => {
		forget();
		if (!open || !current) return;
		const mine = request;
		const r = await invoke<{ password: string | null }>("wifi.reveal", {});
		if (mine !== request) return;
		if (r.status === "ok") {
			password.value = r.value.password;
			loaded.value = true;
		} else failed.value = true;
	},
	{ immediate: true },
);
onUnmounted(forget);

const code = computed(() => {
	if (!loaded.value || !network.value) return null;
	try {
		const shape = qrShape(qrMatrix(wifiPayload(network.value, password.value)));
		const side = shape.size + QUIET * 2;
		// The icon fills the clear circle but for a ring of white.
		const badge = shape.clear - 0.6;
		return {
			...shape,
			badge,
			viewBox: `${-QUIET} ${-QUIET} ${side} ${side}`,
			icon: `translate(${shape.size / 2} ${shape.size / 2}) scale(${badge / 17}) translate(-12 -12.5)`,
		};
	} catch {
		return null;
	}
});
const broken = computed(
	() => failed.value || !network.value || (loaded.value && !code.value),
);
</script>

<template>
	<SkyDialog :open="open" :title="t('wifi.title')" @close="emit('close')">
		<div class="wifi" data-wifi>
			<div class="wifi__hero">
				<div class="wifi__card">
					<svg
						v-if="code"
						class="wifi__code"
						:viewBox="code.viewBox"
						role="img"
						:aria-label="t('wifi.codeLabel', { ssid: network?.ssid ?? '' })"
					>
						<path class="wifi__modules" :d="code.modules" />
						<path class="wifi__brand" :d="code.finders" fill-rule="evenodd" />
						<circle
							class="wifi__brand"
							:cx="code.size / 2"
							:cy="code.size / 2"
							:r="code.badge"
						/>
						<g class="wifi__glyph" :transform="code.icon">
							<path v-for="d in ICONS.wifi" :key="d" :d="d" />
						</g>
					</svg>
					<p v-else-if="broken" class="wifi__broken" role="alert">
						{{ t("wifi.unavailable") }}
					</p>
				</div>
				<!-- The password takes the hint's line, so showing it does not resize the popup. -->
				<div v-if="network && !broken" class="wifi__text">
					<p v-if="!shown" class="wifi__hint">{{ t("wifi.scan") }}</p>
					<dl class="wifi__facts">
						<div v-if="shown" class="wifi__secret">
							<dt>{{ t("wifi.password") }}</dt>
							<dd>{{ password }}</dd>
						</div>
						<div>
							<dt>{{ t("wifi.network") }}</dt>
							<dd data-wifi-ssid>{{ network.ssid }}</dd>
						</div>
					</dl>
					<p v-if="network.security === 'open'" class="wifi__open">
						{{ t("wifi.open") }}
					</p>
				</div>
			</div>
		</div>
		<template #actions>
			<SkyButton
				v-if="network && !broken && network.security !== 'open'"
				class="wifi__toggle"
				:icon="shown ? 'eyeOff' : 'eye'"
				:label="shown ? t('wifi.hide') : t('wifi.show')"
				:disabled="!loaded"
				data-wifi-password
				@click="toggle"
			/>
			<SkyButton
				variant="primary"
				:label="t('common.close')"
				@click="emit('close')"
			/>
		</template>
	</SkyDialog>
</template>

<style scoped>
.wifi {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-3);
	inline-size: 720px;
	max-inline-size: 100%;
}
.wifi p {
	margin: 0;
}
.wifi__hero {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--sky-space-3);
	padding: var(--sky-space-4) var(--sky-space-3) var(--sky-space-3);
	border-radius: var(--sky-radius-l);
	background: linear-gradient(
		160deg,
		color-mix(in srgb, var(--sky-accent) 38%, var(--sky-surface)),
		color-mix(in srgb, var(--sky-accent) 10%, var(--sky-surface))
	);
	text-align: center;
}
/* A dark code on white in every theme: scanners read an inverted code badly. */
.wifi__card {
	display: grid;
	place-items: center;
	box-sizing: border-box;
	inline-size: 520px;
	max-inline-size: 100%;
	aspect-ratio: 1;
	overflow: hidden;
	border-radius: 40px;
	background: #fff;
	color: #1b1d21;
}
.wifi__code {
	display: block;
	inline-size: 100%;
	block-size: 100%;
}
.wifi__modules {
	fill: #10203a;
}
.wifi__brand {
	fill: #1d5fb4;
}
.wifi__glyph {
	fill: none;
	stroke: #fff;
	stroke-width: 2.4;
	stroke-linecap: round;
	stroke-linejoin: round;
}
.wifi__broken {
	padding: var(--sky-space-4);
}
.wifi__hint {
	font-weight: var(--sky-weight-medium);
}
.wifi__text {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
	max-inline-size: 100%;
}
.wifi__hint,
.wifi__secret {
	line-height: 32px;
}
/* Quiet on purpose: the code is how people join, and these are for when they cannot scan. */
.wifi__facts {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
	margin: 0;
}
.wifi__facts > div {
	display: flex;
	justify-content: center;
	gap: var(--sky-space-1);
}
.wifi__facts dt,
.wifi__facts dd,
.wifi__open {
	font-size: var(--sky-text-small);
}
.wifi__facts dt,
.wifi__open {
	color: var(--sky-text-muted);
}
.wifi__facts dd {
	min-inline-size: 0;
	margin: 0;
	overflow-wrap: anywhere;
	white-space: pre-wrap;
}
/* Monospaced, so 0 and O, or 1 and l, are told apart. */
.wifi__facts .wifi__secret dd {
	font-family: ui-monospace, "Noto Sans Mono", "DejaVu Sans Mono", monospace;
	font-size: var(--sky-text-body);
}
/* At the start of the actions row, with Close at the end. */
.wifi__toggle {
	margin-inline-end: auto;
}
</style>
