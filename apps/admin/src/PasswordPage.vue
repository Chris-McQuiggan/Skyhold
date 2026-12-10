<script setup lang="ts">
/**
 * Change password (R3, R9) at /account/password, also the forced first change. The read-only
 * username and the `current-password` / `new-password` fields let password managers offer a
 * strong password and update the saved login. /.well-known/change-password redirects here.
 */
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import { ApiError, changePassword } from "./api";
import PasswordInput from "./PasswordInput.vue";

const props = defineProps<{ username: string; forced: boolean }>();
const { t } = useI18n();
const error = ref("");
const problems = ref<string[]>([]);
const busy = ref(false);

async function submit(event: Event) {
	const data = new FormData(event.target as HTMLFormElement);
	const next = String(data.get("new"));
	error.value = "";
	if (next !== String(data.get("confirm"))) {
		error.value = t("password.mismatch");
		return;
	}
	busy.value = true;
	try {
		await changePassword(String(data.get("current")), next);
		window.location.assign("/");
	} catch (e) {
		error.value = e instanceof ApiError ? e.message : t("common.failed");
	} finally {
		busy.value = false;
	}
}
</script>

<template>
	<main class="narrow">
		<h1>{{ t("password.title") }}</h1>
		<p v-if="props.forced" class="banner">{{ t("password.forced") }}</p>
		<p class="muted">{{ t("password.rules") }}</p>
		<form method="post" action="/account/password" @submit.prevent="submit">
			<label>
				<span>{{ t("login.username") }}</span>
				<input
					name="username"
					autocomplete="username"
					:value="props.username"
					readonly
				/>
			</label>
			<label>
				<span>{{ t("password.current") }}</span>
				<PasswordInput
					name="current"
					autocomplete="current-password"
					required
				/>
			</label>
			<label>
				<span>{{ t("password.new") }}</span>
				<PasswordInput
					name="new"
					autocomplete="new-password"
					minlength="12"
					maxlength="256"
					required
				/>
			</label>
			<label>
				<span>{{ t("password.confirm") }}</span>
				<PasswordInput
					name="confirm"
					autocomplete="new-password"
					minlength="12"
					maxlength="256"
					required
				/>
			</label>
			<p v-if="error" class="error" role="alert">{{ error }}</p>
			<ul v-if="problems.length" class="error">
				<li v-for="p in problems" :key="p">{{ p }}</li>
			</ul>
			<button type="submit" class="primary" :disabled="busy">
				{{ t("password.submit") }}
			</button>
			<a v-if="!props.forced" href="/">{{ t("common.cancel") }}</a>
		</form>
	</main>
</template>
