<script setup lang="ts">
/**
 * The reach zones in edit mode, drawn rather than described: a strip down the start of each, with
 * a figure for who reaches it. While an element is held, the zones that suit it light up and the
 * others dim and carry a warning sign; the one it would go in stands out.
 */
import type { Zone } from "@skyhold/core";
import { SkyIcon } from "@skyhold/ui-kit";
import { useI18n } from "vue-i18n";

defineProps<{
	areas: Array<{ zone: Zone; topPx: number; heightPx: number }>;
	/** Whether the held element suits a zone; null while nothing is held. */
	suits: ((zone: Zone) => boolean) | null;
	over: Zone | null;
}>();
const { t } = useI18n();
const ICON: Record<Zone, string> = {
	stretch: "reachUp",
	adult: "adult",
	shared: "adultAndChild",
};
</script>

<template>
	<div
		v-for="a in areas"
		:key="a.zone"
		class="zone"
		:class="[
			`zone--${a.zone}`,
			{
				'zone--good': suits?.(a.zone),
				'zone--poor': suits && !suits(a.zone),
				'zone--over': over === a.zone,
			},
		]"
		:style="{
			insetBlockStart: `${a.topPx}px`,
			blockSize: `${a.heightPx}px`,
		}"
		:data-zone-rail="a.zone"
		:data-zone-fit="suits ? (suits(a.zone) ? 'good' : 'poor') : undefined"
	>
		<div class="zone__rail" role="img" :aria-label="t(`layout.zone.${a.zone}`)">
			<SkyIcon
				v-if="a.heightPx > 90"
				:name="suits && !suits(a.zone) ? 'alert' : ICON[a.zone]"
				:size="40"
			/>
			<span v-if="a.heightPx > 220" class="zone__name" aria-hidden="true">{{
				t(`layout.zoneName.${a.zone}`)
			}}</span>
		</div>
	</div>
</template>

<style scoped>
.zone {
	--zone: var(--sky-text-muted);
	position: absolute;
	inset-inline: 0;
	z-index: 3;
	pointer-events: none;
}
.zone--adult {
	--zone: var(--sky-accent);
}
.zone--shared {
	--zone: var(--sky-shared);
}
.zone__rail {
	position: absolute;
	inset-block: 4px;
	inset-inline-start: var(--sky-space-1);
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: var(--sky-space-2);
	inline-size: 56px;
	border-radius: var(--sky-radius-m);
	background: color-mix(in srgb, var(--zone) 24%, var(--sky-bg));
	color: var(--zone);
}
.zone__name {
	font-size: var(--sky-text-small);
	font-weight: var(--sky-weight-bold);
	writing-mode: vertical-rl;
	transform: rotate(180deg);
}
/* Over the rows, under what is being placed. */
.zone--good {
	background: color-mix(in srgb, var(--zone) 10%, transparent);
}
.zone--poor {
	background: color-mix(in srgb, var(--sky-bg) 60%, transparent);
}
.zone--poor .zone__rail {
	background: var(--sky-surface-muted);
	color: var(--sky-text-muted);
}
.zone--over .zone__rail {
	background: var(--zone);
	color: var(--sky-bg);
}
.zone--poor.zone--over .zone__rail {
	background: var(--sky-warning-bg);
	color: var(--sky-warning-text);
}
</style>
