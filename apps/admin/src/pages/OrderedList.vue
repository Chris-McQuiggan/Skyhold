<script setup lang="ts">
/** Chosen things in order, one to a row: move up or down, or remove. */
import { useI18n } from "vue-i18n";

export interface OrderedRow {
	key: string;
	name: string;
	/** Where it comes from, or its state: in a column of its own. */
	note?: string;
	/** Something is wrong with it, in words. */
	problem?: string;
	/** Instead of "Remove": asks to confirm. */
	removeLabel?: string;
	/** It cannot be removed. */
	fixed?: boolean;
}

defineProps<{ rows: OrderedRow[]; label: string }>();
const emit = defineEmits<{
	move: [index: number, by: -1 | 1];
	remove: [key: string];
}>();
const { t } = useI18n();
</script>

<template>
	<ol class="ordered" :aria-label="label">
		<li
			v-for="(row, i) in rows"
			:key="row.key"
			class="ordered__row"
			:data-item="row.key"
		>
			<span class="ordered__number" aria-hidden="true">{{ i + 1 }}</span>
			<span class="ordered__name">
				{{ row.name }}
				<span v-if="row.problem" class="ordered__problem">{{
					row.problem
				}}</span>
			</span>
			<span class="ordered__note">{{ row.note }}</span>
			<span class="ordered__actions">
				<button
					type="button"
					class="ordered__icon"
					:disabled="i === 0"
					:aria-label="t('apps.up', { name: row.name })"
					:title="t('apps.up', { name: row.name })"
					@click="emit('move', i, -1)"
				>
					↑
				</button>
				<button
					type="button"
					class="ordered__icon"
					:disabled="i === rows.length - 1"
					:aria-label="t('apps.down', { name: row.name })"
					:title="t('apps.down', { name: row.name })"
					@click="emit('move', i, 1)"
				>
					↓
				</button>
				<button
					type="button"
					:class="row.removeLabel ? 'danger' : 'ordered__icon'"
					:disabled="row.fixed"
					:aria-label="
						row.removeLabel ?? t('apps.removeNamed', { name: row.name })
					"
					:title="row.removeLabel ?? t('apps.removeNamed', { name: row.name })"
					data-remove
					@click="emit('remove', row.key)"
				>
					{{ row.removeLabel ?? "✕" }}
				</button>
			</span>
		</li>
	</ol>
</template>

<style scoped>
.ordered {
	max-inline-size: 40rem;
	margin: 0 0 0.75rem;
	padding: 0;
	border: 1px solid var(--sky-border);
	border-radius: 4px;
	list-style: none;
}
/* Fixed columns, so names, notes and buttons line up whatever their lengths. */
.ordered__row {
	display: grid;
	grid-template-columns: 1.75rem minmax(0, 1fr) minmax(0, 10rem) auto;
	gap: 0.5rem;
	align-items: center;
	padding: 0.25rem 0.5rem;
}
.ordered__row + .ordered__row {
	border-block-start: 1px solid var(--sky-border);
}
.ordered__number {
	color: var(--sky-text-muted);
	font-variant-numeric: tabular-nums;
	text-align: end;
}
.ordered__name {
	overflow-wrap: anywhere;
}
.ordered__note {
	color: var(--sky-text-muted);
	font-size: 0.875rem;
	overflow-wrap: anywhere;
}
.ordered__problem {
	color: var(--sky-warning-text);
	font-size: 0.875rem;
}
.ordered__actions {
	display: flex;
	justify-content: flex-end;
	gap: 0.25rem;
}
.ordered__actions button {
	margin: 0;
	border-block-end-width: 1px;
}
.ordered__icon {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	inline-size: 2rem;
	block-size: 2rem;
	padding: 0;
}
/* On a phone the note goes under the name. */
@media (max-width: 32rem) {
	.ordered__row {
		grid-template-columns: 1.5rem minmax(0, 1fr) auto;
		grid-template-areas:
			"number name actions"
			"number note actions";
		row-gap: 0;
	}
	.ordered__number {
		grid-area: number;
	}
	.ordered__name {
		grid-area: name;
	}
	.ordered__note {
		grid-area: note;
	}
	.ordered__actions {
		grid-area: actions;
	}
}
</style>
