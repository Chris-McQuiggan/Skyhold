<script setup lang="ts">
/**
 * Wi-Fi: the guest network the panel shows as a QR code (design 7.4). The network is the `wifi`
 * section of config.jsonc; its password is a credential, write-only like every other, so this
 * page says whether one is saved and never shows it.
 */
import { computed, onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import type { HostConfig } from "@skyhold/shell/admin-contract";
import { op } from "../api";
import { useUnsavedGuard } from "../guard";
import PasswordInput from "../PasswordInput.vue";
import { copy, message, useAction, useOp } from "../use";

type WifiSection = NonNullable<HostConfig["wifi"]>;
const CREDENTIAL = { scope: "hub:wifi", name: "password" };

const { t } = useI18n();
const read = useOp("config.read");
const status = useOp("credentials.status");
const action = useAction();
const form = reactive({
	ssid: "",
	security: "wpa" as "wpa" | "open",
	hidden: false,
	password: "",
});
const removing = ref(false);

const saved = computed(() => read.data.value?.config?.wifi);
const row = computed(() =>
	status.data.value?.credentials.find(
		(r) => r.scope === CREDENTIAL.scope && r.name === CREDENTIAL.name,
	),
);
const source = computed(() => row.value?.source ?? "missing");
const networkChanged = computed(
	() =>
		form.ssid !== (saved.value?.ssid ?? "") ||
		form.security !== (saved.value?.security ?? "wpa") ||
		form.hidden !== (saved.value?.hidden ?? false),
);
const passwordTyped = computed(
	() => form.security === "wpa" && form.password !== "",
);
const changed = computed(
	() => !!read.data.value && (networkChanged.value || passwordTyped.value),
);
useUnsavedGuard(changed);

async function load() {
	await Promise.all([read.load(), status.load()]);
	Object.assign(form, {
		ssid: saved.value?.ssid ?? "",
		security: saved.value?.security ?? "wpa",
		hidden: saved.value?.hidden ?? false,
		password: "",
	});
	removing.value = false;
}
onMounted(load);

function problem(): string | null {
	const bytes = new TextEncoder().encode(form.ssid).length;
	if (bytes < 1 || bytes > 32) return t("wifi.badSsid");
	if (
		passwordTyped.value &&
		!/^([\x20-\x7e]{8,63}|[0-9A-Fa-f]{64})$/.test(form.password)
	)
		return t("wifi.badPassword");
	return null;
}
const update = (wifi: WifiSection | null) => {
	const { wifi: _old, ...rest } = copy(read.data.value!.config!);
	return op("config.update", {
		revision: read.data.value!.revision,
		config: wifi ? { ...rest, wifi } : rest,
	});
};

/** The password first, so the panel never pairs a new name with the old password for long. */
async function save() {
	const wrong = problem();
	if (wrong) {
		action.result.value = "";
		action.error.value = wrong;
		return;
	}
	let passwordSaved = false;
	const ok = await action.run(
		async () => {
			if (passwordTyped.value) {
				await op("credentials.set", { ...CREDENTIAL, value: form.password });
				passwordSaved = true;
				form.password = "";
			}
			if (networkChanged.value) {
				try {
					await update({
						ssid: form.ssid,
						security: form.security,
						...(form.hidden ? { hidden: true } : {}),
					});
				} catch (e) {
					throw passwordSaved
						? new Error(`${t("wifi.passwordKept")} ${message(e)}`)
						: e;
				}
			}
			return true;
		},
		() => "",
	);
	if (!ok) return;
	await load();
	action.result.value =
		form.security === "open" || source.value !== "missing"
			? t("wifi.saved")
			: t("wifi.savedNoPassword");
}

async function remove() {
	const ok = await action.run(
		async () => {
			await update(null);
			if (source.value === "store") await op("credentials.clear", CREDENTIAL);
			return true;
		},
		() => t("wifi.removed"),
	);
	if (ok) await load();
}
</script>

<template>
	<h1>{{ t("nav.wifi") }}</h1>
	<p class="muted">{{ t("wifi.intro") }}</p>
	<p v-if="read.error.value" class="error">{{ read.error.value }}</p>
	<p v-if="status.error.value" class="error">{{ status.error.value }}</p>
	<p v-if="read.data.value && !read.data.value.config" class="banner">
		{{ t("wifi.invalidFile") }}
	</p>
	<form
		v-else-if="read.data.value && status.data.value"
		class="card"
		data-wifi-form
		@submit.prevent="save"
	>
		<label>
			<span>{{ t("wifi.ssid") }}</span>
			<input
				v-model="form.ssid"
				required
				maxlength="32"
				autocomplete="off"
				autocapitalize="off"
				spellcheck="false"
			/>
		</label>
		<label>
			<span>{{ t("wifi.security") }}</span>
			<select v-model="form.security">
				<option value="wpa">{{ t("wifi.wpa") }}</option>
				<option value="open">{{ t("wifi.open") }}</option>
			</select>
		</label>
		<template v-if="form.security === 'wpa'">
			<label>
				<span>{{ t("wifi.password") }}</span>
				<PasswordInput v-model="form.password" autocomplete="off" />
			</label>
			<p class="muted" data-wifi-password-status>
				{{
					source === "store"
						? t("wifi.passwordSet")
						: source === "env"
							? t("wifi.passwordEnv", { variable: row?.variable ?? "" })
							: t("wifi.passwordMissing")
				}}
			</p>
		</template>
		<label>
			<input v-model="form.hidden" type="checkbox" />
			{{ t("wifi.hidden") }}
		</label>
		<button
			type="submit"
			class="primary"
			:disabled="action.busy.value || !changed"
		>
			{{ t("wifi.save") }}
		</button>
		<template v-if="saved">
			<button
				v-if="!removing"
				type="button"
				:disabled="action.busy.value"
				data-wifi-remove
				@click="removing = true"
			>
				{{ t("wifi.remove") }}
			</button>
			<template v-else>
				<button
					type="button"
					class="danger"
					:disabled="action.busy.value"
					data-wifi-remove-confirm
					@click="remove"
				>
					{{ t("wifi.removeConfirm") }}
				</button>
				<button type="button" @click="removing = false">
					{{ t("common.cancel") }}
				</button>
			</template>
		</template>
	</form>
	<p v-if="action.error.value" class="error" role="alert">
		{{ action.error.value }}
	</p>
	<p v-if="action.result.value" class="ok" role="status">
		{{ action.result.value }}
	</p>
</template>
