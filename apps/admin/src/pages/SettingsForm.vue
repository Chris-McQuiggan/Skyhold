<script setup lang="ts">
/**
 * A plugin instance's settings as a form built from its manifest's settings schema (ADR-035).
 * The model is the settings' JSON text, which the Config page also offers to edit as JSON under
 * the form, so the two stay in step. Problems show beside the setting they concern; the hub checks
 * the same schema again before saving.
 */
import type { JsonSchema } from "@skyhold/sdk/schema";
import { validate } from "@skyhold/sdk/schema";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { provideChoices } from "../choices";
import SchemaField from "./SchemaField.vue";

const props = withDefaults(
	defineProps<{
		schema: JsonSchema;
		instanceId: string;
		saved: boolean;
		/** Settings drawn on the Credentials page (URLs). */
		hidden?: readonly string[];
		/** The plugin's own text in the viewer's language, from its locales (ADR-035). */
		messages?: Record<string, unknown>;
	}>(),
	{ hidden: () => [], messages: () => ({}) },
);
const model = defineModel<string>({ required: true });
const { t } = useI18n();
provideChoices(() => props.instanceId);

const parsed = computed<Record<string, unknown> | null>(() => {
	try {
		const v = JSON.parse(model.value || "{}") as unknown;
		return v && typeof v === "object" && !Array.isArray(v)
			? (v as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
});

const errors = computed(() => {
	const out: Record<string, string[]> = {};
	if (!parsed.value) return out;
	const r = validate(props.schema, parsed.value);
	if (!r.ok) for (const e of r.errors) (out[e.path] ??= []).push(e.message);
	return out;
});

/** `settings.<name>.<name>.title` in the plugin's messages, for the setting at a pointer. */
function text(path: string, key: "title" | "description"): string | undefined {
	const names = path
		.split("/")
		.slice(1)
		.filter((p) => !/^\d+$/.test(p));
	let at: unknown = (props.messages as { settings?: unknown }).settings;
	for (const n of names)
		at =
			at && typeof at === "object"
				? (at as Record<string, unknown>)[n]
				: undefined;
	const v =
		at && typeof at === "object"
			? (at as Record<string, unknown>)[key]
			: undefined;
	return typeof v === "string" && v ? v : undefined;
}

function update(next: unknown) {
	model.value = JSON.stringify(next ?? {}, null, 2);
}
</script>

<template>
	<div class="settings-form" data-settings-form>
		<p v-if="!parsed" class="error">{{ t("settingsForm.badJson") }}</p>
		<SchemaField
			v-else
			:schema="schema"
			:value="parsed"
			label=""
			path=""
			:errors="errors"
			:text="text"
			:instance-id="instanceId"
			:saved="saved"
			:hidden="hidden"
			required
			@update="update"
		/>
	</div>
</template>
