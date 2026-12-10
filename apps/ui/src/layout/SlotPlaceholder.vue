<script setup lang="ts">
/**
 * An element or widget in edit mode (ADR-024): what goes there rather than live content. It shows
 * its icon and name, and a warning sign for each note, saying why only while it is held. The
 * element held shows its own controls: Settings, when it has any, and Remove.
 *
 * The placeholder is a size container, so what it shows depends on its own cell, not on the
 * screen, while every control keeps its full hit size.
 */
import { SkyButton, SkyIcon } from "@skyhold/ui-kit";
import { useI18n } from "vue-i18n";

defineProps<{
	/** The element or widget type; with `unavailable`, a type nothing provides. */
	type: string;
	icon: string;
	unavailable: boolean;
	slotId: string;
	/** Marks the placeholder, so a move can glide from where it was (FLIP). */
	widgetId: string | null;
	notes: Array<{ kind: "too-small" | "zone"; text: string }>;
	held: boolean;
	/** Show the element's controls. */
	tools: boolean;
	/** Which settings it opens: the Photos element's own, the element settings, or none. */
	settings: "photos" | "element" | null;
}>();
defineEmits<{ settings: []; remove: [] }>();
const { t } = useI18n();
</script>

<template>
	<div
		class="slot__placeholder"
		:class="{ 'slot__placeholder--unavailable': unavailable }"
		:data-placeholder="type"
		:data-ph-widget="widgetId ?? undefined"
	>
		<div class="slot__body">
			<span class="slot__label">
				<SkyIcon class="slot__icon" :name="icon" :size="48" />
				<span class="slot__name">{{
					unavailable
						? t("layout.edit.unavailable", { type })
						: t(`widgets.${type}`)
				}}</span>
			</span>
			<!-- Why only when tapped; the sign is there for everyone. -->
			<span
				v-for="note in notes"
				:key="note.kind"
				class="slot__note"
				role="img"
				:aria-label="note.text"
				:data-note="note.kind"
			>
				<SkyIcon name="alert" :size="24" />
				<span v-if="held" class="slot__note-text">{{ note.text }}</span>
			</span>
			<div v-if="tools" class="slot__tools">
				<SkyButton
					v-if="settings"
					variant="quiet"
					icon="settings"
					:label="
						t(
							settings === 'photos'
								? 'layout.photos.open'
								: 'layout.elementSettings.open',
						)
					"
					:data-element-settings="slotId"
					@click="$emit('settings')"
				/>
				<SkyButton
					variant="quiet"
					icon="trash"
					:label="t('layout.edit.remove')"
					:data-remove="slotId"
					@click="$emit('remove')"
				/>
			</div>
		</div>
	</div>
</template>

<style scoped>
.slot__placeholder {
	container: placeholder / size;
	block-size: 100%;
	/* Clear of the width grips, which straddle the edges between elements. */
	padding: var(--sky-space-1) calc(var(--sky-hit-min) / 2);
	box-sizing: border-box;
	overflow: hidden;
	border-radius: var(--sky-radius-l);
	background: var(--sky-surface);
	color: var(--sky-text-muted);
	text-align: center;
}
.slot__placeholder--unavailable {
	background: var(--sky-surface-muted);
}
.slot__body {
	display: flex;
	flex-direction: column;
	align-items: center;
	/* safe: content taller than the cell starts at the top rather than losing its top. */
	justify-content: safe center;
	gap: var(--sky-space-1);
	block-size: 100%;
}
.slot__label {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: 4px;
	min-inline-size: 0;
}
.slot__name {
	color: var(--sky-text);
	font-size: var(--sky-text-body);
	font-weight: var(--sky-weight-medium);
}
.slot__note {
	display: inline-flex;
	align-items: center;
	gap: 6px;
	max-inline-size: 100%;
	padding: 4px var(--sky-space-1);
	border-radius: var(--sky-radius-s);
	background: var(--sky-warning-bg);
	color: var(--sky-warning-text);
	font-size: var(--sky-text-small);
}
.slot__note-text {
	text-align: start;
}
/* Above the canvas's drag surface, so they take taps. */
.slot__tools {
	position: relative;
	z-index: 5;
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: center;
	gap: var(--sky-space-1);
}
/* A short cell: one row (wrapping if it must), a smaller icon, short notes. */
@container placeholder (max-height: 260px) {
	.slot__body {
		flex-direction: row;
		flex-wrap: wrap;
		align-content: safe center;
		justify-content: center;
		column-gap: var(--sky-space-2);
	}
	.slot__label {
		flex-direction: row;
		gap: var(--sky-space-1);
	}
	.slot__icon {
		inline-size: 32px;
		block-size: 32px;
	}
}
/* Too little room for labelled buttons: icons only, the label kept for screen readers. */
@container placeholder ((max-height: 260px) and (max-width: 560px)) or (max-width: 280px) {
	.slot__tools :deep(.sky-button) {
		padding-inline: 0;
	}
	.slot__tools :deep(.sky-button__label) {
		position: absolute;
		inline-size: 1px;
		block-size: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
}
@container placeholder (max-height: 130px) {
	.slot__icon {
		display: none;
	}
}
</style>
