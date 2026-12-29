<script setup lang="ts">
/**
 * What was heard and what is said, in the dock (ADR-047): shown there while no place in the layout
 * has it (`useAssistantCard`). With little room beside timers and what is playing, only who
 * answers is left, with what they do shown around them.
 */
import type { AssistantView } from "@skyhold/core";
import AssistantPicture from "../widgets/assistant/AssistantPicture.vue";
import SpokenText from "../widgets/assistant/SpokenText.vue";
import { useAssistantText, whoStyle } from "../widgets/assistant/useAssistant";

const props = defineProps<{ view: AssistantView }>();
const { name, aside, main, above } = useAssistantText(() => props.view);
const SIZES = [28, 24, 20];
</script>

<template>
	<div
		class="dock-who"
		:style="whoStyle(view)"
		data-dock="assistant"
		role="group"
		:aria-label="name"
	>
		<div class="dock-who__inside">
			<AssistantPicture class="dock-who__picture" :view="view" />
			<div class="dock-who__words">
				<small class="dock-who__first">
					<span class="dock-who__name">{{ name }}</span>
					<span v-if="aside">{{ aside }}</span>
					<span v-if="above">{{ above }}</span>
				</small>
				<SpokenText
					:key="main"
					class="dock-who__main"
					:text="main"
					:sizes="SIZES"
					:speaking="view.state === 'speaking'"
					data-assistant-main
				/>
			</div>
		</div>
	</div>
</template>

<style scoped>
.dock-who {
	/* The dock is dark in every theme. */
	--who-against: white;
	--who-back: var(--sky-dock-bg);
	flex: 2 1 0;
	min-inline-size: 72px;
	container-type: inline-size;
	border-radius: var(--sky-radius-m);
	background: var(--sky-dock-item);
	color: var(--sky-dock-text);
}
.dock-who__inside {
	display: flex;
	align-items: center;
	gap: var(--sky-space-2);
	block-size: 100%;
	box-sizing: border-box;
	padding: 4px;
}
.dock-who__picture {
	block-size: 100%;
	max-inline-size: 100%;
}
.dock-who__words {
	display: flex;
	flex: 1;
	flex-direction: column;
	justify-content: center;
	min-inline-size: 0;
	block-size: 100%;
}
.dock-who__first {
	display: flex;
	flex: none;
	gap: var(--sky-space-1);
	font-size: 15px;
	line-height: 1.2;
	opacity: 0.75;
}
.dock-who__name {
	flex: none;
	font-weight: var(--sky-weight-bold);
}
.dock-who__first > span {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.dock-who__main {
	flex: 0 1 auto;
	font-weight: var(--sky-weight-medium);
	line-height: 1.15;
}
@container (max-width: 239px) {
	.dock-who__inside {
		justify-content: center;
	}
	.dock-who__words {
		display: none;
	}
}
</style>
