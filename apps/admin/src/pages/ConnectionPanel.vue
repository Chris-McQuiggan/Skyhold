<script setup lang="ts">
/**
 * A plugin instance's connection, on its card on the Configuration page (ADR-031, ADR-035): what
 * the service adds and where its keys come from, the pairing code of a service that has them, its
 * URL (or each declared connection's URL and key), its other keys, Test connection, and for a
 * saved instance signing in and clearing a web app's site data.
 *
 * Nothing here saves on its own. URLs are settings, edited in the page's draft; keys typed here
 * wait in `pending` (a value, or null to clear) and go to the hub with the configuration, through
 * the page's one Save, which asks for the password when a key changes. Key values are write-only:
 * the hub never sends one back, so only each key's source and age show. A new instance can have
 * its URL, keys and Test connection before it is first saved; signing in needs it saved, since the
 * hub keeps the token it gets.
 */
import { computed, reactive, useId } from "vue";
import { useI18n } from "vue-i18n";
import type { ManifestConnection } from "@skyhold/sdk";
import type {
	CredentialRow,
	CredentialsView,
} from "@skyhold/shell/admin-contract";
import { op } from "../api";
import { formatTime } from "../i18n";
import PasswordInput from "../PasswordInput.vue";
import { messagesFor, pluginText } from "../pluginText";
import { saysText } from "../i18n";
import { message } from "../use";
import AboutService from "./AboutService.vue";
import PairingCode from "./PairingCode.vue";
import SignInCard from "./SignInCard.vue";
import TestResult, { type TestState } from "./TestResult.vue";
import WebDataCard from "./WebDataCard.vue";

const props = defineProps<{
	instanceId: string;
	plugin: string;
	/** Saved on the hub already (a new instance is not until the page is saved). */
	saved: boolean;
	status: CredentialsView | null;
	/** A setting's value as the hub would start the instance (environment variables applied). */
	setting: (name: string) => string;
	/** The variable a setting comes from, when it does. */
	fromEnv: (name: string) => string | undefined;
	/** Plugins that sign in as a user (ADR-031). */
	signsIn: boolean;
}>();
const emit = defineEmits<{
	/** A URL setting as typed; "" removes it. `move` also stops taking it from its variable. */
	setting: [name: string, value: string, move: boolean];
	/** After signing in or out: the keys' status changed. */
	changed: [];
}>();
/** Keys waiting for the page's Save: a new value, or null to clear. */
const pending = defineModel<Record<string, string | null>>("pending", {
	required: true,
});
const { t, locale } = useI18n();
const id = useId();

const messages = computed(() =>
	messagesFor(props.status?.about?.[props.plugin]?.messages, locale.value),
);
const about = computed(() => props.status?.about?.[props.plugin]);
const help = (
	path: string,
	h: { text: string; url?: string } | undefined,
): { text: string; url?: string } | undefined =>
	h && { ...h, text: pluginText(messages.value, `${path}.text`, h.text) };

const scope = computed(() => `plugin:${props.instanceId}`);
const rows = computed(
	() => props.status?.credentials?.filter((r) => r.scope === scope.value) ?? [],
);
const connections = computed(() => props.status?.connections?.[props.plugin]);
const connectionKeys = computed(
	() => new Set((connections.value ?? []).map((c) => c.key)),
);
/** The names the plugin reads, else none known (an unknown plugin's keys are typed). */
const names = computed(() => props.status?.names?.[props.plugin]);

/** A key's row: from the store or the environment, else not set. */
function row(name: string): CredentialRow {
	return (
		rows.value.find((r) => r.name === name) ?? {
			scope: scope.value,
			name,
			source: "missing",
			updatedAt: null,
		}
	);
}
/** Keys not on a connection: those the plugin reads, those set, and those typed here. */
const otherKeys = computed(() =>
	[
		...new Set([
			...(names.value ?? []),
			...rows.value.map((r) => r.name),
			...Object.keys(pending.value),
		]),
	].filter((n) => !connectionKeys.value.has(n)),
);

/** What a key will be once saved, in words. */
function keyState(name: string): string {
	const p = pending.value[name];
	if (p === null) return t("connection.willClear");
	if (p) return t("connection.willSet");
	const r = row(name);
	const source = t(`credentials.sources.${r.source}`, {
		variable: r.variable ?? "",
	});
	return r.updatedAt ? `${source} · ${formatTime(r.updatedAt)}` : source;
}
function setPending(name: string, value: string) {
	const next = { ...pending.value };
	if (value) next[name] = value;
	else delete next[name];
	pending.value = next;
}
function clearKey(name: string) {
	pending.value = { ...pending.value, [name]: null };
}
function keepKey(name: string) {
	const next = { ...pending.value };
	delete next[name];
	pending.value = next;
}
/** Typed or set already: the key will be there once saved. */
const hasKey = (name: string) =>
	pending.value[name] !== null &&
	(!!pending.value[name] || row(name).source !== "missing");

