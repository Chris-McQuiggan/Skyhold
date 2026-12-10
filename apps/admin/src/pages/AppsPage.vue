<script setup lang="ts">
/**
 * Apps (ADR-029): the configured widgets the panel's dock and Apps show, set up only
 * here. Each has a name, an icon and, for each capability its type uses, where its data comes
 * from: the hub's usual source, chosen sources in order of preference (the first that is not down
 * is used, never any other), or for merged capabilities such as lists, every source. Any app can
 * be removed, which also takes it out of the dock. A type's own app is kept as hidden, so it is
 * listed under the Add card and can be added back unchanged. Which apps are in the dock stays on
 * the panel (Settings › Dock). Each app folds away, and one with changes that are not saved is
 * marked, even folded. While anything is unsaved, a bar at the bottom says what and offers Save and
 * Discard, as on the Configuration page.
 */
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import type {
	SourceItem,
	SourceMapping,
	StoredConfiguredWidget,
} from "@skyhold/core";
import type { AppsInstance } from "@skyhold/shell/admin-contract";
import { SkyIconPicker } from "@skyhold/ui-kit";
import { ICONS, iconLabel } from "../icons";
import { op } from "../api";
import { useTypeName } from "../appNames";
import { useUnsavedGuard } from "../guard";
import OrderedList, { type OrderedRow } from "./OrderedList.vue";
import { copy, useAction, useOp } from "../use";

type Mode = "default" | "chosen" | "every";

const { t, tm } = useI18n();
const view = useOp("widgets.read");
const save = useAction();
const draft = ref<StoredConfiguredWidget[]>([]);
const adding = ref("");
const picks = ref<Record<string, string>>({});

async function load() {
	await view.load();
	draft.value = copy(view.data.value?.stored ?? []);
	adding.value = view.data.value?.types[0]?.type ?? "";
}
onMounted(load);

const typeOf = (type: string) =>
	view.data.value?.types.find((x) => x.type === type);
const typeName = useTypeName(() => view.data.value?.types ?? []);
/** Capability ids have dots, so they are looked up whole: a message path would split them. */
const capabilityName = (c: string) =>
	(tm("apps.capabilities") as Record<string, string>)[c] ?? c;
const capabilitiesOf = (type: string) => {
	const x = typeOf(type);
	return x ? [...x.requires, ...(x.optional ?? [])] : [];
};
const isMerged = (c: string) => !!view.data.value?.merged.includes(c);
const isRequired = (type: string, c: string) =>
	!!typeOf(type)?.requires.some((r) => r === c);

/** Every app on the page: the published ones in order, then any added since loading. */
const apps = computed(() => {
	const published = view.data.value?.configured ?? [];
	const out = published
		.filter((c) => c.isDefault || draft.value.some((d) => d.id === c.id))
		.map((c) => ({ id: c.id, type: c.type, isDefault: c.isDefault }));
	for (const d of draft.value)
		if (!out.some((a) => a.id === d.id))
			out.push({ id: d.id, type: d.type, isDefault: d.id === d.type });
	return out.filter(
		(a) => typeOf(a.type) && !(a.isDefault && peek(a.id)?.hidden),
	);
});
/** Types whose own app has been removed, to add back. */
const removedDefaults = computed(() =>
	(view.data.value?.configured ?? [])
		.filter((c) => c.isDefault && peek(c.id)?.hidden && typeOf(c.type))
		.map((c) => ({ id: c.id, type: c.type })),
);

/** The draft entry for an app, created on first change. */
function entry(app: { id: string; type: string }): StoredConfiguredWidget {
	let e = draft.value.find((d) => d.id === app.id);
	if (!e) {
		e = { id: app.id, type: app.type };
		draft.value.push(e);
	}
	return e;
}
const peek = (id: string) => draft.value.find((d) => d.id === id);
const selectedIcon = (app: { id: string; type: string }) =>
	peek(app.id)?.icon ?? typeOf(app.type)?.icon ?? "apps";
