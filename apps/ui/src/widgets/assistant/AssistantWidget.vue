<script setup lang="ts">
/**
 * The Assistant element (ADR-047): who answers by voice, and whether they listen, think or speak.
 * With a voice satellite elsewhere there is nothing to touch, so it suits the top of the screen. Where
 * the hub is the satellite itself (ADR-048), a touch starts a request or ends the one going on, and
 * its microphone can be switched off. What is said stands in a card of its own (`useAssistantCard`).
 */
import { SkyIcon } from "@skyhold/ui-kit";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import ElementPlaceholder from "../ElementPlaceholder.vue";
import AssistantPicture from "./AssistantPicture.vue";
import {
	useAssistantText,
	useAssistantView,
	useSatellite,
	whoStyle,
} from "./useAssistant";

const view = useAssistantView();
const { name, state } = useAssistantText(() => view.value);
const { t } = useI18n();
const { satellite, busy, touchable, touch, setMicrophone } = useSatellite();
const off = computed(() => satellite.value?.microphone === false);
/** What they do; where nothing goes on, that nobody is heard. */
const status = computed(
	() =>
		state.value || (off.value ? t("widgets.assistantView.microphoneOff") : ""),
);
</script>

<template>
	<ElementPlaceholder v-if="!view" />
	<div
		v-else
		class="assistant"
		:class="{ 'assistant--lost': view.lost }"
		:style="whoStyle(view)"
	>
		<component
			:is="touchable ? 'button' : 'div'"
			class="assistant__inside"
			v-bind="
				touchable
					? {
							type: 'button',
							'aria-label': busy
								? t('widgets.assistantView.stop')
								: t('widgets.assistantView.talk'),
						}
					: {}
			"
			data-assistant-touch
			@click="touchable && touch()"
		>
			<AssistantPicture class="assistant__picture" :view="view" />
			<div class="assistant__text">
				<span class="assistant__name">{{ name }}</span>
				<span class="assistant__state" data-assistant-state>{{ status }}</span>
			</div>
		</component>
		<button
			v-if="satellite"
			type="button"
			class="assistant__mic"
			:class="{ 'assistant__mic--off': off }"
			:aria-label="t('widgets.assistantView.microphone')"
			:aria-pressed="!off"
			data-assistant-microphone
			@click="setMicrophone(off)"
		>
			<SkyIcon :name="off ? 'microphoneOff' : 'microphone'" />
		</button>
	</div>
</template>

<style scoped>
.assistant {
	position: relative;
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
button.assistant__inside {
	inline-size: 100%;
	border: 0;
	background: none;
	color: inherit;
	font: inherit;
	cursor: pointer;
	touch-action: manipulation;
}
button.assistant__inside:active .assistant__picture {
	transform: scale(0.96);
}
.assistant button:focus-visible {
	outline: 4px solid var(--sky-focus);
	outline-offset: -4px;
	border-radius: var(--sky-radius-l);
}
/* At the top, where nothing is written. */
.assistant__mic {
	position: absolute;
	inset-block-start: 0;
	inset-inline-end: 0;
	display: grid;
	place-items: center;
	inline-size: var(--sky-hit-min);
	block-size: var(--sky-hit-min);
	padding: 0;
	border: 0;
	border-radius: 50%;
	background: none;
	color: var(--sky-text-muted);
	cursor: pointer;
	touch-action: manipulation;
}
.assistant__mic--off {
	background: var(--sky-danger);
	color: var(--sky-danger-text);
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