// ---- A pairing code --------------------------------------------------------------------
const pairing = computed(() => about.value?.pairing);
/** A code fills in what would be typed otherwise, and is saved with it. */
function paired(settings: Record<string, string>, key: string) {
	for (const [name, value] of Object.entries(settings))
		emit("setting", name, value, true);
	setPending(pairing.value!.key, key);
	delete results[""];
}

// ---- Another key, by name -------------------------------------------------------------
const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const another = reactive({ name: "" });
function addAnother() {
	const name = another.name.trim();
	if (!NAME.test(name) || otherKeys.value.includes(name)) return;
	pending.value = { ...pending.value, [name]: "" };
	another.name = "";
}

// ---- URLs ----------------------------------------------------------------------------
function originOk(url: string, origin: string): boolean {
	try {
		const u = new URL(url);
		return u.origin === origin && !u.username && !u.password;
	} catch {
		return false;
	}
}
/** What is wrong with a connection's URL and key as they stand, if anything. */
function connectionProblem(c: ManifestConnection): string | undefined {
	if (!c.url) return undefined;
	const url = props.setting(c.url).trim();
	if (url && !originOk(url, c.origin ?? ""))
		return t("credentials.connection.wrongOrigin", { origin: c.origin });
	if (hasKey(c.key) && !url) return t("credentials.connection.keyNeedsUrl");
	if (url && !hasKey(c.key)) return t("credentials.connection.urlNeedsKey");
	return undefined;
}

// ---- Test connection -------------------------------------------------------------------
const results = reactive<Record<string, TestState>>({});
/** Keys as typed here, sent only to test; the saved ones are used where nothing is typed. */
const typedKeys = () =>
	Object.fromEntries(
		Object.entries(pending.value).filter(
			(e): e is [string, string] => typeof e[1] === "string" && !!e[1],
		),
	);
async function test(c?: ManifestConnection) {
	const at = c?.id ?? "";
	results[at] = { state: "testing" };
	const started = performance.now();
	const settings = c
		? c.url
			? { [c.url]: props.setting(c.url).trim() }
			: {}
		: Object.fromEntries(
				["url", ...(pairing.value?.settings ?? [])]
					.map((name) => [name, props.setting(name).trim()])
					.filter(([, value]) => value),
			);
	const keys = typedKeys();
	const key = c && keys[c.key];
	try {
		const r = await op("config.testConnection", {
			instanceId: props.instanceId,
			...(props.saved ? {} : { plugin: props.plugin }),
			...(c ? { connection: c.id } : {}),
			settings,
			credentials: c ? (key ? { [c.key]: key } : {}) : keys,
		});
		results[at] = r.ok
			? {
					state: "ok",
					ms: Math.round(performance.now() - started),
					message: r.message,
				}
			: {
					state: "failed",
					message:
						saysText(r.says, r.message) ??
						t(`config.tests.${r.code ?? "error"}`),
				};
	} catch (e) {
		results[at] = { state: "failed", message: message(e) };
	}
}
</script>

