<script setup lang="ts">
/**
 * The labelled targets shown while placing a widget (design 4.2). Each target fills its zone,
 * so it lands within reach of the person who is choosing. The stretch zone never has targets.
 */
import type { Target, WidgetInstance, ZoneSpans } from "@skyhold/core";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState } from "../bridge/useCore";
import { configuredOf, useAppName, useApps } from "../dock/apps";
import { usePlacement } from "./placement";

const props = defineProps<{ dockTopPx: number }>();
const { t, locale } = useI18n();
const placement = usePlacement();
const targets = useCoreState<Target[]>("layout.targets", []);
const zones = useCoreState<ZoneSpans | null>("layout.zones", null);
const instances = useCoreState<Record<string, WidgetInstance>>(
	"widgets.instances",
	{},
);

const { byId } = useApps();
const appName = useAppName();
const name = computed(() => {
	const app = byId(placement.state.app);
	return app ? appName(app) : "";
});

/** What a widget is called: its app's name, or its type's for a layout element. */
function widgetName(id: string): string {
	const w = instances.value[id];
	if (!w) return "";
	const app = w.element ? undefined : byId(configuredOf(w));
	return app ? appName(app) : t(`widgets.${w.type}`);
}

function names(ids: string[]): string {
	const labels = [...new Set(ids.map(widgetName))];
	return new Intl.ListFormat(locale.value, { type: "conjunction" }).format(
		labels,
	);
}

const boxes = computed(() => {
	const z = zones.value;
	if (!z) return [];
	return targets.value.map((target) => {
		const span = z[target.zone];
		const bottom = Math.min(span.bottomPx, props.dockTopPx);
		return {
			target,
			top: span.topPx,
			height: Math.max(0, bottom - span.topPx),
		};
	});
});

function headline(target: Target): string {
	if (target.replaces.length === 0) return t("layout.openHere");
	return target.inUse
		? t("layout.replaceInUse", { names: names(target.replaces) })
		: t("layout.replace", { names: names(target.replaces) });
}

function detail(target: Target): string | null {
	if (target.shrinks)
		return t("layout.shrinks", { name: names([target.shrinks]) });
	if (target.kind === "zone" && target.replaces.length === 0)
		return t("layout.hidesElements", { name: name.value });
	return null;
}
</script>

<template>
	<div
		v-if="placement.state.app"
		class="targets"
		data-covers-web
		@click.self="placement.cancel()"
	>
		<div
			v-if="zones"
			class="targets__stretch"
			:style="{ blockSize: `${zones.stretch.bottomPx}px` }"
		>
			<span>{{ t("layout.noStretchTargets") }}</span>
		</div>
		<button
			v-for="{ target, top, height } in boxes"
			:key="target.targetId"
			type="button"
			class="target"
			:class="[
				`target--${target.zone}`,
				{
					'target--hover': placement.state.hoverTargetId === target.targetId,
					'target--busy': target.inUse,
				},
			]"
			:data-target-id="target.targetId"
			:style="{ insetBlockStart: `${top}px`, blockSize: `${height}px` }"
			@click="placement.choose(target.targetId)"
		>
			<span class="target__badge">{{ t(`layout.zone.${target.zone}`) }}</span>
			<span class="target__headline">{{ headline(target) }}</span>
			<span v-if="detail(target)" class="target__detail">{{
				detail(target)
			}}</span>
			<span
				v-if="target.kind === 'zone' && target.replaces.length === 0"
				class="target__note"
				>{{ t("layout.ambientReturns") }}</span
			>
		</button>
	</div>
</template>

<style scoped>
.targets {
	position: absolute;
	inset: 0;
	z-index: 30;
	background: var(--sky-scrim);
}
.targets__stretch {
	position: absolute;
	inset-inline: var(--sky-space-3);
	inset-block-start: 0;
	display: grid;
	place-items: center;
	pointer-events: none;
}
.targets__stretch > span {
	padding: var(--sky-space-2) var(--sky-space-3);
	border-radius: var(--sky-radius-m);
	background: var(--sky-surface-muted);
	color: var(--sky-text-muted);
	font-size: var(--sky-text-body);
	font-style: italic;
}
.target {
	position: absolute;
	inset-inline: var(--sky-space-3);
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: var(--sky-space-2);
	margin-block: var(--sky-space-2);
	padding: var(--sky-space-4);
	box-sizing: border-box;
	border: 6px solid var(--sky-text);
	border-radius: var(--sky-radius-l);
	background: var(--sky-surface);
	color: var(--sky-text);
	font: inherit;
	text-align: center;
	cursor: pointer;
	touch-action: manipulation;
}
.target--shared {
	border-style: dashed;
}
.target--hover {
	border-color: var(--sky-accent);
	background: color-mix(in srgb, var(--sky-accent) 12%, var(--sky-surface));
}
.target__badge {
	padding: var(--sky-space-1) var(--sky-space-2);
	border-radius: var(--sky-radius-s);
	background: var(--sky-accent);
	color: var(--sky-accent-text);
	font-size: var(--sky-text-body);
	font-weight: var(--sky-weight-bold);
	text-transform: uppercase;
}
.target--shared .target__badge {
	background: var(--sky-shared);
	color: var(--sky-shared-text);
}
.target__headline {
	font-size: var(--sky-text-heading);
	font-weight: var(--sky-weight-bold);
}
.target__detail {
	max-inline-size: 36ch;
	font-size: var(--sky-text-large);
}
.target__note {
	font-size: var(--sky-text-body);
	color: var(--sky-text-muted);
}
</style>
