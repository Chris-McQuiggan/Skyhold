<script setup lang="ts">
/**
 * In-house on-screen keyboard (design 4.2, 8). Layouts are locale data passed in by the app:
 * rows of keys for letters, the same rows shifted, and a symbols page. Keys are large touch
 * targets; nothing here depends on focus, so two keyboards in two widgets work at once. Keys are
 * the full touch size wherever there is room; in a space shorter than the keyboard (a short band
 * on a landscape monitor) the rows shrink together to fit, rather than losing the bottom row;
 * `compact` folds the bottom row into the others first.
 */
import { computed, ref } from "vue";
import SkyIcon from "./SkyIcon.vue";

export interface KeyboardLayout {
	letters: string[][];
	shifted: string[][];
	symbols: string[][];
	/** The rest of the symbols, as passwords need them. */
	more: string[][];
	/** Labels for the special keys, in the layout's language. */
	labels: {
		space: string;
		enter: string;
		shift: string;
		symbols: string;
		more: string;
		letters: string;
		backspace: string;
		close: string;
	};
}

const props = defineProps<{
	layout: KeyboardLayout;
	enterLabel?: string;
	/**
	 * Three rows for a short, wide space: the bottom row's keys join the letter rows (page and
	 * backspace on the first, enter and close on the second, space on the last), so the keys keep
	 * their full touch size where four rows would not fit.
	 */
	compact?: boolean;
}>();
const emit = defineEmits<{
	key: [text: string];
	backspace: [];
	enter: [];
	close: [];
}>();
const page = ref<"letters" | "shifted" | "symbols" | "more">("letters");
const rows = computed(() => props.layout[page.value]);
const lettersPage = computed(
	() => page.value === "letters" || page.value === "shifted",
);
function press(k: string) {
	emit("key", k);
	if (page.value === "shifted") page.value = "letters";
}
// Pointerdown keeps focus in the field the keyboard types into.
const keep = (e: Event) => e.preventDefault();
</script>

<template>
	<div
		class="sky-kb"
		:class="{ 'sky-kb--compact': compact }"
		role="group"
		:aria-label="layout.labels.close"
		@pointerdown="keep"
		@mousedown="keep"
	>
		<div v-for="(row, r) in rows" :key="`${page}-${r}`" class="sky-kb__row">
			<!-- Compact: the page key starts the first row. -->
			<button
				v-if="compact && r === 0"
				type="button"
				class="sky-kb__key sky-kb__key--wide"
				@click="page = lettersPage ? 'symbols' : 'letters'"
			>
				{{ lettersPage ? layout.labels.symbols : layout.labels.letters }}
			</button>
			<button
				v-if="r === rows.length - 1 && lettersPage"
				type="button"
				class="sky-kb__key sky-kb__key--wide"
				:aria-pressed="page === 'shifted'"
				:aria-label="layout.labels.shift"
				@click="page = page === 'shifted' ? 'letters' : 'shifted'"
			>
				⇧
			</button>
			<button
				v-else-if="r === rows.length - 1"
				type="button"
				class="sky-kb__key sky-kb__key--wide"
				@click="page = page === 'symbols' ? 'more' : 'symbols'"
			>
				{{ page === "symbols" ? layout.labels.more : layout.labels.symbols }}
			</button>
			<button
				v-for="k in row"
				:key="k"
				type="button"
				class="sky-kb__key"
				@click="press(k)"
			>
				{{ k }}
			</button>
			<button
				v-if="compact ? r === 0 : r === rows.length - 1"
				type="button"
				class="sky-kb__key sky-kb__key--wide"
				:aria-label="layout.labels.backspace"
				@click="emit('backspace')"
			>
				⌫
			</button>
			<template v-if="compact && r === 1">
				<button
					type="button"
					class="sky-kb__key sky-kb__key--wide sky-kb__key--enter"
					@click="emit('enter')"
				>
					{{ enterLabel ?? layout.labels.enter }}
				</button>
				<button
					type="button"
					class="sky-kb__key"
					:aria-label="layout.labels.close"
					@click="emit('close')"
				>
					<SkyIcon name="chevronDown" :size="28" />
				</button>
			</template>
			<button
				v-if="compact && r === rows.length - 1"
				type="button"
				class="sky-kb__key sky-kb__key--space"
				:aria-label="layout.labels.space"
				@click="emit('key', ' ')"
			>
				{{ layout.labels.space }}
			</button>
		</div>
		<div v-if="!compact" class="sky-kb__row">
			<button
				type="button"
				class="sky-kb__key sky-kb__key--wide"
				@click="page = lettersPage ? 'symbols' : 'letters'"
			>
				{{ lettersPage ? layout.labels.symbols : layout.labels.letters }}
			</button>
			<button
				type="button"
				class="sky-kb__key sky-kb__key--space"
				:aria-label="layout.labels.space"
				@click="emit('key', ' ')"
			>
				{{ layout.labels.space }}
			</button>
			<button
				type="button"
				class="sky-kb__key sky-kb__key--wide sky-kb__key--enter"
				@click="emit('enter')"
			>
				{{ enterLabel ?? layout.labels.enter }}
			</button>
			<button
				type="button"
				class="sky-kb__key"
				:aria-label="layout.labels.close"
				@click="emit('close')"
			>
				<SkyIcon name="chevronDown" :size="28" />
			</button>
		</div>
	</div>
</template>

<style scoped>
.sky-kb {
	display: flex;
	flex-direction: column;
	box-sizing: border-box;
	min-block-size: 0;
	max-block-size: 100%;
	gap: 8px;
	padding: 8px;
	border-radius: var(--sky-radius-m);
	background: var(--sky-surface-muted);
	box-shadow: var(--sky-elevation-2);
	touch-action: manipulation;
	user-select: none;
}
.sky-kb__row {
	display: flex;
	flex: 0 1 var(--sky-hit-min);
	min-block-size: 0;
	justify-content: center;
	gap: 8px;
}
.sky-kb__key {
	flex: 1 1 0;
	min-inline-size: 0;
	max-inline-size: 88px;
	min-block-size: 0;
	border: 0;
	border-radius: var(--sky-radius-s);
	background: var(--sky-surface);
	color: var(--sky-text);
	font: inherit;
	font-size: var(--sky-text-body);
	cursor: pointer;
}
.sky-kb__key:active {
	background: var(--sky-accent);
	color: var(--sky-accent-text);
}
.sky-kb__key--wide {
	flex-grow: 1.5;
	max-inline-size: 140px;
}
.sky-kb__key--space {
	flex-grow: 5;
	max-inline-size: none;
}
.sky-kb--compact .sky-kb__key--space {
	flex-grow: 2;
}
.sky-kb__key--enter {
	background: var(--sky-accent);
	color: var(--sky-accent-text);
}
.sky-kb__key[aria-pressed="true"] {
	outline: 3px solid var(--sky-accent);
}
</style>
