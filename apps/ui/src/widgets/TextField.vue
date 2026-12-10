<script setup lang="ts">
/**
 * A text field for widgets that types with its frame's on-screen keyboard (design 4.2). The
 * system keyboard is suppressed (`inputmode="none"`) where a frame keyboard exists; a hardware
 * keyboard still works, which helps in development.
 */
import { inject, onBeforeUnmount, ref } from "vue";
import { FRAME_KEYBOARD, type KeyboardTarget } from "../keyboard";

const model = defineModel<string>({ required: true });
const props = defineProps<{
	label: string;
	placeholder?: string;
	maxlength?: number;
	type?: "text" | "search";
	enterLabel?: string;
}>();
const emit = defineEmits<{ enter: [] }>();
const keyboard = inject(FRAME_KEYBOARD, null);
const input = ref<HTMLInputElement | null>(null);

function edit(
	fn: (value: string, start: number, end: number) => [string, number],
) {
	const el = input.value;
	const value = model.value;
	const start = el?.selectionStart ?? value.length;
	const end = el?.selectionEnd ?? value.length;
	const [next, caret] = fn(value, start, end);
	const max = props.maxlength ?? Infinity;
	if (next.length > max) return;
	model.value = next;
	requestAnimationFrame(() => el?.setSelectionRange(caret, caret));
}

const target: KeyboardTarget = {
	insert: (text) =>
		edit((v, s, e) => [v.slice(0, s) + text + v.slice(e), s + text.length]),
	backspace: () =>
		edit((v, s, e) =>
			s !== e
				? [v.slice(0, s) + v.slice(e), s]
				: s > 0
					? [v.slice(0, s - 1) + v.slice(s), s - 1]
					: [v, 0],
		),
	enter: () => {
		emit("enter");
		keyboard?.close(target);
	},
	...(props.enterLabel ? { enterLabel: props.enterLabel } : {}),
};
const open = () => keyboard?.open(target);
onBeforeUnmount(() => keyboard?.close(target));
</script>

<template>
	<input
		ref="input"
		v-model="model"
		class="text-field"
		:type="type ?? 'text'"
		:maxlength="maxlength"
		:inputmode="keyboard ? 'none' : undefined"
		:aria-label="label"
		:placeholder="placeholder"
		@focus="open"
		@pointerdown="open"
		@keydown.enter.prevent="target.enter()"
	/>
</template>

<style scoped>
.text-field {
	flex: 1 1 20ch;
	min-inline-size: 0;
	min-block-size: var(--sky-hit-min);
	padding-inline: var(--sky-space-2);
	border: 2px solid var(--sky-border);
	border-radius: var(--sky-radius-s);
	background: var(--sky-surface);
	color: var(--sky-text);
	font: inherit;
	font-size: var(--sky-text-body);
}
</style>
