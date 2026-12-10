<script setup lang="ts">
import SkyScrollArea from "./SkyScrollArea.vue";

const model = defineModel<string>({ required: true });
defineProps<{
	tabs: Array<{ id: string; label: string }>;
	label: string;
	/**
	 * A column for a short, wide app: the tabs stack, the current one joined to the content at the
	 * inline end, and a long column scrolls with its visible controls (`SkyScrollArea`).
	 */
	vertical?: boolean;
}>();
</script>

<template>
	<SkyScrollArea v-if="vertical" class="sky-tabs-scroll">
		<div
			class="sky-tabs sky-tabs--vertical"
			role="tablist"
			aria-orientation="vertical"
			:aria-label="label"
		>
			<button
				v-for="tab in tabs"
				:key="tab.id"
				type="button"
				role="tab"
				class="sky-tabs__tab"
				:aria-selected="model === tab.id"
				@click="model = tab.id"
			>
				{{ tab.label }}
			</button>
		</div>
	</SkyScrollArea>
	<div v-else class="sky-tabs" role="tablist" :aria-label="label">
		<button
			v-for="tab in tabs"
			:key="tab.id"
			type="button"
			role="tab"
			class="sky-tabs__tab"
			:aria-selected="model === tab.id"
			@click="model = tab.id"
		>
			{{ tab.label }}
		</button>
	</div>
</template>

<style scoped>
/*
 * A tab strip: tabs sit on one baseline and the current tab is underlined in the accent and
 * joined to the content below, so it reads as navigation, not as a set of buttons or chips. A
 * long strip wraps rather than scrolling sideways, so no tab is behind a hidden gesture.
 */
.sky-tabs {
	display: flex;
	align-items: flex-end;
	gap: 4px;
	flex-wrap: wrap;
	/* The baseline is drawn inside, so the current tab sits on it without overflowing. */
	box-shadow: inset 0 -2px 0 var(--sky-border);
}
.sky-tabs__tab {
	flex: none;
	min-block-size: var(--sky-hit-min);
	padding-inline: var(--sky-space-3);
	border: 2px solid transparent;
	border-block-end: none;
	border-start-start-radius: var(--sky-radius-control);
	border-start-end-radius: var(--sky-radius-control);
	background: transparent;
	color: var(--sky-text-muted);
	font: inherit;
	font-size: var(--sky-text-body);
	font-weight: var(--sky-weight-medium);
	cursor: pointer;
	touch-action: manipulation;
	box-shadow: inset 0 -6px 0 transparent;
}
.sky-tabs__tab:hover {
	color: var(--sky-text);
}
.sky-tabs__tab[aria-selected="true"] {
	border-color: var(--sky-border);
	background: var(--sky-surface);
	color: var(--sky-text);
	font-weight: var(--sky-weight-bold);
	box-shadow: inset 0 -6px 0 var(--sky-accent);
}
.sky-tabs__tab:focus-visible {
	outline: 4px solid var(--sky-focus);
	outline-offset: -4px;
}
/* Vertical: a column of full-width tabs; the current one is joined to the content beside it. */
.sky-tabs-scroll {
	flex: 0 1 auto;
	min-block-size: 0;
}
.sky-tabs--vertical {
	flex-direction: column;
	flex-wrap: nowrap;
	align-items: stretch;
	box-shadow: none;
}
.sky-tabs--vertical .sky-tabs__tab {
	position: relative;
	overflow: hidden;
	border: 2px solid transparent;
	border-inline-end: none;
	border-radius: 0;
	border-start-start-radius: var(--sky-radius-control);
	border-end-start-radius: var(--sky-radius-control);
	box-shadow: none;
	text-align: start;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.sky-tabs--vertical .sky-tabs__tab[aria-selected="true"] {
	border-color: var(--sky-border);
	border-inline-end: none;
	box-shadow: none;
}
.sky-tabs--vertical .sky-tabs__tab[aria-selected="true"]::after {
	content: "";
	position: absolute;
	inset-block: 0;
	inset-inline-end: 0;
	inline-size: 6px;
	background: var(--sky-accent);
}
</style>
