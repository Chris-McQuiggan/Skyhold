<script setup lang="ts">
/**
 * Sign-in (R2, R9): a real form at /login with labelled `username` and `current-password`
 * fields. A script sends it, then loads the next page as a full navigation, which is how
 * password managers recognise a successful sign-in and offer to save it.
 */
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import { ApiError, login } from "./api";
import PasswordInput from "./PasswordInput.vue";

const { t } = useI18n();
const error = ref("");
const busy = ref(false);

async function submit(event: Event) {
	const form = event.target as HTMLFormElement;
	const data = new FormData(form);
	busy.value = true;
	error.value = "";
	try {
		const r = await login(
			String(data.get("username")),
			String(data.get("password")),
		);
		window.location.assign(r.mustChangePassword ? "/account/password" : "/");
	} catch (e) {
		error.value =
			e instanceof ApiError && e.code === "too-many-attempts"
				? t("login.wait", { seconds: Math.ceil((e.retryAfterMs ?? 0) / 1000) })
				: e instanceof ApiError && e.code === "wrong-credentials"
					? t("login.wrong")
					: t("common.failed");
	} finally {
		busy.value = false;
	}
}
</script>

<template>
	<main class="narrow">
		<h1>{{ t("login.title") }}</h1>
		<form method="post" action="/login" @submit.prevent="submit">
			<label>
				<span>{{ t("login.username") }}</span>
				<input name="username" autocomplete="username" required autofocus />
			</label>
			<label>
				<span>{{ t("login.password") }}</span>
				<PasswordInput
					name="password"
					autocomplete="current-password"
					required
				/>
			</label>
			<p v-if="error" class="error" role="alert">{{ error }}</p>
			<button type="submit" class="primary" :disabled="busy">
				{{ t("login.submit") }}
			</button>
		</form>
	</main>
</template>
