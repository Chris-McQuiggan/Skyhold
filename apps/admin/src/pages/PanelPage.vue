<script setup lang="ts">
/**
 * Panel: the household settings the panel also changes in its own Settings (design 4.5, 8,
 * ADR-024, ADR-030), so the administrator can set them without walking to it: the mounting height
 * and reach zones, the dock, timers and skip lengths. Nothing changes on the panel until the page
 * is saved; the last save wins, here or there. Where timers are kept (ADR-049) is chosen only here.
 *
 * Reach zones set by hand are shown, and saved, on the panel's canvas as it is now. The core checks
 * the zones as for the panel: the shared zone must hold the dock, and where a saved layout fits
 * only with scrolling, the page offers to turn it on (`layouts.fitZones`) and save again.
 */
import {
	ALARM_TONES,
	effectiveZones,
	heightAboveFloorCm,
	MAX_PINNED_APPS,
	MOUNTING_LIMITS,
	RECOMMENDED_ADULT_MIN_PX,
	RECOMMENDED_STRETCH_MIN_PX,
	SHARED_MIN_ABOVE_DOCK_PX,
	SKIP_LENGTHS,
	type Mounting,
	type ZoneSpans,
} from "@skyhold/core/panel-settings";
import type { ConfiguredWidget, Settings } from "@skyhold/core";
import type { PanelView } from "@skyhold/shell/admin-contract";
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { ApiError, op } from "../api";
import { useTypeName } from "../appNames";
import { useUnsavedGuard } from "../guard";
import { copy, useAction, useOp } from "../use";
import OrderedList, { type OrderedRow } from "./OrderedList.vue";
import TimerSourceFields from "./TimerSourceFields.vue";

const KEYS = [
	"mounting",
	"reachZones",
	"pinnedApps",
	"showUnavailableApps",
	"timerPresetsMin",
	"timerSound",
	"timerSource",
	"skipBackSec",
	"skipForwardSec",
] as const satisfies ReadonlyArray<keyof Settings>;
/** The settings this page edits. */
type PanelSettings = Pick<Settings, (typeof KEYS)[number]>;
const PRESETS_MAX = 8;
const PRESET_MAX_MIN = 1440;
const ZONE_STEP_PX = 10;

const { t } = useI18n();
const panel = useOp("panel.read");
const apps = useOp("widgets.read");
const save = useAction();
const typeName = useTypeName(() => apps.data.value?.types ?? []);

/** What was saved, as the page shows it, and the page's copy. */
const saved = ref<PanelSettings | null>(null);
const draft = ref<PanelSettings | null>(null);
const presetsText = ref("");
const loadError = ref("");
const needsScrolling = ref(false);

/** Custom zones as they fall on the canvas now, which is how the page shows and saves them. */
function onCanvas(s: PanelSettings, view: PanelView): PanelSettings {
	if (s.reachZones.mode !== "custom" || !view.zones) return s;
	return {
		...s,
		reachZones: {
			mode: "custom",
			stretchBottomPx: view.zones.stretch.bottomPx,
			adultBottomPx: view.zones.adult.bottomPx,
			canvasHeightPx: view.mounting.canvasHeightPx,
		},
	};
}

async function load() {
	loadError.value = "";
	try {
		const [settings] = await Promise.all([
			op("settings.read"),
			panel.load(),
			apps.load(),
		]);
		const view = panel.data.value;
		if (!view) return;
		const picked = Object.fromEntries(
			KEYS.map((k) => [k, settings[k]]),
		) as PanelSettings;
		saved.value = onCanvas(copy(picked), view);
		draft.value = copy(saved.value);
		presetsText.value = saved.value.timerPresetsMin.join(", ");
		needsScrolling.value = false;
	} catch (e) {
		loadError.value = (e as Error).message;
	}
}
onMounted(load);

