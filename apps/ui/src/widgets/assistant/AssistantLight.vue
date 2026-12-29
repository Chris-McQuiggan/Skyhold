<script setup lang="ts">
/**
 * A light along the dock's edge while the assistant listens, thinks or speaks (ADR-047). It is in
 * the same place whatever is on the screen, and also where the words may not be shown.
 */
import { computed } from "vue";
import { useAssistantView, whoStyle } from "./useAssistant";

defineProps<{ dockPx: number }>();
const view = useAssistantView();
const busy = computed(() =>
	view.value && view.value.state !== "idle" ? view.value.state : null,
);
</script>

<template>
	<Transition name="light">
		<div
			v-if="busy"
			class="light"
			:class="`light--${busy}`"
			:style="{ ...whoStyle(view), insetBlockEnd: `${dockPx - 8}px` }"
			aria-hidden="true"
			data-assistant-light
		>
			<span class="light__beam" />
		</div>
	</Transition>
</template>

<style scoped>
.light {
	--line: color-mix(in oklab, var(--who) 72%, white);
	position: absolute;
	inset-inline: 0;
	/* Over a special theme's trim (41), under dialogs (50). */
	z-index: 42;
	block-size: 8px;
	overflow: hidden;
	pointer-events: none;
}
.light__beam {
	position: absolute;
	inset: 0;
	border-radius: 4px;
	background: var(--line);
}
.light--thinking .light__beam {
	opacity: 0.5;
}
.light-enter-active,
.light-leave-active {
	transition: opacity var(--sky-motion-medium) var(--sky-ease);
}
.light-enter-from,
.light-leave-to {
	opacity: 0;
}
@media (prefers-reduced-motion: no-preference) {
	:root:not([data-motion="reduced"]) .light--listening .light__beam {
		animation: light-breathe 1.2s ease-in-out infinite alternate;
	}
	:root:not([data-motion="reduced"]) .light--thinking .light__beam {
		inline-size: 32%;
		opacity: 1;
		animation: light-sweep 1.2s ease-in-out infinite alternate;
	}
	:root:not([data-motion="reduced"]) .light--speaking .light__beam {
		animation: light-voice 1.2s ease-in-out infinite alternate;
	}
}
@keyframes light-breathe {
	to {
		opacity: 0.55;
	}
}
@keyframes light-sweep {
	from {
		transform: translateX(-20%);
	}
	to {
		transform: translateX(232%);
	}
}
@keyframes light-voice {
	from {
		transform: scaleX(0.45);
	}
	to {
		transform: scaleX(1);
	}
}
</style>
