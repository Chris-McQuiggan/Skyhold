<script setup lang="ts">
/**
 * Kiosk settings (ADR-032): kiosk.env through the skyhold-system helper. Every
 * choice is built from what the host reports; a save is tested, and comes back by itself unless
 * it is kept.
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { ApiError, op } from "../api";
import { useUnsavedGuard } from "../guard";
import { formatClock, formatTime } from "../i18n";
import {
	countdown,
	draftFrom,
	effectiveResolution,
	EXIT_KEYS,
	IDENTITY_CALIBRATION,
	keyLabel,
	logicalSize,
	markOutcomeSeen,
	MIN_LOGICAL_PX,
	mismatches,
	modeChoices,
	offsetsOf,
	outputChoices,
	patchOf,
	pickOutput,
	scaleChoices,
	usableCards,
	withOffsets,
	type KioskDraft,
} from "../kiosk";
import {
	TRANSFORMS,
	type KioskChange,
	type KioskKey,
	type KioskObserved,
	type KioskOutcome,
	type KioskView,
} from "@skyhold/system/protocol";
import { message, useAction } from "../use";

const { t } = useI18n();
const view = ref<KioskView | null>(null);
const saved = ref<KioskDraft | null>(null);
const draft = ref<KioskDraft | null>(null);
const error = ref("");
const unavailable = ref(false);
const action = useAction();
/** The hub's clock minus the browser's, so countdowns match the helper's deadline. */
let skew = 0;
const now = ref(Date.now());
let ticker: ReturnType<typeof setInterval> | null = null;
let poller: ReturnType<typeof setInterval> | null = null;
const outputMoved = ref("");

async function load() {
	try {
		const v = await op("kiosk.read");
		skew = v.now - Date.now();
		view.value = v;
		saved.value = draftFrom(v);
		draft.value = draftFrom(v);
		outputMoved.value = "";
		error.value = "";
		if (v.last) markOutcomeSeen(v.last.at);
	} catch (e) {
		if (e instanceof ApiError && e.code === "not-available")
			unavailable.value = true;
		else error.value = message(e);
	}
}
onMounted(async () => {
	await load();
	ticker = setInterval(() => (now.value = Date.now()), 1000);
	// While a test runs, follow its phase; once the hub restarts, this finds the sign-out.
	poller = setInterval(() => {
		if (view.value?.trial && !dirty.value) void load();
	}, 5000);
});
onBeforeUnmount(() => {
	if (ticker) clearInterval(ticker);
	if (poller) clearInterval(poller);
});

const patch = computed(() =>
	saved.value && draft.value ? patchOf(saved.value, draft.value) : {},
);
const dirty = computed(() => Object.keys(patch.value).length > 0);
useUnsavedGuard(dirty);

const startSec = computed(() => (view.value?.startWindowMs ?? 0) / 1000);
const confirmSec = computed(() => (view.value?.confirmWindowMs ?? 0) / 1000);
const left = (deadline: number) => countdown(deadline - (now.value + skew));

// --- GPU -------------------------------------------------------------------------------------
const cards = computed(() => usableCards(view.value?.cards ?? []));
const hiddenCards = computed(() =>
	(view.value?.cards ?? [])
		.filter((c) => !c.connectors.length)
		.map((c) => c.device),
);
const savedGpuMissing = computed(() => {
	const v = saved.value?.WLR_DRM_DEVICES;
	return v && !cards.value.some((c) => c.device === v) ? v : null;
});
const gpuChanged = computed(() =>
	Object.hasOwn(patch.value, "WLR_DRM_DEVICES"),
);
function setGpu(value: string | null) {
	const d = draft.value!;
	d.WLR_DRM_DEVICES = value;
	outputMoved.value = "";
	const choices = outputChoices(view.value!, d);
	if (d.SKYHOLD_OUTPUT && !choices.some((c) => c.name === d.SKYHOLD_OUTPUT)) {
		const next = pickOutput(choices);
		setOutput(next);
		if (next) outputMoved.value = next;
	}
}
const connectorList = (c: KioskView["cards"][number]) =>
	c.connectors
		.map((x) =>
			x.connected ? t("kiosk.gpu.connected", { name: x.name }) : x.name,
		)
		.join(", ");

