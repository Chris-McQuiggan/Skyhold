<script setup lang="ts">
/** Chooses the page from the URL: the sign-in and password forms, or the console. Every page
 * ends with the source notice. */
import { onMounted, ref } from "vue";
import { session } from "./api";
import AppShell from "./AppShell.vue";
import LoginPage from "./LoginPage.vue";
import PasswordPage from "./PasswordPage.vue";
import SourceNotice from "./SourceNotice.vue";

const path = window.location.pathname;
const ready = ref(path === "/login");
const forced = ref(false);
const username = ref("");

onMounted(async () => {
	if (path === "/login") return;
	try {
		const s = await session();
		username.value = s.username;
		forced.value = s.mustChangePassword;
		if (s.mustChangePassword && path !== "/account/password") {
			window.location.replace("/account/password");
			return;
		}
		ready.value = true;
	} catch {
		window.location.replace("/login");
	}
});
</script>

<template>
	<LoginPage v-if="path === '/login'" />
	<template v-else-if="ready">
		<PasswordPage
			v-if="path === '/account/password'"
			:username="username"
			:forced="forced"
		/>
		<AppShell v-else :username="username" />
	</template>
	<SourceNotice />
</template>
