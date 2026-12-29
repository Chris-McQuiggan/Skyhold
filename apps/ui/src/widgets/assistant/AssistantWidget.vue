<script setup lang="ts">
/**
 * The Assistant element (ADR-047): who answers by voice, and whether they listen, think or speak.
 * There is nothing to touch, so it suits the top of the screen. What is said stands in a card of
 * its own (`useAssistantCard`).
 */
import ElementPlaceholder from "../ElementPlaceholder.vue";
import AssistantPicture from "./AssistantPicture.vue";
import { useAssistantText, useAssistantView, whoStyle } from "./useAssistant";

const view = useAssistantView();
const { name, state } = useAssistantText(() => view.value);
</script>

<template>
	<ElementPlaceholder v-if="!view" />
	<div
		v-else
		class="assistant"
		:class="{ 'assistant--lost': view.lost }"
		:style="whoStyle(view)"
	>
		<div class="assistant__inside">
			<AssistantPicture class="assistant__picture" :view="view" />
			<div class="assistant__text">
				<span class="assistant__name">{{ name }}</span>
				<span class="assistant__state" data-assistant-state>{{ state }}</span>
			</div>
		</div>
	</div>
</template>

<style scoped>
.assistant {
	container-type: size;
	block-size: 100%;
	color: var(--sky-text);
}
.assistant__inside {
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: var(--sky-space-2);
	block-size: 100%;
	box-sizing: border-box;
	padding: var(--sky-space-1);
}
.assistant__picture {
	inline-size: min(80cqi, 56cqb, 260px);
}
.assistant--lost .assistant__picture {
	opacity: 0.45;
}
.assistant__text {
	display: flex;
	flex-direction: column;
	align-items: center;
	min-inline-size: 0;
	max-inline-size: 100%;
	text-align: center;
}
.assistant__name {
	max-inline-size: 100%;
	overflow: hidden;
	font-size: clamp(var(--sky-text-body), 14cqi, var(--sky-text-heading));
	font-weight: var(--sky-weight-bold);
	line-height: 1.2;
	text-overflow: ellipsis;
	white-space: nowrap;
}
/* Its line stays when there is nothing to say, so that nothing moves. */
.assistant__state {
	min-block-size: 1.25em;
	color: var(--sky-text-muted);
	font-size: clamp(var(--sky-text-small), 11cqi, var(--sky-text-large));
	line-height: 1.25;
}
/* A wide, low place: the text beside the picture. */
@container (min-aspect-ratio: 8/5) {
	.assistant__inside {
		flex-direction: row;
		gap: var(--sky-space-3);
	}
	.assistant__picture {
		inline-size: min(80cqb, 36cqi, 260px);
	}
	.assistant__text {
		position: relative;
		align-items: flex-start;
		text-align: start;
	}
	/* The name stays level with the picture. */
	.assistant__state {
		position: absolute;
		inset-block-start: 100%;
	}
	.assistant__name {
		font-size: clamp(var(--sky-text-body), 9cqi, var(--sky-text-heading));
	}
	.assistant__state {
		font-size: clamp(var(--sky-text-small), 7cqi, var(--sky-text-large));
	}
}
</style>
