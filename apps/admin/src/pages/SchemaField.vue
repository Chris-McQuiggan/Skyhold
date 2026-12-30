<script setup lang="ts">
/**
 * One setting in a plugin's settings form (ADR-035), drawn from its JSON Schema: a text, number,
 * switch, choice or icon; an app of the panel's or one of the plugin's own choices, by its name; a
 * list or a map of further settings; an object's settings, with those marked `x-advanced` folded
 * away; or a choice between the shapes `anyOf` allows. Anything else is edited as JSON. Emits the new
 * value, or `undefined` to leave the setting out.
 *
 * Lists, maps and groups fold (native `details`), with a count in their summary; one holding a
 * problem starts open. Every control has a label; its description and problems are tied to it
 * with `aria-describedby`, and a control with a problem is `aria-invalid`. Add and Remove say
 * what they act on.
 */
import type { JsonSchema } from "@skyhold/sdk/schema";
import { validate } from "@skyhold/sdk/schema";
import { SkyIconPicker } from "@skyhold/ui-kit";
import { computed, ref, useId, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ICONS, iconLabel } from "../icons";
import ChoiceSelect from "./ChoiceSelect.vue";
import LookupSearch from "./LookupSearch.vue";

defineOptions({ name: "SchemaField" });

const props = withDefaults(
	defineProps<{
		schema: JsonSchema;
		value: unknown;
		label: string;
		/** JSON Pointer of this value, for its problems and its text in the plugin's locale. */
		path: string;
		/** Problems by JSON Pointer, from validating the whole form. */
		errors: Record<string, string[]>;
		/** The plugin's own text in the viewer's language (`settings.<name>.title`, ...). */
		text: (path: string, key: "title" | "description") => string | undefined;
		instanceId: string;
		/** Saved instances can answer `lookup`. */
		saved: boolean;
		required?: boolean;
		/** Settings drawn elsewhere (URLs, on the Credentials page): left out here. */
		hidden?: readonly string[];
		/** An entry in a list: its list names it, and its own Remove follows it. */
		item?: boolean;
	}>(),
	{ required: false, hidden: () => [], item: false },
);
const emit = defineEmits<{ update: [value: unknown] }>();
const { t } = useI18n();

const id = useId();
const s = computed(() => props.schema);
const description = computed(
	() => props.text(props.path, "description") ?? s.value.description,
);
const problems = computed(() => props.errors[props.path] ?? []);
/** Any problem at or below this setting: a fold holding one starts open and says so. */
const problemsBelow = computed(() =>
	Object.keys(props.errors).some(
		(p) => p === props.path || p.startsWith(`${props.path}/`),
	),
);
const describedBy = computed(
	() =>
		[
			description.value ? `${id}-desc` : "",
			problems.value.length ? `${id}-err` : "",
		]
			.filter(Boolean)
			.join(" ") || undefined,
);
const types = computed(() =>
	Array.isArray(s.value.type)
		? s.value.type
		: s.value.type
			? [s.value.type]
			: [],
);

type Kind =
	| "deprecated"
	| "shapes"
	| "const"
	| "choice"
	| "switch"
	| "number"
	| "icon"
	| "named"
	| "text"
	| "list"
	| "map"
	| "object"
	| "json";
const kind = computed<Kind>(() => {
	const x = s.value;
	if (x.deprecated) return "deprecated";
	if (x.anyOf || x.oneOf) return "shapes";
	if (x.const !== undefined) return "const";
	if (x.enum) return "choice";
	const ts = types.value;
	if (ts.length === 1 && ts[0] === "boolean") return "switch";
	if (ts.length === 1 && (ts[0] === "integer" || ts[0] === "number"))
		return "number";
	if (ts.length === 1 && ts[0] === "string") {
		if (x["x-widget"] === "icon") return "icon";
		if (x["x-widget"] === "app" || x["x-widget"] === "choice") return "named";
	}
	if (
		ts.includes("string") &&
		ts.every((x) => x === "string" || x === "number")
	)
		return "text";
	if (ts.length === 1 && ts[0] === "array" && x.items) return "list";
	if (ts.length === 1 && ts[0] === "object") {
		if (x.properties) return "object";
		if (typeof x.additionalProperties === "object") return "map";
	}
	return "json";
});
/** Lists, maps and groups below the form's top fold away. */
const folds = computed(
	() =>
		props.path !== "" &&
		(kind.value === "list" ||
			kind.value === "map" ||
			(kind.value === "object" && !props.item)),
);
// Decided once, so the administrator's own folding is kept while they type.
const startOpen = ref(problemsBelow.value);

