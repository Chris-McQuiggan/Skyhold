<script setup lang="ts">
/**
 * UK Transit's settings as a form (ADR-031; docs/plugins/uk-transit.md#settings-form):
 * lines for line status and departure boards, each chosen from the plugin's lookups rather than
 * typed. It edits the same settings text as the JSON box below it, so saving, the unsaved marker
 * and the raw editor work as before; settings it does not show (the URLs) are kept as they are.
 *
 * What needs a connection that is not set up (a key, and its URL where it has one) is hidden, and
 * a panel lists those connections, what each adds and where to get it.
 */
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import type { CredentialsView } from "@skyhold/shell/admin-contract";
import { op } from "../api";
import AboutService from "./AboutService.vue";
import type { LookupItem } from "@skyhold/sdk";
import LookupSearch from "./LookupSearch.vue";

interface Board {
	id: string;
	name?: string;
	station: string;
	platforms?: string[];
	direction?: string;
	lines?: string[];
	callingAt?: string;
	unknownPlatform?: "hide" | "show";
	walkMinutes?: number;
}
type Line = string | { id: string; name?: string; colour?: string };
interface Settings {
	lines?: Line[];
	allCompanies?: boolean;
	boards?: Board[];
	[other: string]: unknown;
}

const props = withDefaults(
	defineProps<{
		instanceId: string;
		/** Lookups ask the hub, which knows only saved instances. */
		saved: boolean;
		/** Settings that come from environment variables, so are set though not in the text. */
		fromEnv?: readonly string[];
	}>(),
	{ fromEnv: () => [] },
);
const text = defineModel<string>({ required: true });
/** Asks the instance's card to open its Connection and keys, where the keys and URLs are set. */
const emit = defineEmits<{ connection: [] }>();
const { t } = useI18n();

const settings = ref<Settings | null>(null);
let written = "";
function read(value: string) {
	if (value === written) return;
	try {
		const parsed = JSON.parse(value || "{}") as unknown;
		settings.value =
			parsed && typeof parsed === "object" && !Array.isArray(parsed)
				? (parsed as Settings)
				: null;
	} catch {
		settings.value = null;
	}
}
watch(text, read, { immediate: true });
/** Write the form back as the settings text. */
function write() {
	if (!settings.value) return;
	written = JSON.stringify(settings.value, null, 2);
	text.value = written;
}

// --- Which connections are set up --------------------------------------------------------
const status = ref<CredentialsView | null>(null);
onMounted(async () => {
	try {
		status.value = await op("credentials.status");
	} catch {
		// Unknown: nothing is hidden.
	}
});
const connections = computed(
	() => status.value?.connections?.["uk-transit"] ?? [],
);
/** Whether a connection has its key, and its URL where it has one; true while unknown. */
function ready(id: string): boolean {
	const c = connections.value.find((x) => x.id === id);
	if (!status.value || !c) return true;
	const keySet = (status.value.credentials ?? []).some(
		(r) =>
			r.scope === `plugin:${props.instanceId}` &&
			r.name === c.key &&
			r.source !== "missing",
	);
	const url = c.url;
	const urlSet =
		!url ||
		props.fromEnv.includes(url) ||
		(typeof settings.value?.[url] === "string" && !!settings.value[url]);
	return keySet && urlSet;
}
/** National Rail boards run only with the Live Departure Board. */
const railBoards = computed(() => ready("rail-board"));
/** National Rail stations are found only with the Stations feed as well. */
const railSearch = computed(() => railBoards.value && ready("stations"));
const missing = computed(() => connections.value.filter((c) => !ready(c.id)));
/** Where a board's station is searched: TfL's and National Rail's, or one of them. */
const where = ref<"stations" | "tfl-stations" | "rail-stations">("stations");
const searchKind = computed(() =>
	railSearch.value ? where.value : "tfl-stations",
);

/** Names learnt from lookups, so a chosen id reads as a name. */
const names = reactive<Record<string, string>>({});
const learn = (item: LookupItem) => (names[item.id] = item.name);
const lineId = (l: Line) => (typeof l === "string" ? l : l.id);
const lineName = (l: Line) =>
	(typeof l === "object" && l.name) || names[lineId(l)] || lineId(l);

// --- Lines -------------------------------------------------------------------------------
const lines = computed(() => settings.value?.lines ?? []);
function addLine(item: LookupItem) {
	if (!settings.value) return;
	learn(item);
	settings.value.lines = [...lines.value, item.id];
	write();
}
function moveLine(i: number, by: -1 | 1) {
	const list = [...lines.value];
	const j = i + by;
	if (!settings.value || j < 0 || j >= list.length) return;
	[list[i], list[j]] = [list[j]!, list[i]!];
	settings.value.lines = list;
	write();
}
function removeLine(i: number) {
	if (!settings.value) return;
	settings.value.lines = lines.value.filter((_, k) => k !== i);
	write();
}
function setAllCompanies(on: boolean) {
	if (!settings.value) return;
	settings.value.allCompanies = on;
	write();
}