const iconOptions = (app: { id: string; type: string }) => {
	const selected = selectedIcon(app);
	return [
		...new Set([typeOf(app.type)?.icon ?? "apps", ...ICONS, selected]),
	].map((icon) => ({ id: icon, label: iconLabel(icon) }));
};

function setName(app: { id: string; type: string }, value: string) {
	const name = value.replace(/\s+/g, " ").trim().slice(0, 60);
	const e = entry(app);
	if (name && name !== typeName(app.type)) e.name = name;
	else delete e.name;
}
function typingName(app: { id: string; type: string }, value: string) {
	const e = entry(app);
	if (value) e.name = value;
	else delete e.name;
}
function setIcon(app: { id: string; type: string }, icon: string) {
	const e = entry(app);
	if (icon && icon !== typeOf(app.type)?.icon) e.icon = icon;
	else delete e.icon;
}

function mapping(id: string, c: string): SourceMapping | undefined {
	return peek(id)?.sources?.[c];
}
function modeOf(id: string, c: string): Mode {
	const m = mapping(id, c);
	if (!m || m.mode === "default") return "default";
	return m.mode === "all" && m.instances.length === 0 ? "every" : "chosen";
}
function listed(id: string, c: string): string[] {
	const m = mapping(id, c);
	return m && m.mode !== "default" ? m.instances : [];
}
/** Instances that provide a capability, and any already listed that no longer do. */
function candidates(id: string, c: string): string[] {
	const providing = (view.data.value?.instances ?? [])
		.filter((i) => i.provides.includes(c))
		.map((i) => i.instanceId);
	return [...new Set([...listed(id, c), ...providing])];
}
function setSources(
	app: { id: string; type: string },
	c: string,
	m: SourceMapping | undefined,
) {
	const e = entry(app);
	const sources = { ...e.sources };
	if (m) sources[c] = m;
	else delete sources[c];
	if (Object.keys(sources).length) e.sources = sources;
	else delete e.sources;
}
const mapped = (c: string, list: string[]): SourceMapping | undefined =>
	!list.length
		? undefined
		: isMerged(c)
			? { mode: "all", instances: list }
			: { mode: "prefer", instances: list };
function setMode(app: { id: string; type: string }, c: string, mode: Mode) {
	if (mode === "default") return setSources(app, c, undefined);
	if (mode === "every")
		return setSources(app, c, { mode: "all", instances: [] });
	const first = candidates(app.id, c)[0];
	// Chosen items' sources stay chosen, so that narrowing the sources drops no item unasked.
	const items = itemsOf(app.id, c);
	const named = [...new Set((items ?? []).map((i) => i.instance))];
	if (named.length) return setSources(app, c, mapped(c, named));
	if (first) setSources(app, c, mapped(c, [first]));
}
function move(
	app: { id: string; type: string },
	c: string,
	i: number,
	by: -1 | 1,
) {
	const list = [...listed(app.id, c)];
	[list[i], list[i + by]] = [list[i + by]!, list[i]!];
	setSources(app, c, mapped(c, list));
}
function addSource(app: { id: string; type: string }, c: string) {
	const key = `${app.id}/${c}`;
	const id = picks.value[key];
	if (!id) return;
	setSources(app, c, mapped(c, [...listed(app.id, c), id]));
	picks.value[key] = "";
}
const removeSource = (
	app: { id: string; type: string },
	c: string,
	id: string,
) =>
	setSources(
		app,
		c,
		mapped(
			c,
			listed(app.id, c).filter((x) => x !== id),
		),
	);

// ---- Items of a glance-only app (ADR-034) ------------------------------------------------------
const isGlance = (type: string) => !!typeOf(type)?.glanceOnly;
const itemsOf = (id: string, c: string): SourceItem[] | undefined =>
	peek(id)?.items?.[c];