const shown = (v: unknown) =>
	typeof v === "string" ? v : v === undefined ? "" : JSON.stringify(v);
const defaultText = computed(() =>
	s.value.default === undefined
		? t("settingsForm.notSet")
		: t("settingsForm.default", { value: shown(s.value.default) }),
);

/** A starting value for a new list entry or a newly chosen shape. */
function initial(schema: JsonSchema, from?: unknown): unknown {
	if (schema.default !== undefined) return structuredClone(schema.default);
	if (schema.const !== undefined) return schema.const;
	const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
	if (schema.enum) return schema.enum[0];
	if (type === "array") return [];
	if (type === "boolean") return false;
	if (type === "object") {
		// Keep what was there: a string becomes the object's first required text.
		const first = schema.required?.[0];
		return typeof from === "string" && first ? { [first]: from } : {};
	}
	if (type === "string") return "";
	return undefined;
}

// ---- Shapes (anyOf / oneOf) ---------------------------------------------------------
const branches = computed(() => s.value.anyOf ?? s.value.oneOf ?? []);
const branchIndex = ref(0);
watch(
	() => props.value,
	(v) => {
		if (v === undefined) return;
		const i = branches.value.findIndex((b) => validate(b, v).ok);
		const typed = branches.value.findIndex(
			(b) =>
				(Array.isArray(v) && b.type === "array") ||
				(typeof v === "string" && (b.type === "string" || b.const === v)) ||
				(typeof v === "object" && !Array.isArray(v) && b.type === "object"),
		);
		if (i >= 0) branchIndex.value = i;
		else if (typed >= 0) branchIndex.value = typed;
	},
	{ immediate: true },
);
/** How a shape is offered: by its form (a list, details, just the id), since branch titles say
 * what the value is, not which form it takes. */
function branchLabel(b: JsonSchema, i: number): string {
	if (b.const !== undefined) return shown(b.const);
	const type = Array.isArray(b.type) ? b.type[0] : b.type;
	if (type === "array") return t("settingsForm.shapeList");
	if (type === "object") return t("settingsForm.shapeDetails");
	if (type === "string") return t("settingsForm.shapeText");
	return b.title ?? String(i + 1);
}
function chooseBranch(i: number) {
	branchIndex.value = i;
	emit("update", initial(branches.value[i]!, props.value));
}

// ---- Lists ---------------------------------------------------------------------------
const items = computed(() =>
	Array.isArray(props.value) ? (props.value as unknown[]) : [],
);
function setItem(i: number, v: unknown) {
	const next = [...items.value];
	if (v === undefined) next.splice(i, 1);
	else next[i] = v;
	emit("update", next.length || props.value !== undefined ? next : undefined);
}
function addItem() {
	emit("update", [...items.value, initial(s.value.items!)]);
}
/** What one entry of a list is called: its own title, or its first shape's. */
const itemTitle = computed(() => {
	const items = s.value.items;
	return (
		items?.title ??
		items?.anyOf?.find((b) => b.title)?.title ??
		items?.oneOf?.find((b) => b.title)?.title ??
		props.label
	);
});
/** An entry's name for its Remove button: its own id where it has one. */
function entryName(v: unknown, i: number): string {
	const n = itemTitle.value;
	const own =
		typeof v === "string"
			? v
			: v && typeof v === "object"
				? Object.values(v as Record<string, unknown>).find(
						(x) => typeof x === "string" && x,
					)
				: undefined;
	return own ? `${n} ${i + 1}: ${String(own)}` : `${n} ${i + 1}`;
}

// ---- Objects and maps ------------------------------------------------------------------
const record = computed(() =>
	props.value && typeof props.value === "object" && !Array.isArray(props.value)
		? (props.value as Record<string, unknown>)
		: {},
);
function setKey(name: string, v: unknown) {
	const next = { ...record.value };
	if (v === undefined) delete next[name];
	else next[name] = v;
	emit("update", Object.keys(next).length || props.required ? next : undefined);
}
const properties = computed(() =>
	Object.entries(s.value.properties ?? {}).filter(
		([name, sub]) =>
			!props.hidden.includes(name) &&
			// A setting no longer used shows only while it is still set.
			(!sub.deprecated || record.value[name] !== undefined),
	),
);
const plain = computed(() =>
	properties.value.filter(([, sub]) => sub["x-advanced"] !== true),
);
const advanced = computed(() =>
	properties.value.filter(([, sub]) => sub["x-advanced"] === true),
);
/** A problem in one of the folded-away settings: the fold opens and says so. */
const advancedProblem = computed(() =>
	advanced.value.some(([name]) =>
		Object.keys(props.errors).some(
			(p) =>
				p === `${props.path}/${name}` || p.startsWith(`${props.path}/${name}/`),
		),
	),
);
const advancedOpen = ref(advancedProblem.value);
const labelOf = (name: string, sub: JsonSchema) =>
	props.text(`${props.path}/${name}`, "title") ?? sub.title ?? name;