// --- Output and mode -------------------------------------------------------------------------
const outputs = computed(() =>
	view.value && draft.value ? outputChoices(view.value, draft.value) : [],
);
const savedOutputMissing = computed(() => {
	const v = saved.value?.SKYHOLD_OUTPUT;
	return v && !outputs.value.some((o) => o.name === v) ? v : null;
});
const output = computed(() =>
	outputs.value.find((o) => o.name === draft.value?.SKYHOLD_OUTPUT),
);
function setOutput(name: string | null) {
	const d = draft.value!;
	d.SKYHOLD_OUTPUT = name;
	const next = outputs.value.find((o) => o.name === name);
	// A mode belongs to one output: drop one the new output does not offer.
	if (!name || (d.SKYHOLD_MODE && !modeChoices(next).includes(d.SKYHOLD_MODE)))
		d.SKYHOLD_MODE = null;
}
const modes = computed(() => modeChoices(output.value));
const savedModeMissing = computed(() => {
	const v = saved.value?.SKYHOLD_MODE;
	return v &&
		saved.value?.SKYHOLD_OUTPUT === draft.value?.SKYHOLD_OUTPUT &&
		!modes.value.includes(v)
		? v
		: null;
});
function modeLabel(mode: string) {
	const m = /^([0-9]+)x([0-9]+)(?:@([0-9.]+)Hz)?$/.exec(mode);
	if (!m) return mode;
	return m[3]
		? t("kiosk.mode.option", { w: m[1], h: m[2], hz: m[3] })
		: t("kiosk.mode.resolution", { w: m[1], h: m[2] });
}

// --- Rotation and scale ----------------------------------------------------------------------
const transform = computed({
	get: () => draft.value?.SKYHOLD_TRANSFORM ?? "normal",
	set: (v: string) => {
		// Leave an unset rotation unset when "normal" is chosen again.
		draft.value!.SKYHOLD_TRANSFORM =
			v === "normal" && !saved.value?.SKYHOLD_TRANSFORM ? null : v;
	},
});
const resolution = computed(() =>
	draft.value ? effectiveResolution(draft.value, output.value) : null,
);
const scales = computed(() =>
	scaleChoices(
		resolution.value,
		transform.value,
		saved.value?.SKYHOLD_SCALE ?? null,
	),
);
const scale = computed({
	get: () => draft.value?.SKYHOLD_SCALE ?? "1",
	set: (v: string) => {
		draft.value!.SKYHOLD_SCALE =
			v === "1" && !saved.value?.SKYHOLD_SCALE ? null : v;
	},
});
const sizeAt = (s: string) => logicalSize(resolution.value, transform.value, s);

// --- Touch -----------------------------------------------------------------------------------
const calibrating = computed({
	get: () => draft.value?.SKYHOLD_TOUCH_CALIBRATION != null,
	set: (on: boolean) => {
		draft.value!.SKYHOLD_TOUCH_CALIBRATION = on
			? (saved.value?.SKYHOLD_TOUCH_CALIBRATION ?? IDENTITY_CALIBRATION)
			: null;
	},
});
const offset = (axis: "x" | "y") =>
	computed({
		get: () =>
			Math.round(
				offsetsOf(draft.value!.SKYHOLD_TOUCH_CALIBRATION)[axis] * 1000,
			) / 10,
		set: (pct: number) => {
			const o = offsetsOf(draft.value!.SKYHOLD_TOUCH_CALIBRATION);
			o[axis] = (Number(pct) || 0) / 100;
			draft.value!.SKYHOLD_TOUCH_CALIBRATION = withOffsets(
				draft.value!.SKYHOLD_TOUCH_CALIBRATION,
				o.x,
				o.y,
			);
		},
	});
const offsetX = offset("x");
const offsetY = offset("y");

