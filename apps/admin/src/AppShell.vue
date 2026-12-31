<script setup lang="ts">
/** The console: navigation, the current page, and the re-auth dialog. */
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { auth, logout, op, reauth } from "./api";
import { discardUnsavedChanges, hasUnsavedChanges } from "./guard";
import { timeZone } from "./i18n";
import AppOrderPage from "./pages/AppOrderPage.vue";
import AppsPage from "./pages/AppsPage.vue";
import ConfigPage from "./pages/ConfigPage.vue";
import CredentialsPage from "./pages/CredentialsPage.vue";
import HealthPage from "./pages/HealthPage.vue";
import KioskPage from "./pages/KioskPage.vue";
import KioskNotice from "./KioskNotice.vue";
import LayoutPage from "./pages/LayoutPage.vue";
import LogsPage from "./pages/LogsPage.vue";
import OverviewPage from "./pages/OverviewPage.vue";
import PanelPage from "./pages/PanelPage.vue";
import SatellitePage from "./pages/SatellitePage.vue";
import SecurityPage from "./pages/SecurityPage.vue";
import SystemPage from "./pages/SystemPage.vue";
import UpdatesPage from "./pages/UpdatesPage.vue";
import WifiPage from "./pages/WifiPage.vue";
import PasswordInput from "./PasswordInput.vue";

const props = defineProps<{ username: string }>();
const { t } = useI18n();
const PAGES = {
	"/": OverviewPage,
	"/health": HealthPage,
	"/logs": LogsPage,
	"/config": ConfigPage,
	"/credentials": CredentialsPage,
	"/apps": AppsPage,
	"/app-order": AppOrderPage,
	"/layout": LayoutPage,
	"/panel": PanelPage,
	"/wifi": WifiPage,
	"/satellite": SatellitePage,
	"/kiosk": KioskPage,
	"/updates": UpdatesPage,
	"/security": SecurityPage,
	"/system": SystemPage,
} as const;
type PagePath = keyof typeof PAGES;
const NAV: Array<[PagePath, string]> = [
	["/", "overview"],
	["/health", "health"],
	["/logs", "logs"],
	["/config", "config"],
	["/credentials", "credentials"],
	["/apps", "apps"],
	["/app-order", "appOrder"],
	["/layout", "layout"],
	["/panel", "panel"],
	["/wifi", "wifi"],
	["/satellite", "satellite"],
	["/kiosk", "kiosk"],
	["/updates", "updates"],
	["/security", "security"],
	["/system", "system"],
];
const current = ref<PagePath>(
	(window.location.pathname in PAGES
		? window.location.pathname
		: "/") as PagePath,
);
const page = computed(() => PAGES[current.value]);
/** Where the person asked to go while the page had unsaved changes, waiting for an answer. */
const leaving = ref<{ path: PagePath; push: boolean } | null>(null);
function show(path: PagePath, push: boolean) {
	current.value = path;
	if (push) history.pushState(null, "", path);
}
function go(path: PagePath, event: Event) {
	event.preventDefault();
	if (path === current.value) return;
	if (hasUnsavedChanges.value) leaving.value = { path, push: true };
	else show(path, true);
}
window.addEventListener("popstate", () => {
	const p = window.location.pathname;
	const path = (p in PAGES ? p : "/") as PagePath;
	if (path === current.value) return;
	if (!hasUnsavedChanges.value) return show(path, false);
	// Back or forward cannot be cancelled: put the page's address back while asking.
	history.pushState(null, "", current.value);
	leaving.value = { path, push: true };
});
function leave() {
	const target = leaving.value;
	leaving.value = null;
	if (!target) return;
	discardUnsavedChanges();
	show(target.path, target.push);
}
const stay = () => (leaving.value = null);

onMounted(async () => {
	try {
		timeZone.value = (await op("settings.read")).timeZone;
	} catch {
		// Times then show in the browser's zone.
	}
});

const reauthError = ref("");
async function submitReauth(event: Event) {
	const data = new FormData(event.target as HTMLFormElement);
	try {
		await reauth(String(data.get("password")));
		reauthError.value = "";
		auth.reauth?.resolve(true);
	} catch {
		reauthError.value = t("reauth.wrong");
	}
}
function cancelReauth() {
	reauthError.value = "";
	auth.reauth?.resolve(false);
}
async function signOut() {
	await logout().catch(() => {});
	window.location.assign("/login");
}
</script>

