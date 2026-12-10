<script setup lang="ts">
const model = defineModel<boolean>({ required: true });
defineProps<{ label: string; disabled?: boolean }>();
</script>

<template>
	<label class="sky-toggle" :class="{ 'sky-toggle--disabled': disabled }">
		<span class="sky-toggle__label">{{ label }}</span>
		<button
			type="button"
			role="switch"
			class="sky-toggle__switch"
			:aria-checked="model"
			:disabled="disabled"
			@click="model = !model"
		>
			<span class="sky-toggle__thumb" />
		</button>
	</label>
</template>

<style scoped>
.sky-toggle {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--sky-space-2);
	min-block-size: var(--sky-hit-min);
	font-size: var(--sky-text-body);
}
.sky-toggle--disabled {
	opacity: 0.45;
}
.sky-toggle__switch {
	position: relative;
	inline-size: 104px;
	block-size: var(--sky-hit-min);
	border-radius: 999px;
	border: 2px solid var(--sky-border);
	background: var(--sky-surface-muted);
	cursor: pointer;
	touch-action: manipulation;
}
.sky-toggle__switch[aria-checked="true"] {
	background: var(--sky-accent);
	border-color: var(--sky-accent);
}
.sky-toggle__switch:focus-visible {
	outline: 4px solid var(--sky-focus);
	outline-offset: 2px;
}
.sky-toggle__thumb {
	position: absolute;
	inset-block: 6px;
	inset-inline-start: 6px;
	inline-size: 48px;
	border-radius: 999px;
	background: var(--sky-surface);
	box-shadow: var(--sky-elevation-1);
	transition: inset-inline-start var(--sky-motion-fast) var(--sky-ease);
}
.sky-toggle__switch[aria-checked="true"] .sky-toggle__thumb {
	inset-inline-start: 46px;
}
</style>