// ---- Mounting -------------------------------------------------------------------------------
const useDefaults = computed({
	get: () => draft.value?.mounting === null,
	set: (on: boolean) => {
		if (!draft.value || !panel.data.value) return;
		draft.value.mounting = on
			? null
			: {
					topEdgeCm: panel.data.value.mounting.topEdgeCm,
					activeHeightCm: panel.data.value.mounting.activeHeightCm,
				};
	},
});
/** The mounting the draft would put in effect. */
const mounting = computed<Mounting | null>(() => {
	const view = panel.data.value;
	if (!view || !draft.value) return null;
	return { ...view.mounting, ...(draft.value.mounting ?? view.defaults) };
});

// ---- Reach zones ----------------------------------------------------------------------------
const sharedMinPx = computed(
	() => (panel.data.value?.dockPx ?? 0) + SHARED_MIN_ABOVE_DOCK_PX,
);
/** The zones the draft would put in effect. */
const preview = computed<ZoneSpans | null>(() =>
	mounting.value && draft.value
		? effectiveZones(mounting.value, draft.value.reachZones, sharedMinPx.value)
		: null,
);
const zoneMode = computed({
	get: () => draft.value?.reachZones.mode ?? "mounting",
	set: (mode: "mounting" | "custom") => {
		if (!draft.value || !mounting.value) return;
		if (mode === "mounting") {
			draft.value.reachZones = { mode };
			return;
		}
		// Start from the zones the panel has now.
		const now = preview.value!;
		draft.value.reachZones = {
			mode,
			stretchBottomPx: now.stretch.bottomPx,
			adultBottomPx: now.adult.bottomPx,
			canvasHeightPx: mounting.value.canvasHeightPx,
		};
	},
});
const custom = computed(() =>
	draft.value?.reachZones.mode === "custom" ? draft.value.reachZones : null,
);
const ZONES = ["stretch", "adult", "shared"] as const;
const floorCm = (px: number) =>
	mounting.value ? heightAboveFloorCm(mounting.value, px) : 0;
const zoneNotes = computed(() => {
	const z = preview.value;
	if (!z || !custom.value) return [];
	const notes: string[] = [];
	if (z.stretch.bottomPx < RECOMMENDED_STRETCH_MIN_PX)
		notes.push(
			t("panel.zones.belowRecommended", {
				zone: t("layout.zones.stretch"),
				px: RECOMMENDED_STRETCH_MIN_PX,
			}),
		);
	if (z.adult.bottomPx - z.adult.topPx < RECOMMENDED_ADULT_MIN_PX)
		notes.push(
			t("panel.zones.belowRecommended", {
				zone: t("layout.zones.adult"),
				px: RECOMMENDED_ADULT_MIN_PX,
			}),
		);
	return notes;
});
const sharedTooSmall = computed(
	() =>
		!!custom.value &&
		!!preview.value &&
		preview.value.shared.bottomPx - preview.value.shared.topPx <
			sharedMinPx.value,
);

// ---- Dock -----------------------------------------------------------------------------------
/** Apps that can be in the dock: every configured app the Apps menu has. */
const dockable = computed(() =>
	(apps.data.value?.configured ?? []).filter((c) => !c.glanceOnly && !c.hidden),
);
const appName = (c: ConfiguredWidget) => c.name ?? typeName(c.type);
const setUp = (id: string) => !!apps.data.value?.available.includes(id);
/** Pinned apps that are configured; others stay in the setting, at the end, but are not shown. */
const pinnedRows = computed<OrderedRow[]>(() =>
	(draft.value?.pinnedApps ?? []).flatMap((id) => {
		const c = dockable.value.find((a) => a.id === id);
		return c
			? [
					{
						key: id,
						name: appName(c),
						note: setUp(id) ? "" : t("appOrder.notSetUp"),
					},
				]
			: [];
	}),
);
const unpinned = computed(() =>
	dockable.value.filter((c) => !draft.value?.pinnedApps.includes(c.id)),
);
const dockFull = computed(
	() => (draft.value?.pinnedApps.length ?? 0) >= MAX_PINNED_APPS,
);
const adding = ref("");
function pin() {
	if (!draft.value || !adding.value || dockFull.value) return;
	draft.value.pinnedApps = [...draft.value.pinnedApps, adding.value];
	adding.value = "";
}
function unpin(id: string) {
	if (draft.value)
		draft.value.pinnedApps = draft.value.pinnedApps.filter((x) => x !== id);
}
function movePinned(index: number, by: -1 | 1) {
	if (!draft.value) return;
	const shown = pinnedRows.value.map((r) => r.key);
	const other = shown[index + by];
	if (!other) return;
	const next = [...draft.value.pinnedApps];
	const a = next.indexOf(shown[index]!);
	const b = next.indexOf(other);
	[next[a], next[b]] = [next[b]!, next[a]!];
	draft.value.pinnedApps = next;
}

