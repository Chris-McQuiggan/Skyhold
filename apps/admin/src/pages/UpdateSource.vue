<script setup lang="ts">
/**
 * Where updates come from (ADR-026): the GitHub repository, `updates.repository` in config.jsonc
 * (the official one when unset), and an optional read-only token, the credential
 * `hub:updates` / `token`, needed only for a private repository. Releases must still be signed
 * with the key this hub was installed with, so a fork's updates install only on a hub installed
 * from that fork's package.
 */
import { computed, onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import { op } from "../api";
import { useUnsavedGuard } from "../guard";
import PasswordInput from "../PasswordInput.vue";
import { copy, useAction, useOp } from "../use";

const props = defineProps<{ defaultRepository: string }>();
const emit = defineEmits<{ changed: [] }>();

const TOKEN = { scope: "hub:updates", name: "token" };
const REPOSITORY = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

const { t } = useI18n();
const read = useOp("config.read");
const status = useOp("credentials.status");
const action = useAction();
const form = reactive({ repository: "", token: "" });
const removingToken = ref(false);

const saved = computed(
	() => read.data.value?.config?.updates?.repository ?? "",
);
const row = computed(() =>
	status.data.value?.credentials.find(
		(r) => r.scope === TOKEN.scope && r.name === TOKEN.name,
	),
);
const tokenSource = computed(() => row.value?.source ?? "missing");
const repositoryChanged = computed(
	() => form.repository.trim() !== saved.value,
);
const changed = computed(
	() => !!read.data.value && (repositoryChanged.value || form.token !== ""),
);
useUnsavedGuard(changed);

async function load() {
	await Promise.all([read.load(), status.load()]);
	form.repository = saved.value;
	form.token = "";
	removingToken.value = false;
}
onMounted(load);

/** Write `updates.repository`, or drop it to use the official repository. */
function writeRepository(repository: string) {
	const config = copy(read.data.value!.config!);
	const { repository: _old, ...updates } = (config.updates ?? {}) as Record<
		string,
		unknown
	>;
	const next = repository ? { ...updates, repository } : updates;
	if (Object.keys(next).length) config.updates = next;
	else delete config.updates;
	return op("config.update", { revision: read.data.value!.revision, config });
}

async function save() {
	const repository = form.repository.trim();
	if (repository && !REPOSITORY.test(repository)) {
		action.result.value = "";
		action.error.value = t("updates.source.badRepository");
		return;
	}
	const ok = await action.run(
		async () => {
			if (form.token) {
				await op("credentials.set", { ...TOKEN, value: form.token });
				form.token = "";
			}
			if (repositoryChanged.value)
				await writeRepository(
					repository === props.defaultRepository ? "" : repository,
				);
			return true;
		},
		() => t("updates.source.saved"),
	);
	if (ok) {
		await load();
		emit("changed");
	}
}

async function useOfficial() {
	const ok = await action.run(
		() => writeRepository(""),
		() => t("updates.source.saved"),
	);
	if (ok) {
		await load();
		emit("changed");
	}
}

async function removeToken() {
	const ok = await action.run(
		() => op("credentials.clear", TOKEN),
		() => t("updates.source.tokenRemoved"),
	);
	if (ok) {
		await load();
		emit("changed");
	}
}
</script>

<template>
	<p v-if="read.error.value" class="error">{{ read.error.value }}</p>
	<p v-if="read.data.value && !read.data.value.config" class="banner">
		{{ t("updates.source.invalidFile") }}
	</p>
	<form
		v-else-if="read.data.value && status.data.value"
		class="card"
		data-update-source
		@submit.prevent="save"
	>
		<h2>{{ t("updates.source.title") }}</h2>
		<label>
			<span>{{ t("updates.source.repository") }}</span>
			<input
				v-model="form.repository"
				:placeholder="defaultRepository"
				maxlength="201"
				autocomplete="off"
				autocapitalize="off"
				spellcheck="false"
				data-update-repository
			/>
		</label>
		<p class="muted">
			{{
				saved
					? t("updates.source.custom", { official: defaultRepository })
					: t("updates.source.official")
			}}
		</p>
		<label>
			<span>{{ t("updates.source.token") }}</span>
			<PasswordInput v-model="form.token" autocomplete="off" />
		</label>
		<p class="muted" data-update-token-status>
			{{
				tokenSource === "store"
					? t("updates.source.tokenSet")
					: tokenSource === "env"
						? t("updates.source.tokenEnv", { variable: row?.variable ?? "" })
						: t("updates.source.tokenMissing")
			}}
		</p>
		<p class="muted">{{ t("updates.source.signing") }}</p>
		<button
			type="submit"
			class="primary"
			:disabled="action.busy.value || !changed"
		>
			{{ t("updates.source.save") }}
		</button>
		<button
			v-if="saved"
			type="button"
			:disabled="action.busy.value"
			data-update-official
			@click="useOfficial"
		>
			{{ t("updates.source.useOfficial") }}
		</button>
		<template v-if="tokenSource === 'store'">
			<button
				v-if="!removingToken"
				type="button"
				:disabled="action.busy.value"
				@click="removingToken = true"
			>
				{{ t("updates.source.removeToken") }}
			</button>
			<template v-else>
				<button
					type="button"
					class="danger"
					:disabled="action.busy.value"
					data-update-remove-token
					@click="removeToken"
				>
					{{ t("updates.source.removeTokenConfirm") }}
				</button>
				<button type="button" @click="removingToken = false">
					{{ t("common.cancel") }}
				</button>
			</template>
		</template>
		<p v-if="action.error.value" class="error" role="alert">
			{{ action.error.value }}
		</p>
		<p v-if="action.result.value" class="ok" role="status">
			{{ action.result.value }}
		</p>
	</form>
</template>