<template>
	<div class="shell">
		<header class="shell__bar">
			<strong>{{ t("app.title") }}</strong>
			<span class="muted">{{ props.username }}</span>
			<button type="button" @click="signOut">{{ t("app.signOut") }}</button>
		</header>
		<nav class="shell__nav" :aria-label="t('app.navigation')">
			<a
				v-for="[path, key] in NAV"
				:key="path"
				:href="path"
				:aria-current="current === path ? 'page' : undefined"
				@click="go(path, $event)"
				>{{ t(`nav.${key}`) }}</a
			>
		</nav>
		<main class="shell__main">
			<p v-if="auth.signedOut" class="banner">
				{{ t("app.signedOut") }} <a href="/login">{{ t("login.submit") }}</a>
			</p>
			<KioskNotice
				:hidden="current === '/kiosk'"
				@open="go('/kiosk', $event)"
			/>
			<component :is="page" />
		</main>
		<div
			v-if="leaving"
			class="dialog"
			role="alertdialog"
			aria-modal="true"
			aria-labelledby="leave-title"
			data-leave-dialog
		>
			<div class="card dialog__body">
				<h2 id="leave-title">{{ t("app.unsavedTitle") }}</h2>
				<p>{{ t("app.unsavedWhy") }}</p>
				<button type="button" class="primary" autofocus @click="stay">
					{{ t("app.stay") }}
				</button>
				<button type="button" class="danger" @click="leave">
					{{ t("app.leave") }}
				</button>
			</div>
		</div>
		<div v-if="auth.reauth" class="dialog" role="dialog" aria-modal="true">
			<form
				class="card dialog__body"
				method="post"
				action="/api/reauth"
				@submit.prevent="submitReauth"
			>
				<h2>{{ t("reauth.title") }}</h2>
				<p class="muted">{{ t("reauth.why") }}</p>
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
					<span>{{ t("login.password") }}</span>
					<PasswordInput
						name="password"
						autocomplete="current-password"
						required
						autofocus
					/>
				</label>
				<p v-if="reauthError" class="error" role="alert">{{ reauthError }}</p>
				<button type="submit" class="primary">{{ t("reauth.submit") }}</button>
				<button type="button" @click="cancelReauth">
					{{ t("common.cancel") }}
				</button>
			</form>
		</div>
	</div>
</template>

<style scoped>
.shell {
	display: grid;
	grid-template-columns: 12rem 1fr;
	grid-template-rows: auto 1fr;
	min-block-size: 100vh;
}
.shell__bar {
	grid-column: 1 / -1;
	display: flex;
	gap: 1rem;
	align-items: center;
	padding: 0.5rem 1rem;
	border-block-end: 1px solid var(--sky-border);
	background: var(--sky-surface);
}
.shell__bar button {
	margin: 0 0 0 auto;
}
.shell__nav {
	display: flex;
	flex-direction: column;
	padding: 1rem 0.5rem;
	gap: 0.25rem;
	border-inline-end: 1px solid var(--sky-border);
}
.shell__nav a {
	padding: 0.4rem 0.75rem;
	border-radius: 4px;
	text-decoration: none;
	color: inherit;
}
.shell__nav a[aria-current="page"] {
	background: var(--sky-accent);
	color: var(--sky-accent-text);
}
.shell__main {
	padding: 1rem 1.5rem;
	min-inline-size: 0;
}
.dialog {
	position: fixed;
	inset: 0;
	background: var(--sky-scrim, rgb(0 0 0 / 50%));
	display: grid;
	place-items: center;
	padding: 1rem;
}
.dialog__body {
	inline-size: min(26rem, 100%);
}
@media (width < 700px) {
	.shell {
		grid-template-columns: 1fr;
	}
	.shell__nav {
		flex-direction: row;
		flex-wrap: wrap;
		border-inline-end: none;
		border-block-end: 1px solid var(--sky-border);
	}
}
</style>
