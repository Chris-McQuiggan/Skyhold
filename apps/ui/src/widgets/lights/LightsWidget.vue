<script setup lang="ts">
/**
 * Lights (design 8.1 elements): one tile per room from the `entities` capability. Pressing a
 * tile switches the room; its arrow opens the room, with brightness, warmth and colour for the
 * room and for each of its lights, as far as they support it. Everything goes through
 * `entities.call`, so the provider's access policy applies (docs/plugins/home-assistant.md).
 * The grouping is in `rooms.ts`, the adjusting in `adjust.ts`.
 */
import type { EntityInfo } from "@skyhold/sdk";
import { SkyButton, SkyIcon, SkyScrollArea } from "@skyhold/ui-kit";
import { computed, nextTick, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useInvoke } from "../../bridge/useCore";
import { useCapability } from "../../capabilities";
import { useSettings } from "../../settings";
import ElementPlaceholder from "../ElementPlaceholder.vue";
import {
	adjustable,
	adjustCalls,
	adjustTargets,
	canAdjust,
	partlyLit,
	type Adjustable,
	type Change,
	type LightCall,
} from "./adjust";
import LightControls from "./LightControls.vue";
import LightTile from "./LightTile.vue";
import { canSwitch, isAvailable, isOn, lightRooms, type Room } from "./rooms";

interface RoomView extends Room {
	key: string;
	title: string;
	status: string;
	state: Adjustable;
	/** There is something to open: lights to switch one by one, or something to adjust. */
	detail: boolean;
	/** A group that spans rooms. */
	multi: boolean;
}

const { t, locale } = useI18n();
const invoke = useInvoke();
const settings = useSettings();
const entities = useCapability("entities");
const grouped = computed(() =>
	lightRooms(entities.data.value?.entities ?? [], settings.value.locale),
);
const root = ref<HTMLElement | null>(null);
const open = ref<string | null>(null);
/** The light, or room, whose warmth and colour are shown. */
const coloring = ref<string | null>(null);
const busy = ref(new Set<string>());
const failed = ref(false);

const percent = (v: number) =>
	new Intl.NumberFormat(locale.value, { style: "percent" }).format(v / 100);

function statusOf(on: boolean, state: Adjustable) {
	if (!on) return t("widgets.light.off");
	return state.brightness
		? t("widgets.light.level", { level: percent(state.brightness) })
		: t("widgets.light.on");
}
function view(kind: string, r: Room): RoomView {
	const state = adjustable(adjustTargets(r));
	const partly = partlyLit(r);
	return {
		...r,
		key: `${kind}:${r.name ?? ""}`,
		title: r.name ?? t("widgets.light.other"),
		status:
			r.available === 0
				? t("widgets.light.unavailable")
				: partly
					? t("widgets.light.onCount", partly)
					: statusOf(r.on > 0, state),
		state,
		detail: kind === "house" || r.lights.length > 1 || canAdjust(state),
		multi: kind === "house",
	};
}
const house = computed(() => grouped.value.house.map((r) => view("house", r)));
const rooms = computed(() => grouped.value.rooms.map((r) => view("room", r)));
const sections = computed(() =>
	[
		{ id: "house", title: t("widgets.light.house"), rooms: house.value },
		{ id: "rooms", title: t("widgets.light.rooms"), rooms: rooms.value },
	].filter((s) => s.rooms.length),
);
const shown = computed(
	() =>
		[...house.value, ...rooms.value].find(
			(r) => r.key === open.value && r.detail,
		) ?? null,
);
interface LightView {
	e: EntityInfo;
	state: Adjustable;
}
/** The lights listed in the open room; a multi-room group's are listed by room. */
const each = computed(() => {
	const r = shown.value;
	if (!r || (!r.multi && r.lights.length < 2)) return [];
	const byRoom = new Map<string, LightView[]>();
	for (const e of r.lights) {
		const area = r.multi ? (e.area ?? "") : "";
		byRoom.set(area, [
			...(byRoom.get(area) ?? []),
			{ e, state: adjustable([e]) },
		]);
	}
	return [...byRoom]
		.map(([area, lights]) => ({
			area,
			title: r.multi ? area || t("widgets.light.other") : null,
			lights,
		}))
		.sort((x, y) =>
			!x.area || !y.area
				? Number(!x.area) - Number(!y.area)
				: x.area.localeCompare(y.area, settings.value.locale),
		);
});
/** A multi-room group can be long, so its lights' sliders open one light at a time. */
const opens = (s: Adjustable) =>
	shown.value?.multi ? canAdjust(s) : hasColors(s);
