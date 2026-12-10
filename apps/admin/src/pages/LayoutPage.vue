<script setup lang="ts">
/**
 * Layout: the default ambient (glance) layout, which the panel's Reset to default puts back in
 * edit mode. The administrator can make the panel's current layout the default, or go back to
 * the packaged one. Neither changes what the panel shows now.
 */
import { computed, onMounted } from "vue";
import { useI18n } from "vue-i18n";
import { op } from "../api";
import { formatTime } from "../i18n";
import { useAction, useOp } from "../use";

const { t, te } = useI18n();
const view = useOp("layouts.read");
const action = useAction();
onMounted(view.load);

const ambient = computed(() =>
	view.data.value?.layouts.find((l) => l.layoutId === "ambient"),
);
const elementName = (type: string) =>
	te(`layout.elements.${type}`) ? t(`layout.elements.${type}`) : type;

async function change(
	name: "layouts.setDefault" | "layouts.resetDefault",
	done: string,
) {
	const r = await action.run(
		() => op(name, { layoutId: "ambient" }),
		() => t(done),
	);
	if (r && view.data.value)
		view.data.value.layouts = view.data.value.layouts.map((l) =>
			l.layoutId === r.layoutId ? r : l,
		);
}
const useCurrent = () => change("layouts.setDefault", "layout.usedCurrent");
const usePackaged = () => change("layouts.resetDefault", "layout.usedPackaged");
</script>

<template>
	<h1>{{ t("nav.layout") }}</h1>
	<p v-if="view.error.value" class="error">{{ view.error.value }}</p>
	<div v-if="ambient" class="card">
		<h2>{{ t("layout.ambient") }}</h2>
		<p>{{ t("layout.explain") }}</p>
		<p>
			<strong v-if="ambient.custom">{{
				t("layout.customSince", { at: formatTime(ambient.setAt) })
			}}</strong>
			<strong v-else>{{ t("layout.packaged") }}</strong>
		</p>
		<p class="muted">
			{{
				ambient.savedIsDefault
					? t("layout.panelMatches")
					: t("layout.panelDiffers")
			}}
		</p>

		<div class="previews">
			<figure
				v-for="[key, layout] in [
					['default', ambient.default],
					['panel', ambient.saved],
				] as const"
				:key="key"
				class="preview"
			>
				<figcaption>{{ t(`layout.preview.${key}`) }}</figcaption>
				<ol class="bands" :aria-label="t(`layout.preview.${key}`)">
					<li
						v-for="band in layout.bands"
						:key="band.id"
						class="band"
						:class="`band--${band.zone}`"
					>
						<span class="zone">{{ t(`layout.zones.${band.zone}`) }}</span>
						<ul class="slots">
							<li
								v-for="slot in band.slots"
								:key="slot.id"
								class="slot"
								:style="{ flexGrow: slot.weight }"
							>
								{{
									slot.element ? elementName(slot.element) : t("layout.empty")
								}}
							</li>
							<li v-if="band.slots.length === 0" class="slot slot--empty">
								{{ t("layout.empty") }}
							</li>
						</ul>
					</li>
				</ol>
			</figure>
		</div>

		<button
			type="button"
			class="primary"
			:disabled="action.busy.value || ambient.savedIsDefault"
			@click="useCurrent"
		>
			{{ t("layout.useCurrent") }}
		</button>
		<button
			type="button"
			:disabled="action.busy.value || !ambient.custom"
			@click="usePackaged"
		>
			{{ t("layout.usePackaged") }}
		</button>
		<p class="muted">{{ t("layout.panelUnchanged") }}</p>
	</div>
	<p v-if="action.error.value" class="error" role="alert">
		{{ action.error.value }}
	</p>
	<p v-if="action.result.value" class="ok" role="status">
		{{ action.result.value }}
	</p>
</template>

<style scoped>
.previews {
	display: flex;
	flex-wrap: wrap;
	gap: 1rem;
	margin-block-end: 1rem;
}
.preview {
	flex: 1 1 16rem;
	margin: 0;
}
figcaption {
	font-weight: 600;
	margin-block-end: 0.25rem;
}
.bands,
.slots {
	list-style: none;
	margin: 0;
	padding: 0;
}
.band {
	border: 1px solid var(--sky-border);
	border-radius: 4px;
	padding: 0.35rem;
	margin-block-end: 0.35rem;
}
.zone {
	display: block;
	font-size: 0.8rem;
	color: var(--sky-text-muted);
	margin-block-end: 0.25rem;
}
.slots {
	display: flex;
	gap: 0.35rem;
}
.slot {
	flex: 1 1 0;
	min-inline-size: 0;
	overflow-wrap: anywhere;
	background: var(--sky-bg);
	border: 1px solid var(--sky-border);
	border-radius: 3px;
	padding: 0.3rem 0.4rem;
	font-size: 0.9rem;
}
.slot--empty {
	color: var(--sky-text-muted);
	font-style: italic;
}
</style>