const itemKey = (i: SourceItem) => `${i.instance}/${i.id}`;
function setItems(
	app: { id: string; type: string },
	c: string,
	list: SourceItem[] | undefined,
) {
	const e = entry(app);
	const items = { ...e.items };
	if (list) items[c] = list;
	else delete items[c];
	if (Object.keys(items).length) e.items = items;
	else delete e.items;
}
/** The sources a page may take items from now. */
const usesSource = (app: { id: string }, c: string, instance: string) =>
	modeOf(app.id, c) === "chosen"
		? listed(app.id, c).includes(instance)
		: !view.data.value?.instances.find((i) => i.instanceId === instance)
				?.restricted;
const offered = (app: { id: string }, c: string) =>
	(view.data.value?.items?.[c] ?? []).filter((i) =>
		usesSource(app, c, i.instance),
	);
const addable = (app: { id: string }, c: string) => {
	const chosen = new Set((itemsOf(app.id, c) ?? []).map(itemKey));
	return offered(app, c).filter((i) => !chosen.has(itemKey(i)));
};
/** Choosing starts from what is shown now. */
const chooseItems = (
	app: { id: string; type: string },
	c: string,
	mode: string,
) =>
	setItems(
		app,
		c,
		mode === "chosen"
			? offered(app, c)
					.slice(0, 100)
					.map(({ instance, id }) => ({ instance, id }))
			: undefined,
	);
function itemName(c: string, i: SourceItem): string {
	const found = view.data.value?.items?.[c]?.find(
		(o) => itemKey(o) === itemKey(i),
	);
	return found?.name ?? i.id;
}
const itemGone = (app: { id: string }, c: string, i: SourceItem) =>
	!offered(app, c).some((o) => itemKey(o) === itemKey(i));
function moveItem(
	app: { id: string; type: string },
	c: string,
	i: number,
	by: -1 | 1,
) {
	const list = [...(itemsOf(app.id, c) ?? [])];
	[list[i], list[i + by]] = [list[i + by]!, list[i]!];
	setItems(app, c, list);
}
function addItem(app: { id: string; type: string }, c: string) {
	const key = `${app.id}/${c}/item`;
	const found = addable(app, c).find((i) => itemKey(i) === picks.value[key]);
	if (!found) return;
	const { instance, id } = found;
	setItems(app, c, [...(itemsOf(app.id, c) ?? []), { instance, id }]);
	picks.value[key] = "";
}
const removeItem = (
	app: { id: string; type: string },
	c: string,
	item: SourceItem,
) =>
	setItems(
		app,
		c,
		(itemsOf(app.id, c) ?? []).filter((i) => itemKey(i) !== itemKey(item)),
	);
/** Removing a source would drop chosen items: the one to be confirmed, as `app/capability/id`. */
const confirming = ref("");
function dropSource(app: { id: string; type: string }, c: string, id: string) {
	const key = `${app.id}/${c}/${id}`;
	const items = itemsOf(app.id, c);
	if (items?.some((i) => i.instance === id)) {
		if (confirming.value !== key) {
			confirming.value = key;
			return;
		}
		setItems(
			app,
			c,
			items.filter((i) => i.instance !== id),
		);
	}
	confirming.value = "";
	removeSource(app, c, id);
}

const sourceRows = (app: { id: string }, c: string): OrderedRow[] =>
	listed(app.id, c).map((id) => ({
		key: id,
		name: id,
		note: instanceNote(id).replace(/^ \((.*)\)$/, "$1"),
		fixed: listed(app.id, c).length === 1,
		...(confirming.value === `${app.id}/${c}/${id}`
			? { removeLabel: t("apps.removeWithItems") }
			: {}),
	}));
const itemRows = (app: { id: string }, c: string): OrderedRow[] =>
	(itemsOf(app.id, c) ?? []).map((i) => ({
		key: itemKey(i),
		name: itemName(c, i),
		note: i.instance,
		...(itemGone(app, c, i) ? { problem: t("apps.itemGone") } : {}),
	}));
const removeItemKey = (
	app: { id: string; type: string },
	c: string,
	key: string,
) => {
	const item = itemsOf(app.id, c)?.find((i) => itemKey(i) === key);
	if (item) removeItem(app, c, item);
};