// ---- Timers ---------------------------------------------------------------------------------
/** The presets as typed, or null when they are not valid. */
const presets = computed<number[] | null>(() => {
	const parts = presetsText.value.split(/[\s,]+/).filter(Boolean);
	const values = parts.map(Number);
	return parts.length >= 1 &&
		parts.length <= PRESETS_MAX &&
		values.every((n) => Number.isInteger(n) && n >= 1 && n <= PRESET_MAX_MIN)
		? values
		: null;
});
const sounds = computed(() => panel.data.value?.sounds ?? []);
const soundMissing = computed(
	() =>
		!!draft.value &&
		!(ALARM_TONES as readonly string[]).includes(draft.value.timerSound) &&
		!sounds.value.some((s) => s.id === draft.value!.timerSound),
);

// ---- Saving ---------------------------------------------------------------------------------
const next = computed<PanelSettings | null>(() =>
	draft.value
		? {
				...draft.value,
				timerPresetsMin: presets.value ?? draft.value.timerPresetsMin,
			}
		: null,
);
const patch = computed<Partial<PanelSettings>>(() => {
	if (!next.value || !saved.value) return {};
	return Object.fromEntries(
		KEYS.filter(
			(k) => JSON.stringify(next.value![k]) !== JSON.stringify(saved.value![k]),
		).map((k) => [k, next.value![k]]),
	);
});
const changed = computed(
	() =>
		Object.keys(patch.value).length > 0 ||
		(!!saved.value &&
			presetsText.value !== saved.value.timerPresetsMin.join(", ") &&
			!presets.value),
);
useUnsavedGuard(changed);
const canSave = computed(
	() =>
		changed.value &&
		!!presets.value &&
		!sharedTooSmall.value &&
		!save.busy.value,
);

async function submit() {
	needsScrolling.value = false;
	const body = patch.value;
	const r = await save.run(
		async () => {
			try {
				return await op("settings.update", body);
			} catch (e) {
				if (e instanceof ApiError && e.code === "needs-scrolling")
					needsScrolling.value = true;
				throw e;
			}
		},
		() => t("panel.saved"),
	);
	if (r !== undefined) await reload();
}
/** Turn on scrolling where the new zones need it, then save. */
async function fitAndSave() {
	const z = preview.value;
	if (!z) return;
	const fitted = await save.run(() =>
		op("layouts.fitZones", {
			stretchBottomPx: z.stretch.bottomPx,
			adultBottomPx: z.adult.bottomPx,
		}),
	);
	if (fitted !== undefined) await submit();
}
/** After a save: what the hub has now, keeping the outcome message. */
async function reload() {
	const result = save.result.value;
	await load();
	save.result.value = result;
}
function discard() {
	if (!saved.value) return;
	draft.value = copy(saved.value);
	presetsText.value = saved.value.timerPresetsMin.join(", ");
	needsScrolling.value = false;
	save.error.value = "";
}
</script>