/** What every nested field takes from this one. */
const shared = computed(() => ({
	errors: props.errors,
	text: props.text,
	instanceId: props.instanceId,
	saved: props.saved,
}));
/** The field for one of this object's properties. */
const propertyField = (name: string, sub: JsonSchema) => ({
	...shared.value,
	schema: sub,
	value: record.value[name],
	label: labelOf(name, sub),
	path: `${props.path}/${name}`,
	required: s.value.required?.includes(name) ?? false,
});
const newKey = ref("");
function addKey() {
	const key = newKey.value.trim();
	if (!key || key in record.value) return;
	setKey(key, initial(s.value.additionalProperties as JsonSchema));
	newKey.value = "";
}
/** How many entries a fold holds, for its summary. */
const count = computed(() =>
	kind.value === "list"
		? items.value.length
		: kind.value === "map"
			? Object.keys(record.value).length
			: Object.keys(record.value).filter((k) => k in (s.value.properties ?? {}))
					.length,
);

// ---- Scalars -----------------------------------------------------------------------------
/** The plugin's `lookup` that this one is chosen or found with. */
const lookup = computed(() => {
	const of = s.value["x-lookup"];
	return typeof of === "string" ? of : undefined;
});
function setText(raw: string) {
	if (raw === "") return emit("update", undefined);
	emit("update", raw);
}
function setNumber(raw: string) {
	if (raw.trim() === "") return emit("update", undefined);
	const n = Number(raw);
	emit("update", Number.isFinite(n) ? n : raw);
}
function setChoice(raw: string) {
	if (raw === "") return emit("update", undefined);
	emit(
		"update",
		s.value.enum?.find((e) => shown(e) === raw),
	);
}
const iconOptions = computed(() =>
	[
		...new Set([
			...(typeof props.value === "string" ? [props.value] : []),
			...ICONS,
		]),
	].map((icon) => ({ id: icon, label: iconLabel(icon) })),
);
const jsonText = ref("");
const jsonError = ref(false);
watch(
	() => props.value,
	(v) => {
		jsonText.value = v === undefined ? "" : JSON.stringify(v, null, 2);
		jsonError.value = false;
	},
	{ immediate: true },
);
function setJson(raw: string) {
	jsonText.value = raw;
	if (raw.trim() === "") return emit("update", undefined);
	try {
		jsonError.value = false;
		emit("update", JSON.parse(raw));
	} catch {
		jsonError.value = true;
	}
}
</script>