const hasColors = (s: Adjustable) => s.color || s.temperature !== null;

async function send(calls: LightCall[], id: string) {
	if (!calls.length || busy.value.has(id)) return;
	busy.value = new Set(busy.value).add(id);
	const results = await Promise.all(
		calls.map((c) => invoke("entities.call", c)),
	);
	const next = new Set(busy.value);
	next.delete(id);
	busy.value = next;
	failed.value = results.some((r) => r.status !== "ok");
}
const onOff = (targets: EntityInfo[], on: boolean) =>
	targets.map((e): LightCall => ({
		entity: e.id,
		action: on ? "turn_on" : "turn_off",
	}));
/** A room that is partly on turns off, as a wall switch would. */
const switchRoom = (r: RoomView) => send(onOff(r.targets, r.on === 0), r.key);
const switchLight = (e: EntityInfo) => send(onOff([e], !isOn(e)), e.id);
// Adjusting is not held back while an earlier change is carried out: the last one wins.
const adjust = (targets: EntityInfo[], change: Change) =>
	send(adjustCalls(targets, change), `adjust:${Math.random()}`);

/** Focus follows only a keyboard press; after a touch it would just draw a ring. */
async function show(key: string | null, event: MouseEvent) {
	const from = open.value;
	open.value = key;
	coloring.value = null;
	failed.value = false;
	if (event.detail > 0) return;
	await nextTick();
	const focus = key
		? root.value?.querySelector<HTMLElement>(".lights__bar button")
		: [
				...(root.value?.querySelectorAll<HTMLElement>("[data-room]") ?? []),
			].find((b) => b.dataset.room === from);
	focus?.focus();
}
</script>