function instanceNote(id: string): string {
	const i = view.data.value?.instances.find((x) => x.instanceId === id);
	if (!i) return t("apps.sourceGone");
	const notes = [
		i.status === "down" ? t("apps.sourceDown") : "",
		i.restricted ? t("apps.restricted") : "",
	].filter(Boolean);
	return notes.length ? ` (${notes.join(", ")})` : "";
}

/**
 * Why a capability of an app has no usable source, in words, or "" when it has one: nothing
 * provides it, only restricted instances do (never the usual source), or every chosen or
 * providing instance is gone or not working. Names instances that are configured but not running.
 */
function sourceProblem(app: { id: string; type: string }, c: string): string {
	const v = view.data.value;
	if (!v) return "";
	const what = capabilityName(c);
	const required = isRequired(app.type, c);
	const providing = v.instances.filter((i) => i.provides.includes(c));
	const working = (i: AppsInstance) => i.status !== "down";
	const stopped = v.stopped.length
		? " " +
			t("apps.stoppedHint", {
				instances: v.stopped
					.map((s) =>
						t(s.enabled ? "apps.stoppedNotStarted" : "apps.stoppedOff", {
							name: s.instanceId,
							plugin: s.pluginId,
						}),
					)
					.join(", "),
			})
		: "";
	const mode = modeOf(app.id, c);
	if (mode === "chosen") {
		const listedNow = listed(app.id, c)
			.map((id) => v.instances.find((i) => i.instanceId === id))
			.filter((i): i is AppsInstance => !!i);
		return listedNow.some(working) ? "" : t("apps.chosenNoneWorking", { what });
	}
	const usable =
		mode === "default" ? providing.filter((i) => !i.restricted) : providing;
	if (!providing.length)
		return (
			t(required ? "apps.noProvider" : "apps.noProviderOptional", { what }) +
			stopped
		);
	if (!usable.length) return t("apps.onlyRestricted", { what });
	if (!usable.some(working)) return t("apps.noneWorking", { what });
	return "";
}

/** A type's own app is kept as hidden, with its changes dropped, so it comes back as new. */
function removeDefault(app: { id: string; type: string }) {
	draft.value = draft.value.filter((d) => d.id !== app.id);
	draft.value.push({ id: app.id, type: app.type, hidden: true });
}
function addBack(id: string) {
	draft.value = draft.value.filter((d) => d.id !== id);
}

function addApp() {
	if (!adding.value) return;
	const id = `app-${Date.now().toString(36)}`;
	draft.value.push({ id, type: adding.value });
	fresh.value = new Set([...fresh.value, id]);
}
function removeApp(id: string) {
	draft.value = draft.value.filter((d) => d.id !== id);
}

/** A type's own app with nothing changed is not stored. */
function cleaned(): StoredConfiguredWidget[] {
	return draft.value.filter(
		(d) =>
			!(
				d.id === d.type &&
				!d.name &&
				!d.icon &&
				!d.hidden &&
				!Object.keys(d.sources ?? {}).length &&
				!Object.keys(d.items ?? {}).length
			),
	);
}
/** A value as text, whatever order its keys were set in. */
const canon = (v: unknown): string =>
	JSON.stringify(v, (_key, x: unknown) =>
		x && typeof x === "object" && !Array.isArray(x)
			? Object.fromEntries(
					Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)),
				)
			: x,
	) ?? "";
/** Apps whose stored form would change, removed ones included. */
const changedIds = computed(() => {
	const now = new Map(cleaned().map((d) => [d.id, d]));
	const before = new Map((view.data.value?.stored ?? []).map((d) => [d.id, d]));
	return [...new Set([...before.keys(), ...now.keys()])].filter(
		(id) => canon(now.get(id)) !== canon(before.get(id)),
	);
});
const changed = computed(() => changedIds.value.length > 0);
useUnsavedGuard(changed);
/** What the save bar says: each changed app by name, and whether it is being removed. */
const changedNames = computed(() =>
	changedIds.value.map((id) => {
		const stored = view.data.value?.stored.find((x) => x.id === id);
		const now = peek(id);
		const any = now ?? stored;
		const name = now?.name ?? stored?.name ?? typeName(any?.type ?? id);
		const gone = now ? now.hidden && !stored?.hidden : id !== stored?.type;
		return gone ? t("apps.removing", { name }) : name;
	}),
);
/** Apps added since loading: shown unfolded, and marked as new. */
const fresh = ref(new Set<string>());
const discard = () => {
	draft.value = copy(view.data.value?.stored ?? []);
	fresh.value = new Set();
	confirming.value = "";
	save.error.value = "";
};
// "Saved" goes once something changes again.
watch(changed, (now) => now && (save.result.value = ""));

