<script setup lang="ts">
/**
 * An instance's access (ADR-035): what it may contact, and the core commands it may request, each
 * in plain words with its id. The commands its plugin requests are offered; any other it holds is
 * listed to take away, since the hub ignores it and saving refuses it. The fold opens itself when
 * there is one, and when a voice assistant may do nothing at all; only a person closes it.
 */
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import type { ConfigView } from "@skyhold/shell/admin-contract";

const props = defineProps<{
	instanceId: string;
	/** The core commands the instance's plugin requests. */
	requests: string[];
	/** It acts for whoever it hears (ADR-047). */
	voice?: boolean;
	network?: ConfigView["network"][string];
}>();
/** The grants as the form holds them: comma-separated. */
const grants = defineModel<string>({ default: "" });
const { t, te } = useI18n();

const held = computed(() =>
	grants.value
		.split(",")
		.map((g) => g.trim())
		.filter(Boolean),
);
const choices = computed(() => [
	...props.requests.map((grant) => ({ grant, requested: true })),
	...held.value
		.filter((g) => !props.requests.includes(g))
		.map((grant) => ({ grant, requested: false })),
]);
const problem = computed(() => choices.value.some((c) => !c.requested));
const nothingByVoice = computed(() => props.voice && !held.value.length);
const wantsALook = computed(() => problem.value || !!nothingByVoice.value);
const open = ref(wantsALook.value);
watch(wantsALook, (now) => {
	if (now) open.value = true;
});
/** A few to tick one by one need no button that ticks them all. */
const canAllowAll = computed(
	() =>
		props.requests.length > 2 &&
		props.requests.some((grant) => !held.value.includes(grant)),
);

/** What a grant allows, in words; nothing for one that has none, which shows its id alone. */
function words(grant: string): string {
	const key = `config.grantWords.${grant.replace(/[.:]/g, "-")}`;
	return te(key) ? t(key) : "";
}

function setGrant(grant: string, on: boolean) {
	grants.value = choices.value
		.map((c) => c.grant)
		.filter((g) => (g === grant ? on : held.value.includes(g)))
		.join(", ");
}
function allowAll() {
	grants.value = [...new Set([...props.requests, ...held.value])].join(", ");
}

/** What the instance may contact, in words. */
const networkText = computed(() => {
	const n = props.network;
	if (!n) return "";
	const parts = [
		...n.hosts,
		...(n.lan ? [t("config.network.lan")] : []),
		...(n.any ? [t("config.network.any")] : []),
	];
	return parts.length
		? t("config.network.contacts", { hosts: parts.join(", ") })
		: t("config.network.none");
});
const id = (grant: string) => `grant-${props.instanceId}-${grant}`;
</script>

<template>
	<details
		class="fold"
		:class="{ problem }"
		:open="open"
		data-part="access"
		@toggle="open = ($event.target as HTMLDetailsElement).open"
	>
		<summary>{{ t("config.parts.access") }}</summary>
		<p v-if="network" class="muted" data-network>{{ networkText }}</p>
		<fieldset class="grants" data-grants>
			<legend>{{ t("config.grants") }}</legend>
			<p v-if="voice" class="muted" data-voice>{{ t("config.voice.who") }}</p>
			<p v-if="nothingByVoice" class="banner">
				{{ t("config.voice.nothing") }}
			</p>
			<button v-if="canAllowAll" type="button" data-allow-all @click="allowAll">
				{{ t("config.grantsAll") }}
			</button>
			<div v-for="c in choices" :key="c.grant" class="grant">
				<input
					:id="id(c.grant)"
					type="checkbox"
					:checked="held.includes(c.grant)"
					:aria-describedby="c.requested ? undefined : `${id(c.grant)}-note`"
					@change="
						setGrant(c.grant, ($event.target as HTMLInputElement).checked)
					"
				/>
				<label :for="id(c.grant)">
					<template v-if="words(c.grant)">{{ words(c.grant) }}</template>
					<code v-else>{{ c.grant }}</code>
				</label>
				<code v-if="words(c.grant)" class="muted">{{ c.grant }}</code>
				<small v-if="!c.requested" :id="`${id(c.grant)}-note`" class="error">
					{{ t("config.grantNotRequested") }}
				</small>
			</div>
			<p v-if="!choices.length" class="muted">
				{{ t("config.grantsNone") }}
			</p>
		</fieldset>
	</details>
</template>
