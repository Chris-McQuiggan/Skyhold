<script setup lang="ts">
/**
 * Who answers and what they do (ADR-047): their picture in a ring of their own colour. Waves come
 * in while they listen and go out while they speak, and the ring goes round while they think. With
 * reduced motion nothing moves, and the ring itself tells them apart: whole, broken, or with a
 * second one around it. The colour is decoration; what they do stands beside it in words.
 */
import type { AssistantView } from "@skyhold/core";
import { SkyIcon } from "@skyhold/ui-kit";
import { computed, ref, watch } from "vue";
import { isLoaded, loadPicture } from "./pictures";

const props = defineProps<{ view: AssistantView }>();
const wanted = computed(() => props.view.character?.picture ?? null);
const shown = ref<string | null>(null);
watch(
	wanted,
	async (url) => {
		if (!url || isLoaded(url)) {
			shown.value = url;
			return;
		}
		// The one before stays until the next can be drawn, or for good where it cannot.
		const loaded = await loadPicture(url);
		if (wanted.value !== url) return;
		const theirs = props.view.character?.pictures ?? [];
		if (loaded) shown.value = url;
		else if (!shown.value || !theirs.includes(shown.value)) shown.value = null;
	},
	{ immediate: true },
);
</script>

<template>
	<div
		class="who"
		:class="`who--${view.state}`"
		:data-state="view.state"
		aria-hidden="true"
	>
		<span class="who__wave" />
		<span class="who__wave who__wave--second" />
		<span class="who__ring" />
		<span class="who__face">
			<Transition name="who">
				<img
					v-if="shown"
					:key="shown"
					class="who__picture"
					:src="shown"
					alt=""
					decoding="sync"
				/>
				<SkyIcon v-else name="microphone" class="who__icon" />
			</Transition>
		</span>
	</div>
</template>

<style scoped>
.who {
	position: relative;
	flex: none;
	aspect-ratio: 1;
	container-type: inline-size;
}
.who > * {
	--ring: max(3px, 3.5cqi);
	/* Their colour, pulled towards the text's, so a pale one is still seen on a pale surface. */
	--line: color-mix(
		in oklab,
		var(--who) 78%,
		var(--who-against, var(--sky-text))
	);
	position: absolute;
	inset: 2%;
	box-sizing: border-box;
	border-radius: 50%;
}
.who__ring {
	border: var(--ring) solid var(--line);
}
.who--idle .who__ring {
	opacity: 0.4;
}
.who--thinking .who__ring {
	border-style: dashed;
}
.who__wave {
	border: calc(var(--ring) * 0.7) solid var(--line);
	opacity: 0;
}
.who--speaking .who__wave--second {
	opacity: 0.6;
	transform: scale(1.14);
}
.who > .who__face {
	inset: 9%;
	display: grid;
	place-items: center;
	overflow: hidden;
	background: var(--who-back, var(--sky-surface-muted));
}
.who__icon {
	inline-size: 46%;
	block-size: 46%;
}
.who__picture {
	position: absolute;
	inset: 0;
	inline-size: 100%;
	block-size: 100%;
	object-fit: cover;
}
.who-enter-active,
.who-leave-active {
	transition: opacity var(--sky-motion-medium) var(--sky-ease);
}
/* The one before is still whole underneath while the next comes in over it. */
.who-enter-from {
	opacity: 0;
}
.who__picture.who-leave-active {
	z-index: -1;
}
.who__icon.who-leave-to {
	opacity: 0;
}

/* Only transform and opacity move, for the Pi's GPU, and nothing pulses faster than once a second. */
@media (prefers-reduced-motion: no-preference) {
	:root:not([data-motion="reduced"]) .who--listening .who__wave {
		animation: who-in 2.4s linear infinite;
	}
	:root:not([data-motion="reduced"]) .who--speaking .who__wave {
		animation: who-out 2.4s linear infinite;
	}
	:root:not([data-motion="reduced"]) .who .who__wave--second {
		animation-delay: -1.2s;
	}
	:root:not([data-motion="reduced"]) .who--thinking .who__ring {
		border-color: transparent;
		background: conic-gradient(transparent 10%, var(--line)) border-box;
		mask: radial-gradient(
			farthest-side,
			transparent calc(100% - var(--ring)),
			#000 calc(100% - var(--ring) + 1px)
		);
		animation: who-turn 1.4s linear infinite;
	}
}
@keyframes who-in {
	from {
		opacity: 0;
		transform: scale(1.22);
	}
	60% {
		opacity: 0.8;
	}
	to {
		opacity: 0;
		transform: scale(1);
	}
}
@keyframes who-out {
	from {
		opacity: 0;
		transform: scale(1);
	}
	25% {
		opacity: 0.8;
	}
	to {
		opacity: 0;
		transform: scale(1.22);
	}
}
@keyframes who-turn {
	to {
		transform: rotate(1turn);
	}
}
</style>