// --- Maintenance key and troubleshooting -----------------------------------------------------
const exitKeys = computed(() => {
	const s = saved.value?.SKYHOLD_EXIT_KEY;
	return s && !(EXIT_KEYS as readonly string[]).includes(s)
		? [...EXIT_KEYS, s]
		: [...EXIT_KEYS];
});
const exitKey = computed({
	get: () => draft.value?.SKYHOLD_EXIT_KEY ?? "",
	set: (v: string) => {
		// None is written as an empty value, which setup keeps; unset already means none.
		draft.value!.SKYHOLD_EXIT_KEY =
			v === "" && !saved.value?.SKYHOLD_EXIT_KEY
				? saved.value!.SKYHOLD_EXIT_KEY
				: v;
	},
});
const isPreset = (k: string) => (EXIT_KEYS as readonly string[]).includes(k);
const exitKeyChanged = computed(() =>
	Object.hasOwn(patch.value, "SKYHOLD_EXIT_KEY"),
);
const debug = computed({
	get: () => draft.value?.SKYHOLD_SWAY_DEBUG === "1",
	set: (on: boolean) => (draft.value!.SKYHOLD_SWAY_DEBUG = on ? "1" : null),
});
const notice = computed({
	get: () => draft.value?.SKYHOLD_NOTICE ?? "",
	set: (v: string) =>
		(draft.value!.SKYHOLD_NOTICE = v.trim() ? v.trim() : null),
});
const noticeInvalid = computed(() => /["'\\$`\n\r]/.test(notice.value));

// --- Changes, trial and outcome --------------------------------------------------------------
function valueLabel(key: string, v: string | null): string {
	switch (key as KioskKey) {
		case "WLR_DRM_DEVICES":
			return v ?? t("kiosk.values.anyGpu");
		case "SKYHOLD_OUTPUT":
			return v ?? t("kiosk.values.everyOutput");
		case "SKYHOLD_TRANSFORM":
			return t(`kiosk.transformShort.${v ?? "normal"}`);
		case "SKYHOLD_MODE":
			return v ? modeLabel(v) : t("kiosk.values.preferred");
		case "SKYHOLD_SCALE":
			return v ?? t("kiosk.values.scaleDefault");
		case "SKYHOLD_TOUCH_CALIBRATION": {
			if (!v) return t("kiosk.values.none");
			const o = offsetsOf(v);
			return t("kiosk.values.offset", {
				x: (o.x * 100).toFixed(1),
				y: (o.y * 100).toFixed(1),
			});
		}
		case "SKYHOLD_EXIT_KEY":
			return v ? keyLabel(v) : t("kiosk.values.none");
		case "SKYHOLD_SWAY_DEBUG":
			return v === "1" ? t("kiosk.values.on") : t("kiosk.values.off");
		default:
			return v ?? t("kiosk.values.none");
	}
}
const pending = computed<KioskChange[]>(() =>
	Object.entries(patch.value).map(([key, to]) => ({
		key,
		from: saved.value![key as KioskKey],
		to: to ?? null,
	})),
);
const trial = computed(() => view.value?.trial ?? null);
const last = computed(() => view.value?.last ?? null);
function sawText(o: KioskObserved | undefined): string {
	if (!o) return "";
	if (!o.output) return t("kiosk.trial.sawEvery");
	if (!o.found || !o.active) return "";
	return t("kiosk.trial.saw", {
		output: o.output,
		mode: o.mode ? modeLabel(o.mode) : "?",
		transform: valueLabel("SKYHOLD_TRANSFORM", o.transform),
		scale: o.scale ?? "?",
	});
}
const mismatchText = (changes: KioskChange[], o: KioskObserved | undefined) =>
	mismatches(changes, o, view.value?.values ?? {}).map((m) =>
		t(`kiosk.mismatch.${m.key}`, {
			...m.params,
			...(m.key === "transform"
				? {
						wanted: valueLabel("SKYHOLD_TRANSFORM", m.params.wanted ?? null),
						got: valueLabel("SKYHOLD_TRANSFORM", m.params.got ?? null),
					}
				: {}),
			...(m.key === "mode"
				? {
						wanted: modeLabel(m.params.wanted ?? ""),
						got: modeLabel(m.params.got ?? ""),
					}
				: {}),
		}),
	);
function whyText(o: KioskOutcome): string {
	const key = {
		"not-started": "notStarted",
		"not-confirmed": "notConfirmed",
		admin: "admin",
		confirmed: "",
	}[o.reason];
	return key
		? t(`kiosk.last.${key}`, {
				seconds: o.reason === "not-started" ? startSec.value : confirmSec.value,
			})
		: "";
}

async function save() {
	if (!dirty.value || noticeInvalid.value) return;
	const r = await action.run(
		() => op("kiosk.apply", { set: patch.value }),
		() => t("kiosk.trial.restarting", { seconds: confirmSec.value }),
	);
	if (r && view.value) {
		view.value.trial = r;
		saved.value = { ...draft.value! };
	}
}
function discard() {
	if (saved.value) draft.value = { ...saved.value };
	outputMoved.value = "";
}
async function keep() {
	const r = await action.run(
		() => op("kiosk.confirm"),
		() => t("kiosk.trial.kept"),
	);
	if (r) await load();
}
async function revertNow() {
	const r = await action.run(
		() => op("kiosk.revert"),
		() => t("kiosk.trial.reverting"),
	);
	if (r) await load();
}

/** A panel's outline for a rotation: the thick line is its normal bottom edge. */
function rotationIcon(tr: string) {
	const portrait = tr === "90" || tr === "270";
	const w = portrait ? 18 : 32;
	const h = portrait ? 32 : 18;
	const x = (40 - w) / 2;
	const y = (40 - h) / 2;
	const edge = {
		normal: [x, y + h, x + w, y + h],
		"90": [x + w, y, x + w, y + h],
		"180": [x, y, x + w, y],
		"270": [x, y, x, y + h],
	}[tr as (typeof TRANSFORMS)[number]]!;
	return { x, y, w, h, edge };
}
</script>

<template>
	<h1>{{ t("nav.kiosk") }}</h1>
	<p v-if="unavailable" class="card">{{ t("kiosk.notAvailable") }}</p>
	<p v-else-if="error" class="error" role="alert">{{ error }}</p>
	<p v-else-if="!view" class="muted">{{ t("kiosk.loading") }}</p>
	<template v-if="view && draft && saved">
		<p class="muted">{{ t("kiosk.intro", { path: view.path }) }}</p>
		<p v-if="!view.exists" class="banner">
			{{ t("kiosk.noFile", { path: view.path }) }}
		</p>

		<p v-if="action.error.value" class="error" role="alert">
			{{ action.error.value }}
		</p>
		<p v-if="action.result.value" class="ok" role="status">
			{{ action.result.value }}
		</p>

		<!-- A change being tested: what, what the hub saw, and when it comes back. -->
		<section v-if="trial" class="card trial" data-kiosk-trial>
			<h2>{{ t("kiosk.trial.title") }}</h2>
			<p v-if="trial.phase === 'starting'">
				{{
					t("kiosk.trial.starting", {
						time: formatClock(trial.deadline),
						left: left(trial.deadline),
					})
				}}
			</p>
			<template v-else-if="trial.observed">
				<p>
					{{
						t("kiosk.trial.started", { time: formatClock(trial.observed.at) })
					}}
					{{ sawText(trial.observed) }}
				</p>
				<ul
					v-if="mismatchText(trial.changes, trial.observed).length"
					class="warning-list"
				>
					<li v-for="m in mismatchText(trial.changes, trial.observed)" :key="m">
						{{ m }}
					</li>
				</ul>
				<p>
					<strong>{{
						t("kiosk.trial.waiting", {
							time: formatClock(trial.deadline),
							left: left(trial.deadline),
						})
					}}</strong>
				</p>
			</template>
			<div class="scroll">
				<table>
					<thead>
						<tr>
							<th>{{ t("kiosk.table.setting") }}</th>
							<th>{{ t("kiosk.table.from") }}</th>
							<th>{{ t("kiosk.table.to") }}</th>
						</tr>
					</thead>
					<tbody>
						<tr v-for="c in trial.changes" :key="c.key">
							<td>{{ t(`kiosk.keys.${c.key}`) }}</td>
							<td>{{ valueLabel(c.key, c.from) }}</td>
							<td>{{ valueLabel(c.key, c.to) }}</td>
						</tr>
					</tbody>
				</table>
			</div>
			<p>
				<button
					type="button"
					class="primary"
					:disabled="trial.phase === 'starting' || action.busy.value"
					data-kiosk-keep
					@click="keep"
				>
					{{ t("kiosk.trial.keep") }}
				</button>
				<button
					type="button"
					:disabled="action.busy.value"
					data-kiosk-revert
					@click="revertNow"
				>
					{{ t("kiosk.trial.revert") }}
				</button>
			</p>
		</section>

		<!-- The last test's outcome: what was undone, why, and what the hub saw. -->
		<section
			v-else-if="last && last.result !== 'kept'"
			class="card banner"
			role="alert"
			data-kiosk-last
		>
			<h2>
				{{
					last.result === "reverted"
						? t("kiosk.last.revertedTitle", { time: formatTime(last.at) })
						: t("kiosk.last.failedTitle")
				}}
			</h2>
			<p v-if="last.result === 'revert-failed'">
				{{
					t("kiosk.last.failed", {
						message: last.message ?? "",
						path: view.path,
					})
				}}
			</p>
			<p>{{ whyText(last) }}</p>
			<h3>{{ t("kiosk.last.undone") }}</h3>
			<ul>
				<li v-for="c in last.changes" :key="c.key">
					{{ t(`kiosk.keys.${c.key}`) }}: {{ valueLabel(c.key, c.to) }} →
					{{ valueLabel(c.key, c.from) }}
				</li>
			</ul>
			<template v-if="last.reason !== 'admin'">
				<h3>{{ t("kiosk.last.saw") }}</h3>
				<p v-if="!last.observed">{{ t("kiosk.last.noReport") }}</p>
				<template v-else>
					<p>{{ sawText(last.observed) }}</p>
					<ul>
						<li v-for="m in mismatchText(last.changes, last.observed)" :key="m">
							{{ m }}
						</li>
					</ul>
				</template>
			</template>
			<template v-if="last.journal?.length">
				<h3>{{ t("kiosk.last.journal") }}</h3>
				<pre class="journal">{{ last.journal.join("\n") }}</pre>
			</template>
			<p v-if="last.reason !== 'admin'">{{ t("kiosk.last.next") }}</p>
		</section>
		<p v-else-if="last" class="muted">
			{{ t("kiosk.last.kept", { time: formatTime(last.at) }) }}
		</p>

		<form @submit.prevent="save">
			<section class="card" data-kiosk-gpu>
				<h2>{{ t("kiosk.sections.gpu") }}</h2>
				<p class="banner danger-note">
					{{ t("kiosk.gpu.warning", { seconds: startSec }) }}
				</p>
				<fieldset class="choices">
					<legend class="visually-hidden">{{ t("kiosk.sections.gpu") }}</legend>
					<label class="choice">
						<input
							type="radio"
							name="gpu"
							:checked="draft.WLR_DRM_DEVICES === null"
							@change="setGpu(null)"
						/>
						<span>
							{{ t("kiosk.gpu.any") }}
							<small class="muted">{{ t("kiosk.gpu.anyHint") }}</small>
						</span>
					</label>
					<label v-for="c in cards" :key="c.device" class="choice">
						<input
							type="radio"
							name="gpu"
							:value="c.device"
							:checked="draft.WLR_DRM_DEVICES === c.device"
							@change="setGpu(c.device)"
						/>
						<span>
							<code>{{ c.device }}</code> ·
							{{ c.driver ?? t("kiosk.gpu.unknownDriver")
							}}<template v-if="c.bootVga">
								· {{ t("kiosk.gpu.bootVga") }}</template
							>
							<small class="muted">{{
								t("kiosk.gpu.outputs", { list: connectorList(c) })
							}}</small>
						</span>
					</label>
					<label v-if="savedGpuMissing" class="choice">
						<input
							type="radio"
							name="gpu"
							:checked="draft.WLR_DRM_DEVICES === savedGpuMissing"
							@change="setGpu(savedGpuMissing)"
						/>
						<span>{{
							t("kiosk.gpu.notDetected", { value: savedGpuMissing })
						}}</span>
					</label>
				</fieldset>
				<p v-if="hiddenCards.length" class="muted">
					{{ t("kiosk.gpu.hidden", { list: hiddenCards.join(", ") }) }}
				</p>
				<p v-if="gpuChanged" class="danger-text" role="alert" data-gpu-warning>
					<strong>{{
						t("kiosk.gpu.changedWarning", { seconds: startSec })
					}}</strong>
				</p>
				<p v-if="outputMoved" class="muted" role="status">
					{{ t("kiosk.gpu.outputMoved", { name: outputMoved }) }}
				</p>
			</section>

			<section class="card" data-kiosk-screen>
				<h2>{{ t("kiosk.sections.screen") }}</h2>
				<fieldset class="choices" data-kiosk-output>
					<legend>{{ t("kiosk.output.label") }}</legend>
					<p class="muted">{{ t("kiosk.output.hint") }}</p>
					<label v-for="o in outputs" :key="o.name" class="choice">
						<input
							type="radio"
							name="output"
							:value="o.name"
							:checked="draft.SKYHOLD_OUTPUT === o.name"
							@change="setOutput(o.name)"
						/>
						<span>
							<code>{{ o.name }}</code>
							<template v-if="o.description"> · {{ o.description }}</template>
							<template v-if="/^(eDP|LVDS|DSI)-/.test(o.name)">
								({{ t("kiosk.output.laptop") }})</template
							>
						</span>
					</label>
					<label v-if="savedOutputMissing" class="choice">
						<input
							type="radio"
							name="output"
							:checked="draft.SKYHOLD_OUTPUT === savedOutputMissing"
							@change="setOutput(savedOutputMissing)"
						/>
						<span>{{
							t("kiosk.output.notDetected", { name: savedOutputMissing })
						}}</span>
					</label>
					<p v-if="!outputs.length" class="muted">
						{{ t("kiosk.output.none") }}
					</p>
					<label class="choice">
						<input
							type="radio"
							name="output"
							:checked="draft.SKYHOLD_OUTPUT === null"
							@change="setOutput(null)"
						/>
						<span>
							{{ t("kiosk.output.every") }}
							<small class="muted">{{ t("kiosk.output.everyHint") }}</small>
						</span>
					</label>
				</fieldset>
				<p
					v-if="draft.SKYHOLD_OUTPUT === null && saved.SKYHOLD_OUTPUT !== null"
					class="danger-text"
				>
					{{ t("kiosk.output.everyWarning") }}
				</p>

				<fieldset class="rotations" data-kiosk-rotation>
					<legend>{{ t("kiosk.transform.label") }}</legend>
					<p class="muted">{{ t("kiosk.transform.hint") }}</p>
					<label
						v-for="tr in TRANSFORMS"
						:key="tr"
						class="rotation"
						:class="{ 'rotation--on': transform === tr }"
					>
						<input
							v-model="transform"
							type="radio"
							name="transform"
							:value="tr"
						/>
						<svg viewBox="0 0 40 40" aria-hidden="true">
							<rect
								:x="rotationIcon(tr).x"
								:y="rotationIcon(tr).y"
								:width="rotationIcon(tr).w"
								:height="rotationIcon(tr).h"
								rx="1.5"
								fill="none"
								stroke="currentColor"
								stroke-width="1.5"
							/>
							<line
								:x1="rotationIcon(tr).edge[0]"
								:y1="rotationIcon(tr).edge[1]"
								:x2="rotationIcon(tr).edge[2]"
								:y2="rotationIcon(tr).edge[3]"
								stroke="currentColor"
								stroke-width="4"
								stroke-linecap="round"
							/>
						</svg>
						<span>{{ t(`kiosk.transform.${tr}`) }}</span>
						<small class="muted">{{ t(`kiosk.transform.${tr}Hint`) }}</small>
					</label>
				</fieldset>

				<label data-kiosk-mode>
					<span>{{ t("kiosk.mode.label") }}</span>
					<select
						v-model="draft.SKYHOLD_MODE"
						:disabled="!draft.SKYHOLD_OUTPUT"
					>
						<option :value="null">{{ t("kiosk.mode.preferred") }}</option>
						<option v-for="m in modes" :key="m" :value="m">
							{{ modeLabel(m) }}
						</option>
						<option v-if="savedModeMissing" :value="savedModeMissing">
							{{
								t("kiosk.mode.notOffered", {
									value: modeLabel(savedModeMissing),
								})
							}}
						</option>
					</select>
					<small class="muted">{{
						draft.SKYHOLD_OUTPUT
							? t("kiosk.mode.hint")
							: t("kiosk.mode.needsOutput")
					}}</small>
				</label>

				<fieldset class="choices choices--row" data-kiosk-scale>
					<legend>{{ t("kiosk.scale.label") }}</legend>
					<p class="muted">
						{{ t("kiosk.scale.hint", { px: MIN_LOGICAL_PX }) }}
					</p>
					<label v-for="s in scales" :key="s" class="choice">
						<input v-model="scale" type="radio" name="scale" :value="s" />
						<span>
							{{ t("kiosk.scale.option", { scale: s }) }}
							<small v-if="sizeAt(s)" class="muted">{{
								t("kiosk.scale.size", sizeAt(s)!)
							}}</small>
						</span>
					</label>
				</fieldset>
			</section>

			<section class="card" data-kiosk-touch>
				<h2>{{ t("kiosk.sections.touch") }}</h2>
				<label class="inline">
					<input v-model="calibrating" type="checkbox" />
					{{ t("kiosk.touch.label") }}
				</label>
				<p class="muted">{{ t("kiosk.touch.hint") }}</p>
				<template v-if="calibrating">
					<label>
						<span>{{ t("kiosk.touch.x") }}</span>
						<input
							v-model.number="offsetX"
							type="number"
							min="-20"
							max="20"
							step="0.1"
						/>
					</label>
					<label>
						<span>{{ t("kiosk.touch.y") }}</span>
						<input
							v-model.number="offsetY"
							type="number"
							min="-20"
							max="20"
							step="0.1"
						/>
					</label>
					<p class="muted mono">
						{{
							t("kiosk.touch.matrix", {
								value: draft.SKYHOLD_TOUCH_CALIBRATION,
							})
						}}
					</p>
				</template>
			</section>

			<section class="card" data-kiosk-exit-key>
				<h2>{{ t("kiosk.sections.exitKey") }}</h2>
				<fieldset class="choices">
					<legend>{{ t("kiosk.exitKey.label") }}</legend>
					<p class="muted">{{ t("kiosk.exitKey.hint") }}</p>
					<label v-for="k in exitKeys" :key="k" class="choice">
						<input v-model="exitKey" type="radio" name="exitKey" :value="k" />
						<span
							><kbd>{{ keyLabel(k) }}</kbd>
							<template v-if="!isPreset(k)">
								{{ t("kiosk.exitKey.saved") }}</template
							></span
						>
					</label>
					<label class="choice">
						<input v-model="exitKey" type="radio" name="exitKey" value="" />
						<span>{{ t("kiosk.exitKey.none") }}</span>
					</label>
				</fieldset>
				<p v-if="exitKey === ''" class="danger-text" data-exit-key-warning>
					{{ t("kiosk.exitKey.noneWarning") }}
				</p>
				<p v-else-if="exitKeyChanged" class="muted">
					{{ t("kiosk.exitKey.changedWarning", { key: keyLabel(exitKey) }) }}
				</p>
			</section>

			<section class="card" data-kiosk-troubleshooting>
				<h2>{{ t("kiosk.sections.troubleshooting") }}</h2>
				<label class="inline">
					<input v-model="debug" type="checkbox" />
					{{ t("kiosk.debug.label") }}
				</label>
				<p class="muted">{{ t("kiosk.debug.hint") }}</p>
				<label>
					<span>{{ t("kiosk.notice.label") }}</span>
					<input v-model.lazy="notice" type="text" maxlength="120" />
					<small class="muted">{{ t("kiosk.notice.hint") }}</small>
				</label>
				<p v-if="noticeInvalid" class="error">
					{{ t("kiosk.notice.invalid") }}
				</p>
				<p>
					<strong>{{ t("kiosk.command.label") }}</strong
					>{{ " " }}
					<code>{{
						view.values.SKYHOLD_COMMAND ??
						t("kiosk.command.default", { value: "/opt/skyhold/skyhold" })
					}}</code>
					<br />
					<small class="muted">{{ t("kiosk.command.hint") }}</small>
				</p>
			</section>

			<section class="card" data-kiosk-save>
				<h2>{{ t("kiosk.sections.save") }}</h2>
				<p v-if="!dirty" class="muted">{{ t("kiosk.save.nothing") }}</p>
				<template v-else>
					<div class="scroll">
						<table>
							<thead>
								<tr>
									<th>{{ t("kiosk.table.setting") }}</th>
									<th>{{ t("kiosk.table.from") }}</th>
									<th>{{ t("kiosk.table.to") }}</th>
								</tr>
							</thead>
							<tbody>
								<tr v-for="c in pending" :key="c.key" :data-change="c.key">
									<td>{{ t(`kiosk.keys.${c.key}`) }}</td>
									<td>{{ valueLabel(c.key, c.from) }}</td>
									<td>{{ valueLabel(c.key, c.to) }}</td>
								</tr>
							</tbody>
						</table>
					</div>
					<p>
						{{ t("kiosk.save.how", { start: startSec, confirm: confirmSec }) }}
					</p>
					<p v-if="gpuChanged" class="danger-text">
						<strong>{{
							t("kiosk.gpu.changedWarning", { seconds: startSec })
						}}</strong>
					</p>
				</template>
				<button
					type="submit"
					:class="gpuChanged ? 'danger' : 'primary'"
					:disabled="!dirty || noticeInvalid || action.busy.value"
					data-kiosk-save-button
				>
					{{ t("kiosk.save.submit") }}
				</button>
				<button type="button" :disabled="!dirty" @click="discard">
					{{ t("kiosk.save.discard") }}
				</button>
			</section>
		</form>
	</template>
</template>

<style scoped>
.choices {
	display: grid;
	gap: 0.5rem;
}
.choices--row {
	grid-template-columns: repeat(auto-fill, minmax(10rem, 1fr));
}
.choices--row > legend,
.choices--row > p {
	grid-column: 1 / -1;
}
.choice {
	display: flex;
	gap: 0.5rem;
	align-items: flex-start;
	margin: 0;
	padding: 0.5rem;
	border: 1px solid var(--sky-border);
	border-radius: 6px;
	cursor: pointer;
}
.choice > span {
	display: block;
	font-weight: 400;
	margin: 0;
}
.choice small {
	display: block;
}
.choice input {
	inline-size: auto;
	margin-block-start: 0.25rem;
}
.rotations {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(8.5rem, 1fr));
	gap: 0.5rem;
}
.rotations > legend,
.rotations > p {
	grid-column: 1 / -1;
}
.rotation {
	display: grid;
	justify-items: center;
	text-align: center;
	gap: 0.25rem;
	margin: 0;
	padding: 0.5rem;
	border: 2px solid var(--sky-border);
	border-radius: 8px;
	cursor: pointer;
}
.rotation > span {
	margin: 0;
}
.rotation--on {
	border-color: var(--sky-accent);
}
.rotation input {
	position: absolute;
	opacity: 0;
	inline-size: 1px;
}
.rotation:focus-within {
	outline: 2px solid var(--sky-accent);
	outline-offset: 2px;
}
.rotation svg {
	inline-size: 3rem;
	block-size: 3rem;
}
label > small {
	display: block;
	margin-block-start: 0.25rem;
}
.inline {
	display: flex;
	gap: 0.5rem;
	align-items: center;
	margin-block-end: 0.25rem;
}
.danger-text {
	color: var(--sky-danger);
}
.danger-note {
	font-size: 0.95rem;
}
.trial {
	border: 2px solid var(--sky-accent);
}
.warning-list {
	color: var(--sky-danger);
}
.journal {
	white-space: pre-wrap;
	font-family: ui-monospace, monospace;
	font-size: 0.85rem;
	max-block-size: 14rem;
	overflow: auto;
}
.visually-hidden {
	position: absolute;
	inline-size: 1px;
	block-size: 1px;
	overflow: hidden;
	clip-path: inset(50%);
}
kbd {
	font-family: ui-monospace, monospace;
	border: 1px solid var(--sky-border);
	border-block-end-width: 2px;
	border-radius: 4px;
	padding-inline: 0.3rem;
}
</style>