// --- Boards ------------------------------------------------------------------------------
const boards = computed(() => settings.value?.boards ?? []);
const source = (b: Board) => (b.station.startsWith("nr:") ? "nr" : "tfl");
/** A board's id: from its station's name, kept when the name changes, distinct. */
function newId(name: string): string {
	const base =
		name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-|-$/g, "")
			.slice(0, 40) || "board";
	let id = base;
	for (let n = 2; boards.value.some((b) => b.id === id); n++)
		id = `${base}-${n}`;
	return id;
}
function addBoard(item: LookupItem) {
	if (!settings.value) return;
	learn(item);
	settings.value.boards = [
		...boards.value,
		{ id: newId(item.name), name: item.name, station: item.id },
	];
	write();
}
/** Change one board, dropping fields left empty so the plugin's defaults apply. */
function setBoard(i: number, change: Partial<Board>) {
	if (!settings.value) return;
	const next: Record<string, unknown> = { ...boards.value[i]!, ...change };
	for (const [k, v] of Object.entries(next))
		if (v === undefined || v === "" || (Array.isArray(v) && !v.length))
			delete next[k];
	settings.value.boards = boards.value.map((b, k) =>
		k === i ? (next as unknown as Board) : b,
	);
	write();
}
function changeStation(i: number, item: LookupItem) {
	learn(item);
	const b = boards.value[i]!;
	const sameSource = source(b) === (item.id.startsWith("nr:") ? "nr" : "tfl");
	// Platforms, direction and lines belong to the old station.
	setBoard(i, {
		station: item.id,
		name: !b.name || b.name === names[b.station] ? item.name : b.name,
		platforms: undefined,
		direction: undefined,
		lines: undefined,
		...(sameSource ? {} : { callingAt: undefined }),
	});
	changing.value = null;
}
function moveBoard(i: number, by: -1 | 1) {
	const list = [...boards.value];
	const j = i + by;
	if (!settings.value || j < 0 || j >= list.length) return;
	[list[i], list[j]] = [list[j]!, list[i]!];
	settings.value.boards = list;
	write();
}
function removeBoard(i: number) {
	if (!settings.value) return;
	settings.value.boards = boards.value.filter((_, k) => k !== i);
	write();
}
const platformsOf = (b: Board) => b.platforms ?? [];
function addPlatform(i: number, p: string) {
	const value = p.trim();
	const b = boards.value[i]!;
	if (!value || platformsOf(b).includes(value)) return;
	setBoard(i, { platforms: [...platformsOf(b), value] });
}
function removePlatform(i: number, p: string) {
	const b = boards.value[i]!;
	setBoard(i, { platforms: platformsOf(b).filter((x) => x !== p) });
}
function addBoardLine(i: number, item: LookupItem) {
	learn(item);
	const b = boards.value[i]!;
	setBoard(i, { lines: [...(b.lines ?? []), item.id] });
}
function removeBoardLine(i: number, id: string) {
	const b = boards.value[i]!;
	setBoard(i, { lines: (b.lines ?? []).filter((x) => x !== id) });
}

/** The board whose station is being changed, if any. */
const changing = ref<number | null>(null);
/** A platform being typed, per board. */
const typedPlatform = reactive<Record<string, string>>({});
const stationLabel = (b: Board) =>
	`${names[b.station] ?? b.name ?? ""} (${b.station})`.trim();
</script>