<template>
	<ElementPlaceholder v-if="!entities.data.value" />
	<div
		v-else
		ref="root"
		class="lights"
		:class="{ 'lights--stale': entities.stale.value }"
	>
		<p v-if="failed" class="lights__notice" role="alert">
			{{ t("widgets.light.failed") }}
		</p>
		<p v-if="!sections.length" class="lights__muted">
			{{ t("widgets.light.none") }}
		</p>

		<template v-if="shown">
			<div class="lights__bar">
				<SkyButton
					icon="back"
					icon-only
					:label="t('widgets.light.back')"
					@click="show(null, $event)"
				/>
				<LightTile
					class="lights__title"
					:name="shown.title"
					:status="shown.status"
					:on="shown.on > 0"
					:tint="shown.state.tint"
					:disabled="!shown.targets.length || entities.stale.value"
					@switch="switchRoom(shown)"
				>
					<button
						v-if="each.length && hasColors(shown.state)"
						type="button"
						class="lights__more"
						:aria-label="t('widgets.light.adjust', { name: shown.title })"
						:aria-expanded="coloring === shown.key"
						@click="coloring = coloring === shown.key ? null : shown.key"
					>
						<SkyIcon
							:name="coloring === shown.key ? 'chevronUp' : 'chevronDown'"
							:size="28"
						/>
					</button>
				</LightTile>
			</div>
			<SkyScrollArea :key="shown.key" class="lights__scroll">
				<div class="lights__detail">
					<section v-if="canAdjust(shown.state)" class="lights__panel">
						<LightControls
							:state="shown.state"
							:disabled="entities.stale.value"
							:colors="!each.length || coloring === shown.key"
							@change="adjust(adjustTargets(shown), $event)"
						/>
					</section>
					<section v-for="g in each" :key="g.area" class="lights__group">
						<h3 v-if="g.title">{{ g.title }}</h3>
						<ul class="lights__each">
							<li
								v-for="{ e, state } in g.lights"
								:key="e.id"
								class="lights__panel"
							>
								<LightTile
									:name="e.name"
									:status="
										isAvailable(e)
											? statusOf(isOn(e), state)
											: t('widgets.light.unavailable')
									"
									:on="isOn(e)"
									:tint="state.tint"
									:disabled="
										!isAvailable(e) || !canSwitch(e) || entities.stale.value
									"
									@switch="switchLight(e)"
								>
									<button
										v-if="opens(state)"
										type="button"
										class="lights__more"
										:aria-label="t('widgets.light.adjust', { name: e.name })"
										:aria-expanded="coloring === e.id"
										@click="coloring = coloring === e.id ? null : e.id"
									>
										<SkyIcon
											:name="coloring === e.id ? 'chevronUp' : 'chevronDown'"
											:size="28"
										/>
									</button>
								</LightTile>
								<LightControls
									v-if="coloring === e.id || (state.dimmable && !shown.multi)"
									:state="state"
									:disabled="entities.stale.value"
									:colors="coloring === e.id"
									@change="adjust([e], $event)"
								/>
							</li>
						</ul>
					</section>
					<p v-if="shown.unlisted" class="lights__muted">
						{{
							t("widgets.light.unlisted", { n: shown.unlisted }, shown.unlisted)
						}}
					</p>
				</div>
			</SkyScrollArea>
		</template>

		<SkyScrollArea v-else class="lights__scroll">
			<section v-for="s in sections" :key="s.id" class="lights__section">
				<h3 v-if="sections.length > 1">{{ s.title }}</h3>
				<div class="lights__grid">
					<LightTile
						v-for="r in s.rooms"
						:key="r.key"
						:name="r.title"
						:status="r.status"
						:on="r.on > 0"
						:tint="r.state.tint"
						:level="r.state.brightness"
						:disabled="!r.targets.length || entities.stale.value"
						@switch="switchRoom(r)"
					>
						<button
							v-if="r.detail"
							type="button"
							class="lights__more"
							:data-room="r.key"
							:aria-label="t('widgets.light.each', { room: r.title })"
							@click="show(r.key, $event)"
						>
							<SkyIcon name="chevronEnd" :size="28" />
						</button>
					</LightTile>
				</div>
			</section>
		</SkyScrollArea>
	</div>
</template>

<style scoped>
.lights {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
	block-size: 100%;
	min-block-size: 0;
}
.lights--stale {
	opacity: 0.6;
}
.lights__notice {
	margin: 0;
	padding: var(--sky-space-1) var(--sky-space-2);
	border-radius: var(--sky-radius-s);
	background: var(--sky-warning-bg);
	color: var(--sky-warning-text);
	font-size: var(--sky-text-body);
}
.lights__muted {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-body);
}
.lights__scroll {
	flex: 1;
}
.lights__section + .lights__section {
	margin-block-start: var(--sky-space-3);
}
.lights__section h3,
.lights__group h3 {
	margin: 0 0 var(--sky-space-1);
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
	font-weight: var(--sky-weight-medium);
}
.lights__grid {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr));
	align-content: start;
	gap: var(--sky-hit-gap);
}
.lights__more {
	display: grid;
	flex: none;
	place-items: center;
	inline-size: var(--sky-hit-min);
	min-block-size: var(--sky-hit-min);
	padding: 0;
	border: 0;
	border-radius: var(--sky-radius-m);
	background: none;
	color: var(--sky-text-muted);
	cursor: pointer;
	touch-action: manipulation;
}
.lights__more:focus-visible {
	outline: 4px solid var(--sky-focus);
	outline-offset: -4px;
}
.lights__bar {
	display: flex;
	align-items: center;
	gap: var(--sky-space-2);
	/* Room for the button's bottom edge. */
	padding-block-end: var(--sky-control-edge);
}
.lights__title {
	flex: 1;
}
.lights__detail {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-3);
}
.lights__panel {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
	min-inline-size: 0;
}
.lights__each {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(min(100%, 400px), 1fr));
	align-items: start;
	gap: var(--sky-space-3) var(--sky-hit-gap);
	margin: 0;
	padding: 0;
	list-style: none;
}
.lights__panel + .lights__group {
	padding-block-start: var(--sky-space-3);
	border-block-start: 1px solid var(--sky-border);
}
</style>