<template>
	<div class="connection-panel" :data-connection="instanceId">
		<AboutService
			:purpose="
				pluginText(messages, 'purpose', about?.purpose ?? '') || undefined
			"
			:help="help('help', about?.help)"
		/>
		<PairingCode v-if="pairing" :pairing="pairing" @paired="paired" />

		<template v-if="connections">
			<fieldset
				v-for="c in connections"
				:key="c.id"
				class="connection"
				:data-connection-row="c.id"
			>
				<legend>
					{{ c.name }}
					<span v-if="c.optional" class="muted">
						({{ t("credentials.connection.optional") }})</span
					>
				</legend>
				<AboutService
					:purpose="
						pluginText(
							messages,
							`connections.${c.id}.purpose`,
							c.purpose ?? '',
						) || undefined
					"
					:help="help(`connections.${c.id}.help`, c.help)"
				/>
				<template v-if="c.url">
					<label :for="`${id}-${c.id}-url`">{{ t("config.url") }}</label>
					<input
						:id="`${id}-${c.id}-url`"
						type="url"
						autocomplete="off"
						spellcheck="false"
						:value="setting(c.url)"
						:placeholder="`${c.origin}/`"
						:aria-describedby="`${id}-${c.id}-problem`"
						:aria-invalid="connectionProblem(c) ? true : undefined"
						@change="
							emit(
								'setting',
								c.url,
								($event.target as HTMLInputElement).value.trim(),
								true,
							)
						"
					/>
					<p v-if="fromEnv(c.url)" class="muted">
						{{ t("credentials.urlFromEnv", { variable: fromEnv(c.url) }) }}
						{{ t("connection.typeToMove") }}
					</p>
				</template>
				<p v-else class="muted">{{ t("credentials.connection.noUrl") }}</p>
				<label :for="`${id}-${c.id}-key`">{{
					t("connection.keyNamed", { name: c.key })
				}}</label>
				<div class="key-row">
					<PasswordInput
						:id="`${id}-${c.id}-key`"
						:model-value="pending[c.key] ?? ''"
						autocomplete="off"
						:aria-describedby="`${id}-${c.id}-state`"
						@update:model-value="setPending(c.key, $event)"
					/>
					<button
						v-if="row(c.key).source === 'store' && pending[c.key] !== null"
						type="button"
						:aria-label="t('connection.clearNamed', { name: c.key })"
						@click="clearKey(c.key)"
					>
						{{ t("credentials.clear") }}
					</button>
					<button
						v-if="pending[c.key] === null"
						type="button"
						@click="keepKey(c.key)"
					>
						{{ t("connection.keep") }}
					</button>
					<button
						type="button"
						data-test-connection
						:aria-label="
							t('credentials.connection.testFor', { connection: c.name })
						"
						@click="test(c)"
					>
						{{ t("credentials.connection.test") }}
					</button>
					<TestResult :result="results[c.id]" />
				</div>
				<p :id="`${id}-${c.id}-state`" class="muted">{{ keyState(c.key) }}</p>
				<p
					v-if="connectionProblem(c)"
					:id="`${id}-${c.id}-problem`"
					class="banner"
					data-problem
				>
					{{ connectionProblem(c) }}
				</p>
			</fieldset>
			<p class="muted">{{ t("credentials.connection.testHint") }}</p>
		</template>

		<template v-else>
			<label :for="`${id}-url`">{{ t("config.url") }}</label>
			<input
				:id="`${id}-url`"
				type="url"
				autocomplete="off"
				spellcheck="false"
				:value="setting('url')"
				data-url
				@change="
					emit(
						'setting',
						'url',
						($event.target as HTMLInputElement).value.trim(),
						true,
					)
				"
			/>
			<p v-if="fromEnv('url')" class="muted">
				{{ t("credentials.urlFromEnv", { variable: fromEnv("url") }) }}
				{{ t("connection.typeToMove") }}
			</p>
		</template>

		<fieldset v-if="otherKeys.length || names === undefined" class="keys">
			<legend>
				{{
					connections
						? t("credentials.connection.otherKeys")
						: t("connection.keys")
				}}
			</legend>
			<div v-for="name in otherKeys" :key="name" class="key" :data-key="name">
				<label :for="`${id}-key-${name}`">{{ name }}</label>
				<div class="key-row">
					<PasswordInput
						:id="`${id}-key-${name}`"
						:model-value="pending[name] ?? ''"
						autocomplete="off"
						:aria-describedby="`${id}-key-${name}-state`"
						@update:model-value="setPending(name, $event)"
					/>
					<button
						v-if="row(name).source === 'store' && pending[name] !== null"
						type="button"
						:aria-label="t('connection.clearNamed', { name })"
						@click="clearKey(name)"
					>
						{{ t("credentials.clear") }}
					</button>
					<button
						v-if="pending[name] === null"
						type="button"
						@click="keepKey(name)"
					>
						{{ t("connection.keep") }}
					</button>
				</div>
				<p :id="`${id}-key-${name}-state`" class="muted">
					{{ keyState(name) }}
				</p>
			</div>
			<details class="fold">
				<summary>{{ t("connection.anotherKey") }}</summary>
				<label :for="`${id}-another`">{{ t("credentials.name") }}</label>
				<div class="key-row">
					<input
						:id="`${id}-another`"
						v-model="another.name"
						autocomplete="off"
						spellcheck="false"
						:aria-describedby="`${id}-another-hint`"
						@keydown.enter.prevent="addAnother"
					/>
					<button
						type="button"
						:disabled="!NAME.test(another.name.trim())"
						:aria-label="t('connection.addKey')"
						@click="addAnother"
					>
						{{ t("settingsForm.add") }}
					</button>
				</div>
				<p :id="`${id}-another-hint`" class="muted">
					{{
						names ? t("credentials.addKeyHint") : t("credentials.addKeyUnknown")
					}}
				</p>
			</details>
		</fieldset>

		<template v-if="!connections">
			<div class="test-row">
				<button
					type="button"
					data-test-connection
					:disabled="results['']?.state === 'testing'"
					@click="test()"
				>
					{{ t("config.testConnection") }}
				</button>
				<TestResult :result="results['']" />
			</div>
			<p class="muted">{{ t("connection.testHint") }}</p>
		</template>

		<template v-if="saved">
			<SignInCard
				v-if="signsIn"
				:only="instanceId"
				@changed="emit('changed')"
			/>
			<WebDataCard :only="instanceId" />
		</template>
		<p v-else-if="signsIn" class="muted">
			{{ t("connection.signInAfterSave") }}
		</p>
	</div>
</template>

<style scoped>
.connection {
	margin-block-end: 1rem;
}
.key-row {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 0.5rem;
}
.key-row > :first-child {
	flex: 1 1 14rem;
}
.key {
	margin-block-end: 0.75rem;
}
.test-row {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 0.25rem 0.5rem;
}
.test-row > button {
	margin-block-end: 0;
}
label {
	display: block;
	font-weight: 600;
	margin-block: 0.5rem 0.25rem;
}
</style>