<template>
	<div class="transit" data-transit-form>
		<p v-if="!settings" class="banner">{{ t("transit.notJson") }}</p>
		<template v-else>
			<p v-if="!props.saved" class="banner">{{ t("transit.saveFirst") }}</p>

			<details v-if="missing.length" class="setup" data-setup open>
				<summary>
					{{ t("transit.setup.title", { count: missing.length }) }}
				</summary>
				<p class="muted">{{ t("transit.setup.intro") }}</p>
				<ul>
					<li v-for="c in missing" :key="c.id" :data-missing="c.id">
						<strong>{{ c.name }}</strong>
						<AboutService :purpose="c.purpose" :help="c.help" />
					</li>
				</ul>
				<p>
					<button type="button" @click="emit('connection')">
						{{ t("transit.setup.credentials") }}
					</button>
				</p>
			</details>

			<h4>{{ t("transit.lines") }}</h4>
			<p class="muted">
				{{
					ready("service-indicator")
						? t("transit.linesHintRoutes")
						: t("transit.linesHint")
				}}
			</p>
			<p v-if="!lines.length" class="muted">{{ t("transit.noLines") }}</p>
			<ol v-else class="chosen">
				<li v-for="(l, i) in lines" :key="lineId(l)" :data-line="lineId(l)">
					<span>{{ lineName(l) }}</span>
					<span class="muted mono"> {{ lineId(l) }}</span>
					<button
						type="button"
						:aria-label="t('transit.moveUp', { what: lineName(l) })"
						:disabled="i === 0"
						@click="moveLine(i, -1)"
					>
						↑
					</button>
					<button
						type="button"
						:aria-label="t('transit.moveDown', { what: lineName(l) })"
						:disabled="i === lines.length - 1"
						@click="moveLine(i, 1)"
					>
						↓
					</button>
					<button type="button" @click="removeLine(i)">
						{{ t("transit.remove") }}
					</button>
				</li>
			</ol>
			<LookupSearch
				v-if="props.saved"
				:instance-id="instanceId"
				kind="lines"
				local
				:label="t('transit.addLine')"
				:exclude="lines.map(lineId)"
				@choose="addLine"
			/>
			<label>
				<input
					type="checkbox"
					:checked="settings.allCompanies === true"
					@change="setAllCompanies(($event.target as HTMLInputElement).checked)"
				/>
				{{ t("transit.allCompanies") }}
			</label>

			<h4>{{ t("transit.boards") }}</h4>
			<p v-if="!boards.length" class="muted">{{ t("transit.noBoards") }}</p>
			<fieldset
				v-for="(b, i) in boards"
				:key="b.id"
				class="board"
				:data-board="b.id"
			>
				<legend>{{ b.name || stationLabel(b) }}</legend>
				<label>
					<span>{{ t("transit.boardName") }}</span>
					<input
						:value="b.name ?? ''"
						@change="
							setBoard(i, { name: ($event.target as HTMLInputElement).value })
						"
					/>
				</label>
				<p>
					{{ t("transit.station") }}
					<strong>{{ stationLabel(b) }}</strong>
					<span class="muted">
						·
						{{
							source(b) === "nr"
								? t("transit.sourceNr")
								: t("transit.sourceTfl")
						}}</span
					>
					<button
						v-if="props.saved"
						type="button"
						@click="changing = changing === i ? null : i"
					>
						{{ t("transit.changeStation") }}
					</button>
				</p>
				<p v-if="source(b) === 'nr' && !railBoards" class="banner" data-needs>
					{{ t("transit.needsRailBoard") }}
					<button type="button" @click="emit('connection')">
						{{ t("transit.setup.credentials") }}
					</button>
				</p>
				<LookupSearch
					v-if="changing === i"
					:instance-id="instanceId"
					:kind="searchKind"
					:label="t('transit.findStation')"
					@choose="changeStation(i, $event)"
				/>

				<div>
					<span>{{ t("transit.platforms") }}</span>
					<span v-if="!platformsOf(b).length" class="muted">
						{{ t("transit.everyPlatform") }}</span
					>
					<span
						v-for="p in platformsOf(b)"
						:key="p"
						class="chip"
						:data-platform="p"
					>
						{{ p }}
						<button
							type="button"
							:aria-label="t('transit.removePlatform', { platform: p })"
							@click="removePlatform(i, p)"
						>
							×
						</button>
					</span>
				</div>
				<LookupSearch
					v-if="props.saved && (source(b) === 'tfl' || railBoards)"
					:key="`platforms-${b.station}`"
					:instance-id="instanceId"
					kind="platforms"
					local
					:about="b.station"
					:label="t('transit.addPlatform')"
					:exclude="platformsOf(b)"
					@choose="addPlatform(i, $event.id)"
				/>
				<form
					class="inline"
					@submit.prevent="
						addPlatform(i, typedPlatform[b.id] ?? '');
						typedPlatform[b.id] = '';
					"
				>
					<label>
						<span>{{ t("transit.typePlatform") }}</span>
						<input v-model="typedPlatform[b.id]" autocomplete="off" />
					</label>
					<button type="submit" :disabled="!typedPlatform[b.id]?.trim()">
						{{ t("transit.add") }}
					</button>
				</form>
				<label v-if="platformsOf(b).length">
					<span>{{ t("transit.unknownPlatform") }}</span>
					<select
						:value="b.unknownPlatform ?? 'hide'"
						@change="
							setBoard(i, {
								unknownPlatform: ($event.target as HTMLSelectElement).value as
									'hide' | 'show',
							})
						"
					>
						<option value="hide">{{ t("transit.unknownHide") }}</option>
						<option value="show">{{ t("transit.unknownShow") }}</option>
					</select>
				</label>

				<template v-if="source(b) === 'tfl'">
					<label>
						<span>{{ t("transit.direction") }}</span>
						<input
							:value="b.direction ?? ''"
							:placeholder="t('transit.directionHint')"
							@change="
								setBoard(i, {
									direction: ($event.target as HTMLInputElement).value.trim(),
								})
							"
						/>
					</label>
					<div>
						<span>{{ t("transit.boardLines") }}</span>
						<span v-if="!(b.lines ?? []).length" class="muted">
							{{ t("transit.everyLine") }}</span
						>
						<span v-for="l in b.lines ?? []" :key="l" class="chip">
							{{ names[l] ?? l }}
							<button
								type="button"
								:aria-label="t('transit.removeLine', { line: names[l] ?? l })"
								@click="removeBoardLine(i, l)"
							>
								×
							</button>
						</span>
					</div>
					<LookupSearch
						v-if="props.saved"
						:key="`lines-${b.station}`"
						:instance-id="instanceId"
						kind="station-lines"
						local
						:about="b.station"
						:label="t('transit.addBoardLine')"
						:exclude="b.lines ?? []"
						@choose="addBoardLine(i, $event)"
					/>
				</template>
				<template v-else>
					<p v-if="railSearch || b.callingAt">
						{{ t("transit.callingAt") }}
						<strong v-if="b.callingAt">
							{{ names[`nr:${b.callingAt}`] ?? b.callingAt }}
						</strong>
						<span v-else class="muted">{{ t("transit.anyDestination") }}</span>
						<button
							v-if="b.callingAt"
							type="button"
							@click="setBoard(i, { callingAt: undefined })"
						>
							{{ t("transit.clear") }}
						</button>
					</p>
					<LookupSearch
						v-if="props.saved && railSearch"
						:instance-id="instanceId"
						kind="rail-stations"
						:label="t('transit.findCallingAt')"
						@choose="
							learn($event);
							setBoard(i, { callingAt: $event.id.slice(3) });
						"
					/>
				</template>

				<label>
					<span>{{ t("transit.walkMinutes") }}</span>
					<input
						type="number"
						min="0"
						max="60"
						:value="b.walkMinutes ?? 0"
						@change="
							setBoard(i, {
								walkMinutes:
									Number(($event.target as HTMLInputElement).value) ||
									undefined,
							})
						"
					/>
				</label>
				<p class="muted mono">{{ t("transit.boardId", { id: b.id }) }}</p>
				<button type="button" :disabled="i === 0" @click="moveBoard(i, -1)">
					{{ t("transit.up") }}
				</button>
				<button
					type="button"
					:disabled="i === boards.length - 1"
					@click="moveBoard(i, 1)"
				>
					{{ t("transit.down") }}
				</button>
				<button type="button" class="danger" @click="removeBoard(i)">
					{{ t("transit.removeBoard") }}
				</button>
			</fieldset>
			<fieldset v-if="props.saved && railSearch" class="where" data-where>
				<legend>{{ t("transit.where.title") }}</legend>
				<label
					v-for="w in ['stations', 'tfl-stations', 'rail-stations'] as const"
					:key="w"
				>
					<input v-model="where" type="radio" :value="w" />
					{{ t(`transit.where.${w}`) }}
				</label>
			</fieldset>
			<LookupSearch
				v-if="props.saved"
				:key="searchKind"
				:instance-id="instanceId"
				:kind="searchKind"
				:label="t('transit.addBoard')"
				@choose="addBoard"
			/>
		</template>
	</div>
</template>

<style scoped>
.setup {
	border: 1px solid var(--sky-border);
	border-radius: 6px;
	padding: 0.5rem 0.75rem;
	margin-block: 0.5rem 1rem;
}
.setup ul {
	padding-inline-start: 1.25rem;
}
.where {
	border: none;
	padding: 0;
	display: flex;
	flex-wrap: wrap;
	gap: 0.75rem;
}
.chosen {
	padding-inline-start: 1.5rem;
}
.chosen li {
	padding-block: 0.15rem;
}
.board {
	border: 1px solid var(--sky-border);
	border-radius: 6px;
	padding: 0.75rem;
	margin-block: 0.75rem;
}
.chip {
	display: inline-flex;
	align-items: center;
	gap: 0.25rem;
	border: 1px solid var(--sky-border);
	border-radius: 999px;
	padding-inline: 0.5rem;
	margin-inline-start: 0.25rem;
}
.inline {
	display: flex;
	flex-wrap: wrap;
	gap: 0.5rem;
	align-items: end;
}
</style>