<template>
	<h1>{{ t("nav.panel") }}</h1>
	<p class="muted">{{ t("panel.intro") }}</p>
	<p v-if="loadError" class="error">{{ loadError }}</p>
	<p v-if="panel.error.value" class="error">{{ panel.error.value }}</p>
	<p v-if="apps.error.value" class="error">{{ apps.error.value }}</p>
	<template v-if="draft && mounting && preview">
		<div class="card" data-panel-mounting>
			<h2>{{ t("panel.mounting.title") }}</h2>
			<p class="muted">{{ t("panel.mounting.intro") }}</p>
			<label
				><input v-model="useDefaults" type="checkbox" data-mounting-defaults />
				{{
					t("panel.mounting.useDefaults", {
						top: panel.data.value!.defaults.topEdgeCm,
						height: panel.data.value!.defaults.activeHeightCm,
					})
				}}</label
			>
			<template v-if="draft.mounting">
				<label>
					<span>{{ t("panel.mounting.topEdge") }}</span>
					<input
						v-model.number="draft.mounting.topEdgeCm"
						type="number"
						:min="MOUNTING_LIMITS.topEdgeCm.min"
						:max="MOUNTING_LIMITS.topEdgeCm.max"
						step="1"
						data-mounting="topEdgeCm"
					/>
				</label>
				<label>
					<span>{{ t("panel.mounting.activeHeight") }}</span>
					<input
						v-model.number="draft.mounting.activeHeightCm"
						type="number"
						:min="MOUNTING_LIMITS.activeHeightCm.min"
						:max="MOUNTING_LIMITS.activeHeightCm.max"
						step="1"
						data-mounting="activeHeightCm"
					/>
				</label>
			</template>
		</div>

		<div class="card" data-panel-zones>
			<h2>{{ t("panel.zones.title") }}</h2>
			<p class="muted">{{ t("panel.zones.intro") }}</p>
			<label>
				<span>{{ t("panel.zones.mode") }}</span>
				<select v-model="zoneMode" data-zone-mode>
					<option value="mounting">
						{{ t("panel.zones.modes.mounting") }}
					</option>
					<option value="custom">{{ t("panel.zones.modes.custom") }}</option>
				</select>
			</label>
			<template v-if="custom">
				<label>
					<span>{{ t("panel.zones.stretchBottom") }}</span>
					<input
						v-model.number="custom.stretchBottomPx"
						type="number"
						min="0"
						:max="mounting.canvasHeightPx"
						:step="ZONE_STEP_PX"
						data-zone="stretchBottomPx"
					/>
				</label>
				<label>
					<span>{{ t("panel.zones.adultBottom") }}</span>
					<input
						v-model.number="custom.adultBottomPx"
						type="number"
						min="0"
						:max="mounting.canvasHeightPx"
						:step="ZONE_STEP_PX"
						data-zone="adultBottomPx"
					/>
				</label>
			</template>
			<table class="zones" data-zone-preview>
				<caption>
					{{
						t("panel.zones.preview", { height: mounting.canvasHeightPx })
					}}
				</caption>
				<thead>
					<tr>
						<th scope="col">{{ t("panel.zones.zone") }}</th>
						<th scope="col">{{ t("panel.zones.pixels") }}</th>
						<th scope="col">{{ t("panel.zones.floor") }}</th>
					</tr>
				</thead>
				<tbody>
					<tr v-for="z in ZONES" :key="z" :data-zone-row="z">
						<th scope="row">{{ t(`layout.zones.${z}`) }}</th>
						<td>
							{{
								t("panel.zones.span", {
									from: preview[z].topPx,
									to: preview[z].bottomPx,
								})
							}}
						</td>
						<td>
							{{
								t("panel.zones.cm", {
									from: floorCm(preview[z].topPx),
									to: floorCm(preview[z].bottomPx),
								})
							}}
						</td>
					</tr>
				</tbody>
			</table>
			<p v-for="note in zoneNotes" :key="note" class="muted">{{ note }}</p>
			<p v-if="sharedTooSmall" class="error" data-zone-too-small>
				{{ t("panel.zones.sharedTooSmall", { px: sharedMinPx }) }}
			</p>
		</div>

		<div class="card" data-panel-dock>
			<h2>{{ t("panel.dock.title") }}</h2>
			<p class="muted">
				{{ t("panel.dock.intro", { count: MAX_PINNED_APPS }) }}
			</p>
			<OrderedList
				v-if="pinnedRows.length"
				:rows="pinnedRows"
				:label="t('panel.dock.title')"
				@move="movePinned"
				@remove="unpin"
			/>
			<p v-else class="muted">{{ t("panel.dock.empty") }}</p>
			<div class="add">
				<label>
					<span>{{ t("panel.dock.add") }}</span>
					<select v-model="adding" :disabled="dockFull" data-dock-add>
						<option value="" disabled>{{ t("panel.dock.choose") }}</option>
						<option v-for="c in unpinned" :key="c.id" :value="c.id">
							{{ appName(c) }}
						</option>
					</select>
				</label>
				<button type="button" :disabled="!adding || dockFull" @click="pin">
					{{ t("panel.dock.addButton") }}
				</button>
			</div>
			<p v-if="dockFull" class="muted">
				{{ t("panel.dock.full", { count: MAX_PINNED_APPS }) }}
			</p>
			<label
				><input
					v-model="draft.showUnavailableApps"
					type="checkbox"
					data-show-unavailable
				/>
				{{ t("panel.dock.showUnavailable") }}</label
			>
		</div>

		<div class="card" data-panel-timers>
			<h2>{{ t("panel.timers.title") }}</h2>
			<label>
				<span>{{ t("panel.timers.presets") }}</span>
				<input v-model="presetsText" data-timer-presets />
			</label>
			<p v-if="!presets" class="error">
				{{
					t("panel.timers.presetsBad", {
						count: PRESETS_MAX,
						max: PRESET_MAX_MIN,
					})
				}}
			</p>
			<p v-else class="muted">{{ t("panel.timers.presetsHint") }}</p>
			<label>
				<span>{{ t("panel.timers.sound") }}</span>
				<select v-model="draft.timerSound" data-timer-sound>
					<option v-for="id in ALARM_TONES" :key="id" :value="id">
						{{ t(`panel.timers.tones.${id}`) }}
					</option>
					<option v-for="s in sounds" :key="s.id" :value="s.id">
						{{ s.name }}
					</option>
					<option
						v-if="soundMissing"
						:value="draft.timerSound"
						data-sound-missing
					>
						{{ t("panel.timers.missing", { name: draft.timerSound }) }}
					</option>
				</select>
			</label>
			<p class="muted">{{ t("panel.timers.soundHint") }}</p>
			<TimerSourceFields
				v-model="draft.timerSource"
				:view="panel.data.value!.timers"
			/>
		</div>

		<div class="card" data-panel-media>
			<h2>{{ t("panel.media.title") }}</h2>
			<p class="muted">{{ t("panel.media.intro") }}</p>
			<label
				v-for="key in ['skipBackSec', 'skipForwardSec'] as const"
				:key="key"
			>
				<span>{{ t(`panel.media.${key}`) }}</span>
				<select v-model.number="draft[key]" :data-skip="key">
					<option v-for="n in SKIP_LENGTHS" :key="n" :value="n">
						{{ t("panel.media.seconds", { n }) }}
					</option>
				</select>
			</label>
		</div>

		<p v-if="changed" class="banner" data-panel-unsaved>
			{{ t("panel.unsaved") }}
		</p>
		<button
			type="button"
			class="primary"
			:disabled="!canSave"
			data-panel-save
			@click="submit"
		>
			{{ t("panel.save") }}
		</button>
		<button
			type="button"
			:disabled="!changed || save.busy.value"
			@click="discard"
		>
			{{ t("panel.discard") }}
		</button>
		<p v-if="save.error.value" class="error" role="alert">
			{{ save.error.value }}
		</p>
		<p v-if="needsScrolling">
			<button
				type="button"
				:disabled="save.busy.value"
				data-fit-zones
				@click="fitAndSave"
			>
				{{ t("panel.zones.turnOnScrolling") }}
			</button>
		</p>
		<p v-if="save.result.value" class="ok" role="status">
			{{ save.result.value }}
		</p>
	</template>
</template>

<style scoped>
.zones {
	border-collapse: collapse;
	margin-block: 0.75rem;
}
.zones caption {
	text-align: start;
	font-weight: 600;
	margin-block-end: 0.25rem;
}
.zones th,
.zones td {
	padding-block: 0.25rem;
	padding-inline: 0 1.25rem;
	text-align: start;
	font-variant-numeric: tabular-nums;
}
.add {
	display: flex;
	flex-wrap: wrap;
	gap: 0.5rem;
	align-items: end;
}
</style>