/** What an app's row says while it is folded: its chosen sources, when there are any. */
function summary(app: { id: string; type: string }): string {
	if (isGlance(app.type)) return t("apps.homeScreen");
	return [
		...new Set(capabilitiesOf(app.type).flatMap((c) => listed(app.id, c))),
	].join(", ");
}
/** What a folded page shows: which sources, and how many chosen items. */
function pageSummary(app: { id: string; type: string }, c: string): string {
	const from = listed(app.id, c).join(", ") || t("apps.sourceEvery");
	const items = itemsOf(app.id, c);
	return items
		? t("apps.pageChosen", { sources: from, count: items.length }, items.length)
		: t("apps.pageAll", { sources: from });
}
/**
 * Something it is set up to use is not working, so it is worth unfolding. An app nothing was ever
 * set up for says "Not set up" instead.
 */
const needsAttention = (app: { id: string; type: string }) =>
	capabilitiesOf(app.type).some((c) => {
		const chosen = modeOf(app.id, c) === "chosen";
		const inUse =
			isRequired(app.type, c) && !!view.data.value?.available.includes(app.id);
		return (chosen || inUse) && !!sourceProblem(app, c);
	});

async function saveAll() {
	const r = await save.run(
		() => op("widgets.update", { widgets: cleaned() }),
		(r) =>
			r.changed.length
				? t("apps.saved", { count: r.changed.length }, r.changed.length)
				: t("apps.noChanges"),
	);
	if (!r) return;
	fresh.value = new Set();
	const said = save.result.value;
	await load();
	save.result.value = said;
}

function status(id: string): string {
	const v = view.data.value;
	if (!v) return "";
	const parts = [
		v.available.includes(id) ||
		isGlance(apps.value.find((a) => a.id === id)?.type ?? "")
			? ""
			: t("apps.notSetUp"),
		v.pinned.includes(id) ? t("apps.inDock") : "",
	].filter(Boolean);
	return parts.join(" · ");
}
</script>