<template>
	<div class="schema-field" :data-setting="path">
		<p v-if="kind === 'deprecated'" class="muted">
			{{ t("settingsForm.deprecated", { name: label }) }}
			<button
				type="button"
				:aria-label="t('settingsForm.removeNamed', { name: label })"
				@click="emit('update', undefined)"
			>
				{{ t("settingsForm.remove") }}
			</button>
		</p>

		<component
			:is="item ? 'div' : 'fieldset'"
			v-else-if="kind === 'shapes'"
			class="shapes"
		>
			<legend v-if="!item">{{ label }}</legend>
			<p v-if="description" :id="`${id}-desc`" class="muted">
				{{ description }}
			</p>
			<template v-if="branches.length > 1">
				<label :for="`${id}-shape`" class="visually-hidden">{{
					t("settingsForm.shapeOf", { name: label })
				}}</label>
				<select
					:id="`${id}-shape`"
					:value="branchIndex"
					@change="
						chooseBranch(Number(($event.target as HTMLSelectElement).value))
					"
				>
					<option v-for="(b, i) in branches" :key="i" :value="i">
						{{ branchLabel(b, i) }}
					</option>
				</select>
			</template>
			<SchemaField
				:schema="branches[branchIndex]!"
				:value="value"
				:label="branches[branchIndex]!.title ?? label"
				:path="path"
				v-bind="shared"
				:item="item"
				required
				@update="emit('update', $event)"
			/>
		</component>

		<template v-else-if="kind === 'const'" />

		<template v-else-if="kind === 'choice'">
			<label :for="id">{{ label }}</label>
			<select
				:id="id"
				:value="value === undefined ? '' : shown(value)"
				:aria-describedby="describedBy"
				:aria-invalid="problems.length ? true : undefined"
				@change="setChoice(($event.target as HTMLSelectElement).value)"
			>
				<option v-if="!required" value="">{{ defaultText }}</option>
				<option v-for="e in s.enum" :key="shown(e)" :value="shown(e)">
					{{ shown(e) }}
				</option>
			</select>
		</template>

		<div v-else-if="kind === 'switch'" class="switch">
			<input
				:id="id"
				type="checkbox"
				:checked="(value ?? s.default ?? false) === true"
				:aria-describedby="describedBy"
				@change="emit('update', ($event.target as HTMLInputElement).checked)"
			/>
			<label :for="id">{{ label }}</label>
		</div>

		<template v-else-if="kind === 'number'">
			<label :for="id">{{ label }}</label>
			<input
				:id="id"
				type="number"
				inputmode="decimal"
				:value="value ?? ''"
				:min="s.minimum"
				:max="s.maximum"
				:step="types[0] === 'integer' ? 1 : 'any'"
				:placeholder="s.default === undefined ? '' : shown(s.default)"
				:aria-describedby="describedBy"
				:aria-invalid="problems.length ? true : undefined"
				@change="setNumber(($event.target as HTMLInputElement).value)"
			/>
		</template>

		<div v-else-if="kind === 'icon'" class="icon">
			<SkyIconPicker
				:model-value="typeof value === 'string' ? value : ''"
				:options="iconOptions"
				:label="label"
				:placeholder="t('settingsForm.iconDefault')"
				@update:model-value="emit('update', $event)"
			/>
			<button
				v-if="value !== undefined"
				type="button"
				:aria-label="t('settingsForm.useDefaultNamed', { name: label })"
				@click="emit('update', undefined)"
			>
				{{ t("settingsForm.useDefault") }}
			</button>
		</div>

		<template v-else-if="kind === 'named'">
			<label :for="id">{{ label }}</label>
			<ChoiceSelect
				:id="id"
				:value="value"
				:lookup="s['x-widget'] === 'choice' ? lookup : undefined"
				:saved="saved"
				:required="required"
				:invalid="problems.length > 0"
				:described-by="describedBy"
				@choose="emit('update', $event)"
			/>
		</template>

		<template v-else-if="kind === 'text'">
			<label :for="id">{{ label }}</label>
			<input
				:id="id"
				:value="value === undefined ? '' : String(value)"
				:maxlength="s.maxLength"
				:placeholder="s.default === undefined ? '' : shown(s.default)"
				:aria-describedby="describedBy"
				:aria-invalid="problems.length ? true : undefined"
				autocomplete="off"
				spellcheck="false"
				@change="setText(($event.target as HTMLInputElement).value)"
			/>
			<LookupSearch
				v-if="lookup && saved"
				:instance-id="instanceId"
				:kind="lookup"
				:label="t('settingsForm.find')"
				@choose="emit('update', $event.id)"
			/>
		</template>

		<details
			v-else-if="folds"
			class="fold"
			:class="{ problem: problemsBelow }"
			:open="startOpen"
		>
			<summary>
				<span class="fold__title">{{ label }}</span>
				<span class="fold__count">{{
					t("settingsForm.count", { count }, count)
				}}</span>
				<span v-if="problemsBelow" class="fold__problem">{{
					t("settingsForm.hasProblem")
				}}</span>
			</summary>
			<p v-if="description" :id="`${id}-desc`" class="muted">
				{{ description }}
			</p>

			<template v-if="kind === 'list'">
				<div
					v-for="(entry, i) in items"
					:key="i"
					class="entry"
					:class="{ 'entry--details': typeof entry === 'object' }"
				>
					<SchemaField
						:schema="s.items!"
						:value="entry"
						:label="itemTitle"
						:path="`${path}/${i}`"
						v-bind="shared"
						item
						required
						@update="setItem(i, $event)"
					/>
					<button
						type="button"
						:aria-label="
							t('settingsForm.removeNamed', { name: entryName(entry, i) })
						"
						@click="setItem(i, undefined)"
					>
						{{ t("settingsForm.remove") }}
					</button>
				</div>
				<button
					type="button"
					:aria-label="t('settingsForm.addNamed', { name: itemTitle })"
					@click="addItem"
				>
					{{ t("settingsForm.add") }}
				</button>
			</template>

			<template v-else-if="kind === 'map'">
				<div v-for="(v, key) in record" :key="key" class="entry">
					<SchemaField
						:schema="s.additionalProperties as JsonSchema"
						:value="v"
						:label="String(key)"
						:path="`${path}/${key}`"
						v-bind="shared"
						required
						@update="setKey(String(key), $event)"
					/>
					<button
						type="button"
						:aria-label="t('settingsForm.removeNamed', { name: String(key) })"
						@click="setKey(String(key), undefined)"
					>
						{{ t("settingsForm.remove") }}
					</button>
				</div>
				<div class="entry">
					<div class="schema-field">
						<label :for="`${id}-key`">{{ t("settingsForm.newKey") }}</label>
						<input
							:id="`${id}-key`"
							v-model="newKey"
							autocomplete="off"
							spellcheck="false"
							@keydown.enter.prevent="addKey"
						/>
					</div>
					<button
						type="button"
						:aria-label="t('settingsForm.addNamed', { name: label })"
						@click="addKey"
					>
						{{ t("settingsForm.add") }}
					</button>
				</div>
			</template>

			<template v-else>
				<SchemaField
					v-for="[name, sub] in plain"
					:key="name"
					v-bind="propertyField(name, sub)"
					@update="setKey(name, $event)"
				/>
			</template>
		</details>

		<component
			:is="path === '' ? 'div' : 'fieldset'"
			v-else-if="kind === 'object'"
			class="group"
		>
			<legend v-if="path !== ''" class="visually-hidden">{{ label }}</legend>
			<SchemaField
				v-for="[name, sub] in plain"
				:key="name"
				v-bind="propertyField(name, sub)"
				@update="setKey(name, $event)"
			/>
			<details
				v-if="advanced.length"
				class="fold"
				:class="{ problem: advancedProblem }"
				:open="advancedOpen"
			>
				<summary>
					<span class="fold__title">{{ t("settingsForm.advanced") }}</span>
					<span v-if="advancedProblem" class="fold__problem">{{
						t("settingsForm.hasProblem")
					}}</span>
				</summary>
				<SchemaField
					v-for="[name, sub] in advanced"
					:key="name"
					v-bind="propertyField(name, sub)"
					@update="setKey(name, $event)"
				/>
			</details>
		</component>

		<template v-else>
			<label :for="id">{{ label }}</label>
			<textarea
				:id="id"
				:value="jsonText"
				spellcheck="false"
				:aria-describedby="describedBy"
				:aria-invalid="jsonError || problems.length ? true : undefined"
				@change="setJson(($event.target as HTMLTextAreaElement).value)"
			/>
			<p v-if="jsonError" class="error">{{ t("settingsForm.badJson") }}</p>
		</template>

		<p
			v-if="
				description &&
				[
					'choice',
					'switch',
					'number',
					'text',
					'icon',
					'named',
					'json',
				].includes(kind)
			"
			:id="`${id}-desc`"
			class="muted"
		>
			{{ description }}
		</p>
		<p v-if="problems.length" :id="`${id}-err`" class="error">
			{{ problems.join(" ") }}
		</p>
	</div>
