<script setup lang="ts">
/**
 * Sign in a plugin instance to its service (ADR-031), for plugins that sign in as a
 * user rather than with a pasted key (Jellyfin, D9). Quick Connect shows a code to approve on a
 * device already signed in; a password is sent once and never stored. Only the service's token is
 * kept, in the credential store; this page never sees it. Signing out tells the service and
 * forgets the token.
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import type {
	SignInInstance,
	SignInMethod,
	SignInOutcome,
} from "@skyhold/shell/admin-contract";
import { op } from "../api";
import { useAction, useOp } from "../use";
import PasswordInput from "../PasswordInput.vue";

const props = defineProps<{
	/** Only this instance, inside its card on the Configuration page. */
	only?: string;
}>();
const emit = defineEmits<{ changed: [] }>();
const { t } = useI18n();
const { data, error, load } = useOp("signIn.status");
const action = useAction();
onMounted(load);

/** The instance being signed in, and how. */
const active = ref<string | null>(null);
const mode = ref<SignInMethod | null>(null);
const form = reactive({ username: "", password: "" });
const code = ref<{ signInId: string; code: string; until: number } | null>(
	null,
);
const warnings = ref<string[]>([]);
let timer: ReturnType<typeof setTimeout> | undefined;

function reset() {
	clearTimeout(timer);
	active.value = null;
	mode.value = null;
	code.value = null;
	form.username = "";
	form.password = "";
}
onBeforeUnmount(() => {
	clearTimeout(timer);
	if (code.value) void op("signIn.cancel", { signInId: code.value.signInId });
});

function finished(r: SignInOutcome, instanceId: string): string {
	reset();
	if (r.status === "failed") throw new Error(r.message);
	warnings.value = r.warnings;
	void load();
	emit("changed");
	return r.account
		? t("signIn.doneAs", { instance: instanceId, account: r.account })
		: t("signIn.done", { instance: instanceId });
}

function choose(i: SignInInstance, how: SignInMethod) {
	reset();
	warnings.value = [];
	active.value = i.instanceId;
	mode.value = how;
	if (how === "quick-connect") void startQuickConnect(i.instanceId);
}

async function startQuickConnect(instanceId: string) {
	const r = await action.run(() =>
		op("signIn.start", { instanceId, method: "quick-connect" }),
	);
	if (!r) return reset();
	if (r.status !== "code") {
		await action.run(
			async () => finished(r, instanceId),
			(m) => m,
		);
		return;
	}
	code.value = {
		signInId: r.signInId,
		code: r.code,
		until: Date.now() + r.expiresInSec * 1000,
	};
	poll(instanceId);
}

function poll(instanceId: string) {
	timer = setTimeout(async () => {
		const current = code.value;
		if (!current) return;
		if (Date.now() > current.until) {
			reset();
			action.error.value = t("signIn.expired");
			return;
		}
		try {
			const r = await op("signIn.poll", {
				signInId: current.signInId,
			});
			if (r.status === "pending") return poll(instanceId);
			await action.run(
				async () => finished(r, instanceId),
				(m) => m,
			);
		} catch {
			// A missed poll: try again.
			poll(instanceId);
		}
	}, 3000);
}

async function signInWithPassword(instanceId: string) {
	const username = form.username;
	const password = form.password;
	// The password leaves this page once, in this request.
	form.password = "";
	await action.run(
		async () => {
			const r = await op("signIn.start", {
				instanceId,
				method: "password",
				username,
				password,
			});
			// A password sign-in ends at once; only Quick Connect answers with a code.
			if (r.status === "code") throw new Error(t("common.failed"));
			return finished(r, instanceId);
		},
		(m) => m,
	);
}

function cancel() {
	if (code.value) void op("signIn.cancel", { signInId: code.value.signInId });
	reset();
}