<template>
	<h1>{{ t("nav.apps") }}</h1>
	<p class="muted">{{ t("apps.intro") }}</p>
	<p v-if="view.error.value" class="error">{{ view.error.value }}</p>
	<template v-if="view.data.value">
		<details
			v-for="app in apps"
			:key="app.id"
			class="card section"
			:class="{ changed: changedIds.includes(app.id) }"
			:open="fresh.has(app.id)"
			:data-app-config="app.id"
		>
			<summary>
				<h2>{{ peek(app.id)?.name ?? typeName(app.type) }}</h2>
				<span v-if="peek(app.id)?.name" class="muted">{{
					typeName(app.type)
				}}</span>
				<span v-if="summary(app)" class="muted">{{ summary(app) }}</span>
				<span v-if="status(app.id)" class="muted">{{ status(app.id) }}</span>
				<span v-if="needsAttention(app)" class="apps__attention">{{
					t("apps.needsAttention")
				}}</span>
				<span v-if="changedIds.includes(app.id)" class="unsaved">{{
					fresh.has(app.id) ? t("config.new") : t("config.unsaved")
				}}</span>
			</summary>
			<p v-if="isGlance(app.type)" class="muted">{{ t("apps.glanceOnly") }}</p>
			<p v-if="peek(app.id)?.origin" class="muted">
				{{
					t("apps.fromPlugin", { instance: peek(app.id)!.origin!.instanceId })
				}}
			</p>
			<div class="apps__pair">
				<label>
					<span>{{ t("apps.name") }}</span>
					<input
						:value="peek(app.id)?.name ?? ''"
						:placeholder="typeName(app.type)"
						maxlength="60"
						@input="typingName(app, ($event.target as HTMLInputElement).value)"
						@change="setName(app, ($event.target as HTMLInputElement).value)"
					/>
				</label>
				<div class="apps__icon-picker">
					<SkyIconPicker
						:model-value="selectedIcon(app)"
						:options="iconOptions(app)"
						:label="t('apps.icon')"
						@update:model-value="setIcon(app, $event)"
					/>
				</div>
			</div>

			<component
				:is="isGlance(app.type) ? 'details' : 'fieldset'"
				v-for="c in capabilitiesOf(app.type)"
				:key="c"
				:class="isGlance(app.type) ? 'card instance' : 'apps__sources'"
				:data-sources="c"
			>
				<summary v-if="isGlance(app.type)">
					<h3>{{ capabilityName(c) }}</h3>
					<span class="muted">{{ pageSummary(app, c) }}</span>
				</summary>
				<legend v-else>
					{{ t("apps.sourcesFor", { what: capabilityName(c) }) }}
				</legend>
				<label>
					<span v-if="isGlance(app.type)">{{ t("apps.sources") }}</span>
					<select
						:value="modeOf(app.id, c)"
						:aria-label="capabilityName(c)"
						@change="
							setMode(
								app,
								c,
								($event.target as HTMLSelectElement).value as Mode,
							)
						"
					>
						<option value="default">
							{{
								isGlance(app.type)
									? t("apps.sourceEvery")
									: t("apps.sourceDefault")
							}}
						</option>
						<option value="chosen" :disabled="!candidates(app.id, c).length">
							{{ t("apps.sourceChosen") }}
						</option>
						<option v-if="isMerged(c) && !isGlance(app.type)" value="every">
							{{ t("apps.sourceEvery") }}
						</option>
					</select>
				</label>
				<p v-if="sourceProblem(app, c)" class="banner" :data-source-problem="c">
					{{ sourceProblem(app, c) }}
				</p>
				<template v-if="modeOf(app.id, c) === 'chosen'">
					<p class="muted">
						{{ isMerged(c) ? t("apps.chosenAll") : t("apps.chosenOrder") }}
					</p>
					<OrderedList
						:rows="sourceRows(app, c)"
						:label="t('apps.sourcesFor', { what: capabilityName(c) })"
						data-source-list
						@move="(i, by) => move(app, c, i, by)"
						@remove="(id) => dropSource(app, c, id)"
					/>
					<template
						v-if="
							candidates(app.id, c).some((x) => !listed(app.id, c).includes(x))
						"
					>
						<div class="apps__add">
							<label>
								<span>{{ t("apps.addSource") }}</span>
								<select v-model="picks[`${app.id}/${c}`]">
									<option
										v-for="x in candidates(app.id, c).filter(
											(x) => !listed(app.id, c).includes(x),
										)"
										:key="x"
										:value="x"
									>
										{{ x }}{{ instanceNote(x) }}
									</option>
								</select>
							</label>
							<button type="button" @click="addSource(app, c)">
								{{ t("common.add") }}
							</button>
						</div>
					</template>
				</template>
				<template v-if="isGlance(app.type)">
					<label>
						<span>{{ t("apps.show") }}</span>
						<select
							:value="itemsOf(app.id, c) ? 'chosen' : 'all'"
							:aria-label="t('apps.itemsOf', { what: capabilityName(c) })"
							:data-items="c"
							@change="
								chooseItems(app, c, ($event.target as HTMLSelectElement).value)
							"
						>
							<option value="all">{{ t("apps.itemsAll") }}</option>
							<option value="chosen">{{ t("apps.itemsChosen") }}</option>
						</select>
					</label>
					<template v-if="itemsOf(app.id, c)">
						<p v-if="!itemsOf(app.id, c)!.length" class="muted">
							{{ t("apps.itemsNone") }}
						</p>
						<OrderedList
							v-if="itemsOf(app.id, c)!.length"
							:rows="itemRows(app, c)"
							:label="t('apps.itemsOf', { what: capabilityName(c) })"
							data-item-list
							@move="(i, by) => moveItem(app, c, i, by)"
							@remove="(key) => removeItemKey(app, c, key)"
						/>
						<template v-if="addable(app, c).length">
							<div class="apps__add">
								<label>
									<span>{{ t("apps.addItem") }}</span>
									<select
										v-model="picks[`${app.id}/${c}/item`]"
										:data-add-item="c"
									>
										<option
											v-for="x in addable(app, c)"
											:key="itemKey(x)"
											:value="itemKey(x)"
										>
											{{ x.name }} ({{ x.instance }})
										</option>
									</select>
								</label>
								<button type="button" @click="addItem(app, c)">
									{{ t("common.add") }}
								</button>
							</div>
						</template>
					</template>
				</template>
			</component>

			<button
				v-if="!(app.isDefault && isGlance(app.type))"
				type="button"
				class="danger"
				@click="app.isDefault ? removeDefault(app) : removeApp(app.id)"
			>
				{{ t("apps.remove") }}
			</button>
		</details>

		<section class="card">
			<h2>{{ t("apps.add") }}</h2>
			<p class="muted">{{ t("apps.addHint") }}</p>
			<div class="apps__add">
				<label>
					<span>{{ t("apps.kind") }}</span>
					<select v-model="adding">
						<option
							v-for="x in view.data.value.types"
							:key="x.type"
							:value="x.type"
						>
							{{ typeName(x.type) }}
						</option>
					</select>
				</label>
				<button type="button" @click="addApp">{{ t("common.add") }}</button>
			</div>
			<template v-if="removedDefaults.length">
				<h3>{{ t("apps.removed") }}</h3>
				<p class="muted">{{ t("apps.removedHint") }}</p>
				<ul data-removed-apps>
					<li v-for="app in removedDefaults" :key="app.id">
						{{ typeName(app.type) }}
						<button type="button" @click="addBack(app.id)">
							{{ t("apps.addBack") }}
						</button>
					</li>
				</ul>
			</template>
		</section>

		<div
			v-if="changed"
			class="save-bar"
			role="region"
			:aria-label="t('config.unsavedBar')"
			data-apps-unsaved
		>
			<p>
				<strong>{{ t("config.unsavedBar") }}</strong>
				{{ changedNames.join(", ") }}
				<span v-if="save.error.value" class="apps__error" role="alert">{{
					save.error.value
				}}</span>
			</p>
			<button
				type="button"
				class="primary"
				:disabled="save.busy.value"
				@click="saveAll"
			>
				{{ t("apps.save") }}
			</button>
			<button type="button" :disabled="save.busy.value" @click="discard">
				{{ t("config.discard") }}
			</button>
		</div>
		<div v-else-if="save.result.value" class="save-bar saved">
			<p role="status">{{ save.result.value }}</p>
		</div>
	</template>
</template>

<style scoped>
.card {
	margin-block-end: 0.5rem;
}
.section > summary h2 {
	font-size: 1.05rem;
}
.instance > summary h3 {
	font-size: 1rem;
}
.apps__sources {
	padding: 0.5rem 1rem 0.75rem;
}
.apps__pair {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(min(14rem, 100%), 1fr));
	gap: 0 1rem;
	max-inline-size: 40rem;
}
.apps__icon-picker {
	grid-column: 1 / -1;
}
.apps__attention {
	font-size: 0.85rem;
	font-weight: 600;
	padding: 0.1rem 0.5rem;
	border-radius: 999px;
	background: var(--sky-warning-bg);
	color: var(--sky-warning-text);
}
.apps__error {
	display: block;
	font-weight: 600;
}
.apps__add {
	display: flex;
	align-items: flex-end;
	gap: 0.5rem;
	max-inline-size: 40rem;
}
.apps__add label {
	flex: 1;
	margin: 0;
}
.apps__add button {
	margin: 0;
}
</style>
