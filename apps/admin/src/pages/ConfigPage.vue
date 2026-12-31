<script setup lang="ts">
/**
 * Configuration (R5): config.jsonc as forms, a raw JSONC editor validated by the hub, history
 * with restore, and the panel's display settings. Each instance's service URL, secrets and Test
 * connection are on the Credentials page; secrets never go here: the hub refuses them.
 *
 * Every section folds away, and one with changes that are not saved yet is marked, even folded.
 * While anything is unsaved, a bar at the bottom says what and offers Save and Discard, and the
 * console asks before leaving the page (guard.ts).
 */
import { computed, onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import { op } from "../api";
import { useUnsavedGuard } from "../guard";
import { formatBytes, formatTime, messageLines } from "../i18n";
import { useRestart } from "../restart";
import { copy, message, useAction, useOp } from "../use";
import type { Settings } from "@skyhold/core";
import type {
	ConfigSaved,
	HostConfig,
	PluginEntry,
} from "@skyhold/shell/admin-contract";
import { messagesFor } from "../pluginText";
import ConfigSection from "./ConfigSection.vue";
import ConnectionPanel from "./ConnectionPanel.vue";
import DisplayPowerFields from "./DisplayPowerFields.vue";
import NotificationFields from "./NotificationFields.vue";
import InstanceAccess from "./InstanceAccess.vue";
import InstanceLevel from "./InstanceLevel.vue";
import InstanceMemory from "./InstanceMemory.vue";
import SettingsForm from "./SettingsForm.vue";
import SoundSettings from "./SoundSettings.vue";
import SpecialThemeFields from "./SpecialThemeFields.vue";
import TransitSettings from "./TransitSettings.vue";

/** A save's answer: what changed, and the keys set or cleared, as instance/name. */
type SaveResult = ConfigSaved & { keys?: string[] };
const DISPLAY_FIELDS = [
	"theme",
	"specialTheme",
	"specialThemeYearly",
	"locale",
	"timeZone",
	"highContrast",
	"reducedMotion",
	"audioProcessing",
	"remoteResumeMin",
	"noticeTopPct",
	"mqttNowPlayingTitles",
	"assistantWords",
	"assistantMedia",
] as const;
/** The panel's display settings this page edits, as saved. */
type Display = Partial<Pick<Settings, (typeof DISPLAY_FIELDS)[number]>>;

const { t, locale } = useI18n();
const read = useOp("config.read");
const history = useOp("config.history");
const draft = ref<HostConfig>({});
const pluginText = reactive<Record<string, string>>({});
const grantsText = reactive<Record<string, string>>({});
const raw = ref("");
const allowlistEntry = ref("");
const adminAllowFrom = ref("");
const save = useAction();
const lastSave = ref<SaveResult | null>(null);
const added = reactive({ plugin: "home-assistant", instanceId: "" });
/** Instances added since loading: shown unfolded. */
const fresh = reactive(new Set<string>());
/** Each instance's keys and what the service needs: write-only, so values never come back. */
const keyStatus = useOp("credentials.status");
/** Keys typed but not saved, per instance: a value, or null to clear. Saved with the page. */
const pendingKeys = reactive<Record<string, Record<string, string | null>>>({});
/** The keys to send with a save: those typed or cleared, for instances being kept. */
function keyChanges(
	config: HostConfig,
): Record<string, Record<string, string | null>> | undefined {
	const kept = new Set((config.plugins ?? []).map((p) => p.instanceId));
	const out: Record<string, Record<string, string | null>> = {};
	for (const [id, keys] of Object.entries(pendingKeys)) {
		if (!kept.has(id)) continue;
		const changed = Object.fromEntries(
			Object.entries(keys).filter(([, v]) => v === null || !!v),
		);
		if (Object.keys(changed).length) out[id] = changed;
	}
	return Object.keys(out).length ? out : undefined;
}
const keysPending = (id: string) =>
	Object.values(pendingKeys[id] ?? {}).some((v) => v === null || !!v);
/** A setting as the hub would start the instance: from its variable, the URL field or the form. */
function settingOf(p: PluginEntry, name: string): string {
	const variable = p.settingsFromEnv?.[name];
	if (variable) return read.data.value?.envUrls?.[variable] ?? "";
	if (name === "url")
		return typeof p.settings?.url === "string" ? p.settings.url : "";
	try {
		const v = (
			JSON.parse(pluginText[p.instanceId] || "{}") as Record<string, unknown>
		)[name];
		return typeof v === "string" ? v : "";
	} catch {
		return "";
	}
}
/** Open an instance's Connection and keys and move focus there. */
function openConnection(instanceId: string) {
	const part = document.querySelector<HTMLDetailsElement>(
		`[data-instance="${CSS.escape(instanceId)}"] [data-part="connection"]`,
	);
	if (!part) return;
	part.open = true;
	part.querySelector("summary")?.focus();
	part.scrollIntoView({ block: "start" });
}
/** A URL typed on the Connection fold: into the draft, no longer from its variable. */
function setSetting(
	p: PluginEntry,
	name: string,
	value: string,
	move: boolean,
) {
	if (move && p.settingsFromEnv?.[name]) {
		const { [name]: _gone, ...rest } = p.settingsFromEnv;
		if (Object.keys(rest).length) p.settingsFromEnv = rest;
		else delete p.settingsFromEnv;
	}
	if (name === "url") {
		const { url: _old, ...rest } = p.settings ?? {};
		p.settings = value ? { ...rest, url: value } : rest;
		return;
	}
	let settings: Record<string, unknown>;
	try {
		settings = JSON.parse(pluginText[p.instanceId] || "{}") as Record<
			string,
			unknown
		>;
	} catch {
		return;
	}
	if (value) settings[name] = value;
	else delete settings[name];
	pluginText[p.instanceId] = JSON.stringify(settings, null, 2);
}

/** What was last loaded from the hub, to compare the forms with. */
const saved = ref<{
	config: HostConfig;
	pluginText: Record<string, string>;
	grantsText: Record<string, string>;
	allowFrom: string;
	display: Display;
} | null>(null);

async function load() {
	await Promise.all([read.load(), history.load()]);
	const r = read.data.value;
	if (!r) return;
	raw.value = r.text;
	draft.value = copy(r.config ?? {});
	for (const key of Object.keys(pluginText)) delete pluginText[key];
	for (const key of Object.keys(grantsText)) delete grantsText[key];
	for (const key of Object.keys(pendingKeys)) delete pendingKeys[key];
	void keyStatus.load();
	fresh.clear();
	for (const p of draft.value.plugins ?? []) {
		const { url: _url, ...rest } = p.settings ?? {};
		pluginText[p.instanceId] = JSON.stringify(rest, null, 2);
		grantsText[p.instanceId] = (p.grants ?? []).join(", ");
	}
	adminAllowFrom.value = (
		(draft.value.admin?.allowFrom as string[]) ?? ["local"]
	).join(", ");
	const choices = pluginChoices.value;
	if (choices.length && !choices.some((c) => c.value === added.plugin))
		added.plugin = choices[0]!.value;
	saved.value = {
		config: copy(draft.value),
		pluginText: { ...pluginText },
		grantsText: { ...grantsText },
		allowFrom: adminAllowFrom.value,
		display: saved.value?.display ?? {},
	};
}

// Display settings (settings.core), without the settings PIN. Saved separately.
const display = useOp("settings.read");
const displayAction = useAction();
/** Where notifications open on the panel: null is just above the dock. */
const noticeAboveDock = computed({
	get: () => display.data.value?.noticeTopPct == null,
	set: (on: boolean) => {
		if (display.data.value) display.data.value.noticeTopPct = on ? null : 50;
	},
});
async function loadDisplay() {
	await display.load();
	if (saved.value && display.data.value)
		saved.value.display = pickDisplay(display.data.value);
}
/** A copy, so editing the form's nested values does not change the saved one too. */
const pickDisplay = (d: Display): Display =>
	JSON.parse(
		JSON.stringify(
			Object.fromEntries(
				DISPLAY_FIELDS.filter((k) => d[k] !== undefined).map((k) => [k, d[k]]),
			),
		),
	) as Display;
onMounted(async () => {
	await load();
	await loadDisplay();
});

const mqttOn = computed({
	get: () => !!draft.value.mqtt,
	set: (on) => {
		if (on) draft.value.mqtt ??= { url: "mqtt://" };
		else delete draft.value.mqtt;
	},
});

// ---- What is not saved ---------------------------------------------------------------------

/**
 * A comparable form of a value: keys sorted, and empty values (undefined, "", false, empty
 * lists) left out, so ticking a box and unticking it again is not a change.
 */
function canon(value: unknown): string {
	const clean = (v: unknown): unknown => {
		if (Array.isArray(v)) return v.map(clean);
		if (v && typeof v === "object")
			return Object.fromEntries(
				Object.keys(v)
					.sort()
					.map((k) => [k, clean((v as Record<string, unknown>)[k])])
					.filter(
						([, x]) =>
							x !== undefined &&
							x !== "" &&
							x !== false &&
							!(Array.isArray(x) && x.length === 0),
					),
			);
		return v;
	};
	return JSON.stringify(clean(value) ?? null);
}

const hubChanged = computed(
	() =>
		!!saved.value &&
		((draft.value.instanceId || "") !== (saved.value.config.instanceId || "") ||
			!!draft.value.experimental !== !!saved.value.config.experimental),
);
/** Instances the forms show: an experimental plugin's stay in the file, unshown, while it is off. */
const shownPlugins = computed(() => {
	const hidden = new Set(read.data.value?.hidden ?? []);
	return (draft.value.plugins ?? []).filter((p) => !hidden.has(p.instanceId));
});
/** An MQTT topic setting; left empty, it is removed and the default applies. */
const topicSetting = (key: "baseTopic" | "discoveryPrefix") =>
	computed({
		get: () => draft.value.mqtt?.[key] ?? "",
		set: (value: string) => {
			const m = draft.value.mqtt;
			if (!m) return;
			if (value.trim()) m[key] = value.trim();
			else delete m[key];
		},
	});
const baseTopic = topicSetting("baseTopic");
const discoveryPrefix = topicSetting("discoveryPrefix");
/** On unless turned off, as the hub reads it. */
const discoveryOn = computed({
	get: () => draft.value.mqtt?.homeAssistantDiscovery !== false,
	set: (on: boolean) => {
		if (draft.value.mqtt) draft.value.mqtt.homeAssistantDiscovery = on;
	},
});
const mqttChanged = computed(
	() =>
		!!saved.value &&
		(canon(draft.value.mqtt) !== canon(saved.value.config.mqtt) ||
			allowlistEntry.value.trim() !== ""),
);
/** A plugin's own text in the admin remote's language, else none (en-GB is the manifest's). */
function pluginMessagesFor(plugin: string): Record<string, unknown> {
	return messagesFor(read.data.value?.pluginMessages?.[plugin], locale.value);
}
/** The memory figures an instance uses unless overridden: its plugin's, as the hub works them out. */
function declaredMemory(p: PluginEntry): { limitMb?: number; warnMb?: number } {
	const d = read.data.value?.memory?.[p.plugin];
	if (!d) return {};
	const limitMb = p.memory?.limitMb ?? d.limitMb;
	const percent = draft.value.pluginMemoryWarnPercent ?? 80;
	return {
		limitMb: d.limitMb,
		warnMb:
			d.warnMb !== undefined && d.warnMb < limitMb
				? d.warnMb
				: Math.round((limitMb * percent) / 100),
	};
}
function setWarnPercent(raw: string) {
	const n = Number(raw);
	if (raw.trim() === "" || !Number.isFinite(n))
		delete draft.value.pluginMemoryWarnPercent;
	else draft.value.pluginMemoryWarnPercent = Math.round(n);
}
/** An instance as the forms describe it, for comparing; the URL is on the Credentials page. */
function pluginState(
	p: PluginEntry,
	text: Record<string, string>,
	grants: Record<string, string>,
) {
	return canon({
		plugin: p.plugin,
		enabled: p.enabled === false ? "off" : "on",
		settings: text[p.instanceId] ?? "",
		grants: grants[p.instanceId] ?? "",
		memory: p.memory ?? {},
		level: p.level ?? 100,
		settingsFromEnv: p.settingsFromEnv ?? {},
		url: p.settings?.url ?? "",
	});
}
function pluginChanged(p: PluginEntry): boolean {
	const s = saved.value;
	if (!s) return false;
	const before = s.config.plugins?.find((x) => x.instanceId === p.instanceId);
	if (!before) return true;
	if (keysPending(p.instanceId)) return true;
	return (
		pluginState(p, pluginText, grantsText) !==
		pluginState(before, s.pluginText, s.grantsText)
	);
}
const removedInstances = computed(() => {
	const now = new Set((draft.value.plugins ?? []).map((p) => p.instanceId));
	return (saved.value?.config.plugins ?? [])
		.map((p) => p.instanceId)
		.filter((id) => !now.has(id));
});
const pluginsChanged = computed(
	() =>
		removedInstances.value.length > 0 ||
		(draft.value.plugins ?? []).some(pluginChanged),
);
// canon() leaves out false, which here means "never", so the section is compared as written.
const powerChanged = computed(
	() =>
		!!saved.value &&
		JSON.stringify(
			draft.value.displayPower ?? {},
			Object.keys(draft.value.displayPower ?? {}).sort(),
		) !==
			JSON.stringify(
				saved.value.config.displayPower ?? {},
				Object.keys(saved.value.config.displayPower ?? {}).sort(),
			),
);
/** JSON with keys sorted at every level, keeping false (canon() leaves it out). */
function sortedJson(value: unknown): string {
	return JSON.stringify(value, (_key, v: unknown) =>
		v && typeof v === "object" && !Array.isArray(v)
			? Object.fromEntries(
					Object.entries(v).sort(([a], [b]) => a.localeCompare(b)),
				)
			: v,
	);
}
// False here means "never time out", so canon() cannot compare it.
const notificationsChanged = computed(
	() =>
		!!saved.value &&
		sortedJson(draft.value.notifications ?? {}) !==
			sortedJson(saved.value.config.notifications ?? {}),
);
const adminChanged = computed(
	() =>
		!!saved.value &&
		canon(adminAllowFrom.value.split(",").map((x) => x.trim())) !==
			canon(saved.value.allowFrom.split(",").map((x) => x.trim())),
);
const displayChanged = computed(
	() =>
		!!saved.value &&
		!!display.data.value &&
		canon(pickDisplay(display.data.value)) !== canon(saved.value.display),
);
const rawChanged = computed(
	() => !!read.data.value && raw.value !== read.data.value.text,
);
const formsChanged = computed(
	() =>
		hubChanged.value ||
		mqttChanged.value ||
		pluginsChanged.value ||
		powerChanged.value ||
		notificationsChanged.value ||
		adminChanged.value,
);
/** Names of the sections with unsaved changes, for the save bar. */
const unsavedSections = computed(() =>
	[
		hubChanged.value && t("config.hub"),
		mqttChanged.value && t("config.mqtt"),
		pluginsChanged.value && t("config.plugins"),
		powerChanged.value && t("config.power"),
		notificationsChanged.value && t("config.notifications.title"),
		adminChanged.value && t("config.admin"),
		displayChanged.value && t("config.display"),
		rawChanged.value && t("config.raw"),
	].filter((x): x is string => !!x),
);
const anyChanged = computed(() => unsavedSections.value.length > 0);
useUnsavedGuard(anyChanged);

// ---- Saving ----------------------------------------------------------------------------------

/** Build the configuration from the forms; throws a message when a field is not valid. */
function assemble(): HostConfig {
	const next = copy(draft.value);
	if (next.instanceId === "") delete next.instanceId;
	if (!next.experimental) delete next.experimental;
	for (const p of next.plugins ?? []) {
		let rest: Record<string, unknown>;
		try {
			rest = JSON.parse(pluginText[p.instanceId] || "{}");
		} catch {
			throw new Error(t("config.badJson", { instance: p.instanceId }));
		}
		const url = p.settings?.url;
		p.settings = {
			...rest,
			...(url !== undefined && url !== "" ? { url } : {}),
		};
		const grants = (grantsText[p.instanceId] ?? "")
			.split(",")
			.map((g) => g.trim())
			.filter(Boolean);
		if (grants.length) p.grants = grants;
		else delete p.grants;
	}
	const power = next.displayPower;
	if (power) {
		if (power.activity && power.activity.length === 0)
			throw new Error(t("config.powerNoActivity"));
		const minutes = (m: unknown) =>
			m === undefined ||
			m === false ||
			(typeof m === "number" && m >= 1 && m <= 1440);
		if (!minutes(power.offAfterMinutes) || !minutes(power.dimAfterMinutes))
			throw new Error(t("config.powerBadMinutes"));
		if (
			power.dimBrightness !== undefined &&
			!(
				Number.isInteger(power.dimBrightness) &&
				power.dimBrightness >= 1 &&
				power.dimBrightness <= 99
			)
		)
			throw new Error(t("config.powerBadBrightness"));
		const guard = power.wakeGuardSeconds;
		if (
			guard !== undefined &&
			!(typeof guard === "number" && guard >= 0 && guard <= 10)
		)
			throw new Error(t("config.powerBadWakeGuard"));
	}
	// The hub checks these too; this says so before the round trip.
	const UNIT_S = { s: 1, m: 60, h: 3600 } as const;
	for (const v of [
		...Object.values(next.notifications?.timeouts ?? {}),
		...Object.values(next.notifications?.alarms ?? {}),
	]) {
		if (v === false) continue;
		const m = /^([1-9][0-9]{0,4})([smh])$/.exec(v);
		if (!m || Number(m[1]) * UNIT_S[m[2] as keyof typeof UNIT_S] > 86_400)
			throw new Error(t("config.notifications.badValue"));
	}
	const allowFrom = adminAllowFrom.value
		.split(",")
		.map((x) => x.trim())
		.filter(Boolean);
	if (
		allowFrom.length &&
		!(
			allowFrom.length === 1 &&
			allowFrom[0] === "local" &&
			!next.admin?.allowFrom
		)
	) {
		next.admin = { ...next.admin, allowFrom };
	}
	return next;
}

function report(r: SaveResult | undefined) {
	if (!r) return "";
	lastSave.value = r;
	const keys = r.keys?.length ?? 0;
	return r.changed.length || keys
		? t("config.saved", { count: r.changed.length + keys })
		: t("config.noChanges");
}

async function saveForms(): Promise<boolean> {
	let config: HostConfig;
	try {
		config = assemble();
	} catch (e) {
		save.error.value = message(e);
		return false;
	}
	const r = await save.run(
		() =>
			op("config.update", {
				revision: read.data.value!.revision,
				config,
				...(keyChanges(config) ? { credentials: keyChanges(config) } : {}),
			}),
		report,
	);
	if (r) await load();
	return !!r;
}
async function saveDisplay(): Promise<boolean> {
	const d = display.data.value;
	if (!d) return false;
	const r = await displayAction.run(
		() => op("settings.update", pickDisplay(d)),
		() => t("config.displaySaved"),
	);
	if (r !== undefined && saved.value) saved.value.display = pickDisplay(d);
	return r !== undefined;
}
/** The save bar: the forms and the display settings, whichever changed. */
async function saveAll() {
	if (formsChanged.value && !(await saveForms())) return;
	if (displayChanged.value) await saveDisplay();
}
async function discard() {
	save.error.value = "";
	await load();
	await loadDisplay();
}
async function saveRaw() {
	const r = await save.run(
		() =>
			op("config.update", {
				revision: read.data.value!.revision,
				text: raw.value,
			}),
		report,
	);
	if (r) await load();
}
async function restore(name: string) {
	const r = await save.run(
		() =>
			op("config.restore", {
				name,
				revision: read.data.value!.revision,
			}),
		report,
	);
	if (r) await load();
}
const restarted = useRestart();
const restartNow = () =>
	save.run(
		() => op("system.restart").then(restarted.reloadWhenBack),
		() => t("system.restarting"),
	);

/**
 * What can be added: each bundled plugin, and for a declarative one each of its declarations
 * (YouTube or Kids TV), since an instance keeps the one it starts with.
 */
const pluginChoices = computed(() => {
	const r = read.data.value;
	return (r?.plugins ?? []).flatMap((id) => {
		const decls = r?.declarations?.[id] ?? [];
		return decls.length > 1
			? decls.map((d) => ({
					value: `${id}#${d.key}`,
					label: t("config.pluginDeclaration", { plugin: id, name: d.name }),
				}))
			: [{ value: id, label: id }];
	});
});

function addInstance() {
	const id = added.instanceId.trim();
	if (
		!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) ||
		draft.value.plugins?.some((p) => p.instanceId === id)
	) {
		save.error.value = t("config.badInstanceId");
		return;
	}
	// A choice is a plugin id, or for a declarative plugin "<plugin>#<declaration>".
	const [plugin, declaration] = added.plugin.split("#") as [string, string?];
	// Only a new instance starts from the plugin's defaults; an existing one keeps its own.
	const defaults = copy(read.data.value?.defaults?.[plugin] ?? {});
	// The declaration is fixed once the instance starts (ADR-033).
	if (declaration) defaults.declaration = declaration;
	// A declaration with a mobile site shows the choice, off (ADR-033).
	const decls = read.data.value?.declarations?.[plugin] ?? [];
	const chosen = declaration
		? decls.find((d) => d.key === declaration)
		: decls[0];
	if (chosen?.mobileSite) defaults.mobileSite = false;
	(draft.value.plugins ??= []).push({
		instanceId: id,
		plugin,
		enabled: false,
		settings: defaults,
	});
	pluginText[id] = JSON.stringify(defaults, null, 2);
	grantsText[id] = "";
	fresh.add(id);
	added.instanceId = "";
}
function removeInstance(id: string) {
	delete pendingKeys[id];
	draft.value.plugins = draft.value.plugins?.filter((p) => p.instanceId !== id);
}
function addAllow() {
	const v = allowlistEntry.value.trim();
	if (!v || !draft.value.mqtt) return;
	(draft.value.mqtt.alarmAllowlist ??= []).push(v);
	allowlistEntry.value = "";
}
</script>