async function signOut(i: SignInInstance) {
	reset();
	warnings.value = [];
	const r = await action.run(
		() => op("signIn.signOut", { instanceId: i.instanceId }),
		() => t("signIn.signedOut", { instance: i.instanceId }),
	);
	if (r) {
		await load();
		emit("changed");
	}
}
const list = computed(() =>
	(data.value?.instances ?? []).filter(
		(i) => !props.only || i.instanceId === props.only,
	),
);
</script>

<template>
	<component
		:is="only ? 'div' : 'section'"
		v-if="list.length"
		:class="{ card: !only }"
		data-sign-in
	>
		<component :is="only ? 'h4' : 'h2'">{{ t("signIn.title") }}</component>
		<p class="muted">{{ t("signIn.intro") }}</p>
		<p v-if="error" class="error">{{ error }}</p>
		<p v-if="action.error.value" class="error" role="alert">
			{{ action.error.value }}
		</p>
		<p v-if="action.result.value" class="ok" role="status">
			{{ action.result.value }}
		</p>
		<div v-if="warnings.length" class="banner" role="status">
			<p>{{ t("signIn.warnings") }}</p>
			<ul>
				<li v-for="w in warnings" :key="w">{{ w }}</li>
			</ul>
		</div>
		<table>
			<thead>
				<tr>
					<th>{{ t("signIn.instance") }}</th>
					<th>{{ t("signIn.state") }}</th>
					<th />
				</tr>
			</thead>
			<tbody>
				<tr v-for="i in list" :key="i.instanceId">
					<td>
						<span class="mono">{{ i.instanceId }}</span>
						<span class="muted"> ({{ i.plugin }})</span>
					</td>
					<td>
						{{ i.signedIn ? t("signIn.signedIn") : t("signIn.notSignedIn") }}
					</td>
					<td>
						<template
							v-if="active === i.instanceId && mode === 'quick-connect'"
						>
							<div v-if="code" class="sign-in__code" data-quick-connect>
								<p>{{ t("signIn.approve") }}</p>
								<p class="sign-in__digits mono" aria-live="polite">
									{{ code.code }}
								</p>
								<p class="muted">{{ t("signIn.waiting") }}</p>
							</div>
							<button type="button" @click="cancel">
								{{ t("signIn.cancel") }}
							</button>
						</template>
						<form
							v-else-if="active === i.instanceId && mode === 'password'"
							class="sign-in__form"
							@submit.prevent="signInWithPassword(i.instanceId)"
						>
							<label>
								{{ t("signIn.username") }}
								<input v-model="form.username" autocomplete="off" required />
							</label>
							<label>
								{{ t("signIn.password") }}
								<PasswordInput
									v-model="form.password"
									autocomplete="off"
									required
								/>
							</label>
							<button type="submit" :disabled="action.busy.value">
								{{ t("signIn.signIn") }}
							</button>
							<button type="button" @click="cancel">
								{{ t("signIn.cancel") }}
							</button>
						</form>
						<template v-else>
							<button
								v-if="i.methods.includes('quick-connect')"
								type="button"
								:disabled="action.busy.value"
								@click="choose(i, 'quick-connect')"
							>
								{{ t("signIn.quickConnect") }}
							</button>
							<button
								v-if="i.methods.includes('password')"
								type="button"
								:disabled="action.busy.value"
								@click="choose(i, 'password')"
							>
								{{ t("signIn.withPassword") }}
							</button>
							<button
								v-if="i.signedIn"
								type="button"
								class="danger"
								:disabled="action.busy.value"
								@click="signOut(i)"
							>
								{{ t("signIn.signOut") }}
							</button>
						</template>
					</td>
				</tr>
			</tbody>
		</table>
	</component>
</template>

<style scoped>
.sign-in__digits {
	margin: 0.25rem 0;
	font-size: 2rem;
	letter-spacing: 0.2em;
}
.sign-in__form {
	display: flex;
	flex-wrap: wrap;
	gap: 0.5rem;
	align-items: end;
}
.sign-in__form label {
	display: flex;
	flex-direction: column;
}
</style>