</template>

<style scoped>
.schema-field {
	margin-block-end: 0.75rem;
}
.schema-field > label,
.schema-field > .switch > label {
	font-weight: 600;
}
.schema-field > label {
	display: block;
	margin-block-end: 0.25rem;
}
.schema-field > .muted,
.schema-field > .error {
	margin-block: 0.25rem 0;
}
.switch {
	display: flex;
	align-items: center;
	gap: 0.5rem;
}
.switch > label {
	margin: 0;
}
.switch input {
	inline-size: 1.25rem;
	block-size: 1.25rem;
}
.entry {
	display: flex;
	flex-wrap: wrap;
	align-items: flex-end;
	gap: 0.5rem;
}
.entry > .schema-field {
	flex: 1 1 16rem;
}
.entry--details {
	border-inline-start: 3px solid var(--sky-border);
	padding-inline-start: 0.75rem;
	margin-block-end: 0.75rem;
}
.group {
	border: none;
	padding: 0;
	margin: 0;
}
.icon {
	display: flex;
	flex-wrap: wrap;
	align-items: flex-end;
	gap: 0 0.5rem;
}
/* As wide as the other settings, so its options open in columns as on the Apps page. */
.icon > .sky-icon-picker {
	flex: 1 1 20rem;
}
.fold__count {
	font-weight: normal;
	opacity: 0.8;
}
.fold__problem {
	color: var(--sky-danger, #b3261e);
	font-weight: 600;
}
</style>
