<script setup lang="ts">
/**
 * An instance's access (ADR-035): what it may contact, and the core commands it may request. The
 * commands its plugin requests are offered; any other it holds is listed to take away, since the
 * hub ignores it and saving refuses it. The fold opens itself while there is one.
 */
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { ConfigView } from "@skyhold/shell/admin-contract";

const props = defineProps<{
	instanceId: string;
	/** The core commands the instance's plugin requests. */
	requests: string[];
	network?: ConfigView["network"][string];
}>();
/** The grants as the form holds them: comma-separated. */
const grants = defineModel<string>({ default: "" });
const { t } = useI18n();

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

function setGrant(grant: string, on: boolean) {
	grants.value = choices.value
		.map((c) => c.grant)
		.filter((g) => (g === grant ? on : held.value.includes(g)))
		.join(", ");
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
		:open="problem || undefined"
		data-part="access"
	>
		<summary>{{ t("config.parts.access") }}</summary>
		<p v-if="network" class="muted" data-network>{{ networkText }}</p>
		<fieldset class="grants" data-grants>
			<legend>{{ t("config.grants") }}</legend>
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
				<label :for="id(c.grant)"
					><code>{{ c.grant }}</code></label
				>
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