<template>
	<h1>{{ t("nav.config") }}</h1>
	<p class="muted">{{ t("config.intro") }}</p>
	<p v-if="read.error.value" class="error">{{ read.error.value }}</p>
	<p v-if="read.data.value?.problems.length" class="banner">
		{{ t("config.fileProblems") }}
		<span
			v-for="line in read.data.value.messages?.length
				? messageLines(read.data.value.messages)
				: read.data.value.problems"
			:key="line"
			class="line"
			>{{ line }}</span
		>
	</p>
	<template v-if="read.data.value">
		<ConfigSection :title="t('config.hub')" :changed="hubChanged" open>
			<label>
				<span>{{ t("config.instanceId") }}</span>
				<input v-model="draft.instanceId" pattern="[A-Za-z0-9_-]{1,64}" />
			</label>
			<label>
				<input v-model="draft.experimental" type="checkbox" data-experimental />
				{{ t("config.experimental") }}
			</label>
			<p class="muted">{{ t("config.experimentalHint") }}</p>
			<label>
				<span>{{ t("config.memory.warnPercent") }}</span>
				<input
					type="number"
					min="10"
					max="100"
					placeholder="80"
					:value="draft.pluginMemoryWarnPercent ?? ''"
					data-memory-percent
					@change="setWarnPercent(($event.target as HTMLInputElement).value)"
				/>
			</label>
			<p
				v-if="draft.experimental && !saved?.config.experimental"
				class="banner"
			>
				{{ t("config.experimentalWarning") }}
			</p>
		</ConfigSection>

		<ConfigSection :title="t('config.mqtt')" :changed="mqttChanged" open>
			<label
				><input v-model="mqttOn" type="checkbox" />
				{{ t("config.mqttOn") }}</label
			>
			<template v-if="draft.mqtt">
				<label>
					<span>{{ t("config.mqttUrl") }}</span>
					<input v-model="draft.mqtt.url" />
				</label>
				<label>
					<span>{{ t("config.mqttUsername") }}</span>
					<input v-model="draft.mqtt.username" autocomplete="off" />
				</label>
				<p class="muted">{{ t("config.mqttPassword") }}</p>
				<label>
					<input v-model="discoveryOn" type="checkbox" />
					{{ t("config.discovery") }}
				</label>
				<label v-if="discoveryOn">
					<span>{{ t("config.discoveryPrefix") }}</span>
					<input
						v-model.lazy="discoveryPrefix"
						placeholder="homeassistant"
						autocomplete="off"
					/>
				</label>
				<label>
					<span>{{ t("config.baseTopic") }}</span>
					<input
						v-model.lazy="baseTopic"
						placeholder="skyhold"
						autocomplete="off"
					/>
				</label>
				<p class="muted">{{ t("config.topicsHint") }}</p>
				<h3>{{ t("config.allowlist") }}</h3>
				<p class="muted">{{ t("config.allowlistWhy") }}</p>
				<ul>
					<li v-for="(user, i) in draft.mqtt.alarmAllowlist ?? []" :key="user">
						<span class="mono">{{ user }}</span>
						<button
							type="button"
							@click="draft.mqtt.alarmAllowlist!.splice(i, 1)"
						>
							{{ t("common.remove") }}
						</button>
					</li>
				</ul>
				<label>
					<span>{{ t("config.allowlistAdd") }}</span>
					<input v-model="allowlistEntry" pattern="[A-Za-z0-9_.-]{1,64}" />
				</label>
				<button type="button" @click="addAllow">{{ t("common.add") }}</button>
				<label>
					<input v-model="draft.mqtt.allowUnidentifiedAlarms" type="checkbox" />
					{{ t("config.unidentified") }}
				</label>
				<p v-if="draft.mqtt.allowUnidentifiedAlarms" class="banner">
					{{ t("config.unidentifiedWarning") }}
				</p>
			</template>
		</ConfigSection>

		<ConfigSection :title="t('config.plugins')" :changed="pluginsChanged" open>
			<p v-if="removedInstances.length" class="banner">
				{{ t("config.removedUnsaved", { ids: removedInstances.join(", ") }) }}
			</p>
			<details
				v-for="p in shownPlugins"
				:key="p.instanceId"
				class="card instance"
				:class="{ changed: pluginChanged(p) }"
				:open="fresh.has(p.instanceId)"
				:data-instance="p.instanceId"
			>
				<summary>
					<h3>
						<span class="mono">{{ p.instanceId }}</span>
						<span class="muted"> ({{ p.plugin }})</span>
					</h3>
					<span class="muted">{{
						p.enabled === false ? t("config.off") : t("config.on")
					}}</span>
					<span v-if="pluginChanged(p)" class="unsaved">{{
						fresh.has(p.instanceId) ? t("config.new") : t("config.unsaved")
					}}</span>
				</summary>
				<label>
					<input
						type="checkbox"
						:checked="p.enabled !== false"
						@change="p.enabled = ($event.target as HTMLInputElement).checked"
					/>
					{{ t("config.enabled") }}
				</label>
				<details
					class="fold"
					:open="fresh.has(p.instanceId) || undefined"
					data-part="connection"
				>
					<summary>
						{{ t("config.parts.connection") }}
						<span v-if="keysPending(p.instanceId)" class="unsaved">{{
							t("connection.keysUnsaved")
						}}</span>
					</summary>
					<ConnectionPanel
						:pending="pendingKeys[p.instanceId] ?? {}"
						@update:pending="pendingKeys[p.instanceId] = $event"
						:instance-id="p.instanceId"
						:plugin="p.plugin"
						:saved="!fresh.has(p.instanceId)"
						:status="keyStatus.data.value"
						:setting="(name: string) => settingOf(p, name)"
						:from-env="(name: string) => p.settingsFromEnv?.[name]"
						:signs-in="!!read.data.value?.signIn?.[p.plugin]"
						@setting="(name, value, move) => setSetting(p, name, value, move)"
						@changed="keyStatus.load()"
					/>
				</details>
				<details class="fold" open data-part="settings">
					<summary>{{ t("config.parts.settings") }}</summary>
					<TransitSettings
						v-if="p.plugin === 'uk-transit'"
						v-model="pluginText[p.instanceId]!"
						:instance-id="p.instanceId"
						:saved="!fresh.has(p.instanceId)"
						:from-env="Object.keys(p.settingsFromEnv ?? {})"
						@connection="openConnection(p.instanceId)"
					/>
					<SettingsForm
						v-else-if="read.data.value?.settingsSchemas?.[p.plugin]"
						v-model="pluginText[p.instanceId]!"
						:schema="read.data.value.settingsSchemas[p.plugin]!"
						:instance-id="p.instanceId"
						:saved="!fresh.has(p.instanceId)"
						:hidden="[
							...(read.data.value?.urlSettings?.[p.plugin] ?? ['url']),
							...Object.keys(p.settingsFromEnv ?? {}),
						]"
						:messages="pluginMessagesFor(p.plugin)"
					/>
					<template v-else>
						<label :for="`settings-${p.instanceId}`">{{
							t("config.settings")
						}}</label>
						<textarea
							:id="`settings-${p.instanceId}`"
							v-model="pluginText[p.instanceId]"
							spellcheck="false"
						/>
					</template>
				</details>
				<details
					v-if="
						p.plugin === 'uk-transit' ||
						read.data.value?.settingsSchemas?.[p.plugin]
					"
					class="fold"
					data-part="json"
				>
					<summary>{{ t("config.editAsJson") }}</summary>
					<label :for="`json-${p.instanceId}`">{{
						t("config.settings")
					}}</label>
					<textarea
						:id="`json-${p.instanceId}`"
						v-model="pluginText[p.instanceId]"
						spellcheck="false"
					/>
				</details>
				<InstanceAccess
					v-model="grantsText[p.instanceId]"
					:instance-id="p.instanceId"
					:requests="read.data.value?.requests?.[p.plugin] ?? []"
					:voice="read.data.value?.voice?.includes(p.plugin)"
					:network="read.data.value?.network?.[p.instanceId]"
				/>
				<InstanceMemory
					v-model="p.memory"
					:instance-id="p.instanceId"
					:declared="declaredMemory(p)"
				/>
				<InstanceLevel
					v-if="read.data.value?.plays?.includes(p.plugin)"
					v-model="p.level"
					:instance-id="p.instanceId"
					:problem="read.data.value?.soundControl?.[p.instanceId]"
				/>
				<button
					type="button"
					class="danger"
					@click="removeInstance(p.instanceId)"
				>
					{{ t("config.removeInstance") }}
				</button>
			</details>
			<h3>{{ t("config.addInstance") }}</h3>
			<label>
				<span>{{ t("config.plugin") }}</span>
				<select v-model="added.plugin" data-add-plugin>
					<option v-for="c in pluginChoices" :key="c.value" :value="c.value">
						{{ c.label }}
					</option>
				</select>
			</label>
			<label>
				<span>{{ t("config.newInstanceId") }}</span>
				<input v-model="added.instanceId" />
			</label>
			<button type="button" data-add-instance @click="addInstance">
				{{ t("common.add") }}
			</button>
		</ConfigSection>

		<ConfigSection
			:title="t('config.power')"
			:changed="powerChanged"
			data-display-power
			open
		>
			<DisplayPowerFields v-model="draft.displayPower" />
		</ConfigSection>

		<ConfigSection
			:title="t('config.notifications.title')"
			:changed="notificationsChanged"
			data-notifications
			open
		>
			<NotificationFields v-model="draft.notifications" />
		</ConfigSection>

		<ConfigSection :title="t('config.admin')" :changed="adminChanged" open>
			<label>
				<span>{{ t("config.allowFrom") }}</span>
				<input v-model="adminAllowFrom" />
			</label>
			<p class="muted">{{ t("config.allowFromHint") }}</p>
			<p class="muted">{{ t("config.adminRaw") }}</p>
		</ConfigSection>

		<ConfigSection :title="t('config.display')" :changed="displayChanged" open>
			<template v-if="display.data.value">
				<label>
					<span>{{ t("config.theme") }}</span>
					<select v-model="display.data.value.theme">
						<option value="auto">{{ t("config.themes.auto") }}</option>
						<option value="light">{{ t("config.themes.light") }}</option>
						<option value="dark">{{ t("config.themes.dark") }}</option>
					</select>
				</label>
				<SpecialThemeFields
					v-if="
						display.data.value.specialTheme !== undefined ||
						display.data.value.specialThemeYearly
					"
					v-model:look="display.data.value.specialTheme"
					v-model:yearly="display.data.value.specialThemeYearly"
				/>
				<label>
					<span>{{ t("config.locale") }}</span>
					<input v-model="display.data.value.locale" />
				</label>
				<label>
					<span>{{ t("config.timeZone") }}</span>
					<input v-model="display.data.value.timeZone" />
				</label>
				<label
					><input v-model="display.data.value.highContrast" type="checkbox" />
					{{ t("config.highContrast") }}</label
				>
				<label
					><input v-model="display.data.value.reducedMotion" type="checkbox" />
					{{ t("config.reducedMotion") }}</label
				>
				<fieldset
					v-if="display.data.value.noticeTopPct !== undefined"
					class="notice-place"
					data-notice-place
				>
					<legend>{{ t("config.noticePlace.title") }}</legend>
					<label
						><input v-model="noticeAboveDock" type="checkbox" />
						{{ t("config.noticePlace.aboveDock") }}</label
					>
					<label v-if="!noticeAboveDock">
						<span>{{ t("config.noticePlace.fromTop") }}</span>
						<input
							v-model.number="display.data.value.noticeTopPct"
							type="number"
							min="0"
							max="100"
							step="5"
							data-notice-top
						/>
					</label>
					<p v-if="!noticeAboveDock" class="muted">
						{{ t("config.noticePlace.reach") }}
					</p>
				</fieldset>
				<label
					v-if="display.data.value.mqttNowPlayingTitles !== undefined"
					data-mqtt-titles
					><input
						v-model="display.data.value.mqttNowPlayingTitles"
						type="checkbox"
					/>
					{{ t("config.mqttNowPlayingTitles") }}</label
				>
				<template v-if="display.data.value.assistantWords !== undefined">
					<label data-assistant-words
						><input
							v-model="display.data.value.assistantWords"
							type="checkbox"
						/>
						{{ t("config.assistantWords.title") }}</label
					>
					<p class="muted">{{ t("config.assistantWords.hint") }}</p>
				</template>
				<template v-if="display.data.value.assistantMedia !== undefined">
					<label data-assistant-media
						>{{ t("config.assistantMedia.title") }}
						<select v-model="display.data.value.assistantMedia">
							<option value="lowered">
								{{ t("config.assistantMedia.lowered") }}
							</option>
							<option value="muted">
								{{ t("config.assistantMedia.muted") }}
							</option>
						</select></label
					>
					<p class="muted">{{ t("config.assistantMedia.hint") }}</p>
				</template>
				<p class="muted">{{ t("config.displaySeparate") }}</p>
				<p v-if="displayAction.error.value" class="error">
					{{ displayAction.error.value }}
				</p>
				<p v-if="displayAction.result.value" class="ok">
					{{ displayAction.result.value }}
				</p>
			</template>
		</ConfigSection>

		<ConfigSection
			v-if="display.data.value?.audioProcessing"
			:title="t('config.sound.title')"
			:changed="displayChanged"
			data-sound
			open
		>
			<SoundSettings
				v-model:sound="display.data.value.audioProcessing"
				v-model:remote-resume-min="display.data.value.remoteResumeMin"
			/>
		</ConfigSection>

		<div v-if="save.result.value" class="card" role="status">
			<p class="ok">{{ save.result.value }}</p>
			<p v-if="lastSave?.applied.length">
				{{ t("config.applied", { what: lastSave.applied.join(", ") }) }}
			</p>
			<template v-if="lastSave?.restartRequired.length">
				<p class="banner">
					{{
						t("config.restartRequired", {
							what: lastSave.restartRequired.join(", "),
						})
					}}
				</p>
				<button type="button" @click="restartNow">
					{{ t("system.restart") }}
				</button>
			</template>
		</div>

		<ConfigSection :title="t('config.raw')" :changed="rawChanged">
			<p class="muted">{{ t("config.rawHint") }}</p>
			<p v-if="rawChanged && formsChanged" class="banner">
				{{ t("config.rawAndForms") }}
			</p>
			<label>
				<span class="visually-hidden">config.jsonc</span>
				<textarea v-model="raw" spellcheck="false" rows="24" />
			</label>
			<button type="button" :disabled="save.busy.value" @click="saveRaw">
				{{ t("config.saveRaw") }}
			</button>
		</ConfigSection>

		<ConfigSection :title="t('config.history')">
			<p v-if="!history.data.value?.length" class="muted">
				{{ t("config.noHistory") }}
			</p>
			<table v-else>
				<tbody>
					<tr v-for="hEntry in history.data.value" :key="hEntry.name">
						<td>{{ formatTime(hEntry.at) }}</td>
						<td>{{ formatBytes(hEntry.size) }}</td>
						<td>
							<button type="button" @click="restore(hEntry.name)">
								{{ t("config.restore") }}
							</button>
						</td>
					</tr>
				</tbody>
			</table>
		</ConfigSection>

		<div
			v-if="anyChanged || save.error.value"
			class="save-bar"
			role="region"
			:aria-label="t('config.unsavedBar')"
			data-save-bar
		>
			<p v-if="anyChanged">
				<strong>{{ t("config.unsavedBar") }}</strong>
				{{ unsavedSections.join(", ") }}
			</p>
			<p v-if="save.error.value" class="error" role="alert">
				{{ save.error.value }}
			</p>
			<template v-if="formsChanged || displayChanged">
				<button
					type="button"
					class="primary"
					:disabled="save.busy.value"
					@click="saveAll"
				>
					{{ t("config.save") }}
				</button>
			</template>
			<p v-else-if="rawChanged" class="muted">{{ t("config.rawSaveHint") }}</p>
			<button
				v-if="anyChanged"
				type="button"
				:disabled="save.busy.value"
				@click="discard"
			>
				{{ t("config.discard") }}
			</button>
		</div>
	</template>
</template>

<style scoped>
h3 {
	font-size: 1rem;
	margin-block: 0.5rem 0.25rem;
}
</style>
