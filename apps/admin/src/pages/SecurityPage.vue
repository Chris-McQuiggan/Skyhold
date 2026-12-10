<script setup lang="ts">
/** Security: account, sessions, settings PIN (R8) and the audit log. */
import { onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { op } from "../api";
import { formatTime } from "../i18n";
import { useAction, useOp } from "../use";
import PasswordInput from "../PasswordInput.vue";

const { t } = useI18n();
const account = useOp("account.status");
const sessions = useOp("sessions.list");
const pin = useOp("pin.status");
const audit = useOp("audit.list", () => ({ limit: 200 }));
const remote = useOp("overview.read");
const action = useAction();
const newUsername = ref("");
const pin1 = ref("");
const pin2 = ref("");
const loadAll = () =>
	Promise.all([
		account.load(),
		sessions.load(),
		pin.load(),
		audit.load(),
		remote.load(),
	]);
onMounted(loadAll);

async function changeUsername() {
	if (
		await action.run(
			() => op("account.changeUsername", { username: newUsername.value }),
			() => t("security.usernameChanged"),
		)
	)
		await loadAll();
}
async function revoke(handle: string) {
	await action.run(() => op("sessions.revoke", { handle }));
	await sessions.load();
}
async function revokeAll() {
	await action.run(
		() => op("sessions.revokeAll", {}),
		() => t("security.othersSignedOut"),
	);
	await sessions.load();
}
async function setPin() {
	if (pin1.value !== pin2.value) {
		action.error.value = t("security.pinMismatch");
		return;
	}
	if (
		await action.run(
			() => op("pin.set", { pin: pin1.value }),
			() => t("security.pinSet"),
		)
	) {
		pin1.value = pin2.value = "";
		await pin.load();
	}
}
async function removePin() {
	if (
		await action.run(
			() => op("pin.remove"),
			() => t("security.pinRemoved"),
		)
	)
		await pin.load();
}
async function clearLockout() {
	if (
		await action.run(
			() => op("pin.clearLockout"),
			() => t("security.lockoutCleared"),
		)
	)
		await pin.load();
}
</script>

<template>
	<h1>{{ t("nav.security") }}</h1>
	<p v-if="action.error.value" class="error" role="alert">
		{{ action.error.value }}
	</p>
	<p v-if="action.result.value" class="ok" role="status">
		{{ action.result.value }}
	</p>

	<section class="card">
		<h2>{{ t("security.account") }}</h2>
		<p v-if="account.data.value">
			{{ t("security.username", { username: account.data.value.username }) }}
			<br />
			{{
				t("security.passwordChanged", {
					at: formatTime(account.data.value.passwordChangedAt),
				})
			}}
		</p>
		<p>
			<a href="/account/password">{{ t("security.changePassword") }}</a>
		</p>
		<form @submit.prevent="changeUsername">
			<label>
				<span>{{ t("security.newUsername") }}</span>
				<input
					v-model="newUsername"
					autocomplete="off"
					pattern="[A-Za-z0-9._@-]+"
					required
				/>
			</label>
			<button type="submit">{{ t("security.changeUsername") }}</button>
		</form>
	</section>

	<section class="card">
		<h2>{{ t("security.sessions") }}</h2>
		<div class="scroll">
			<table>
				<tbody>
					<tr v-for="s in sessions.data.value ?? []" :key="s.handle">
						<td class="mono">{{ s.address }}</td>
						<td>{{ s.userAgent }}</td>
						<td>
							{{ t("security.signedIn", { at: formatTime(s.createdAt) }) }}
						</td>
						<td>
							{{ t("security.lastSeen", { at: formatTime(s.lastSeen) }) }}
						</td>
						<td>
							<strong v-if="s.current">{{ t("security.thisSession") }}</strong>
							<button v-else type="button" @click="revoke(s.handle)">
								{{ t("security.signOut") }}
							</button>
						</td>
					</tr>
				</tbody>
			</table>
		</div>
		<button type="button" @click="revokeAll">
			{{ t("security.signOutOthers") }}
		</button>
	</section>

	<section class="card">
		<h2>{{ t("security.access") }}</h2>
		<p class="muted">{{ t("security.accessHint") }}</p>
		<p v-if="remote.data.value?.remote.fingerprint">
			{{ t("overview.fingerprint") }}
			<span class="mono">{{ remote.data.value.remote.fingerprint }}</span>
		</p>
	</section>

	<section class="card">
		<h2>{{ t("security.pin") }}</h2>
		<p v-if="pin.data.value">
			{{ pin.data.value.set ? t("security.pinOn") : t("security.pinOff") }}
			<span v-if="pin.data.value.lockedOutUntil">
				{{
					t("security.lockedOut", {
						until: formatTime(pin.data.value.lockedOutUntil),
					})
				}}
			</span>
		</p>
		<form @submit.prevent="setPin">
			<label>
				<span>{{ t("security.newPin") }}</span>
				<PasswordInput
					v-model="pin1"
					inputmode="numeric"
					pattern="[0-9]{4,8}"
					autocomplete="off"
					required
				/>
			</label>
			<label>
				<span>{{ t("security.confirmPin") }}</span>
				<PasswordInput
					v-model="pin2"
					inputmode="numeric"
					pattern="[0-9]{4,8}"
					autocomplete="off"
					required
				/>
			</label>
			<button type="submit">{{ t("security.setPin") }}</button>
		</form>
		<button
			v-if="pin.data.value?.set"
			type="button"
			class="danger"
			@click="removePin"
		>
			{{ t("security.removePin") }}
		</button>
		<button
			v-if="pin.data.value?.lockedOutUntil"
			type="button"
			@click="clearLockout"
		>
			{{ t("security.clearLockout") }}
		</button>
	</section>

	<section class="card">
		<h2>{{ t("security.audit") }}</h2>
		<div class="scroll">
			<table>
				<tbody>
					<tr v-for="(r, i) in audit.data.value ?? []" :key="i">
						<td>{{ formatTime(r.at) }}</td>
						<td class="mono">{{ r.address }}</td>
						<td class="mono">{{ r.op }}</td>
						<td :class="r.outcome === 'ok' ? 'ok' : 'error'">
							{{ t(`security.outcomes.${r.outcome}`) }}
						</td>
						<td>{{ r.detail ?? "" }}</td>
					</tr>
				</tbody>
			</table>
		</div>
	</section>
</template>
