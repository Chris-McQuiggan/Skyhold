<script setup lang="ts">
/**
 * The controls under a carousel: Previous and Next, and its place as dots, or as words when
 * there are many. Its container must be a `carousel` inline-size container.
 */
import { SkyButton } from "@skyhold/ui-kit";

/** More pages than this show as "3 of 12" rather than dots. */
const MAX_DOTS = 8;

defineProps<{
	count: number;
	index: number;
	label: string;
	previous: string;
	next: string;
	/** The place in words. */
	position: string;
}>();
const emit = defineEmits<{ turn: [by: 1 | -1] }>();
</script>

<template>
	<nav class="carousel-nav" :aria-label="label" @click.stop>
		<SkyButton
			variant="quiet"
			icon="chevronStart"
			round
			icon-only
			class="carousel-nav__flip"
			:label="previous"
			data-glance-previous
			@click="emit('turn', -1)"
		/>
		<span
			v-if="count <= MAX_DOTS"
			class="carousel-nav__dots"
			role="img"
			:aria-label="position"
		>
			<span
				v-for="n in count"
				:key="n"
				class="carousel-nav__dot"
				:class="{ 'carousel-nav__dot--on': n - 1 === index }"
			/>
		</span>
		<span v-else class="carousel-nav__count">{{ position }}</span>
		<SkyButton
			variant="quiet"
			icon="chevronEnd"
			round
			icon-only
			class="carousel-nav__flip"
			:label="next"
			data-glance-next
			@click="emit('turn', 1)"
		/>
	</nav>
</template>

<style scoped>
.carousel-nav {
	flex: none;
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--sky-hit-gap);
	padding-inline: var(--sky-space-1);
	cursor: default;
}
/* Arrows point along the reading direction, so they flip for right-to-left locales. */
:global([dir="rtl"] .carousel-nav__flip) {
	transform: scaleX(-1);
}
.carousel-nav__dots {
	display: flex;
	gap: 12px;
}
.carousel-nav__dot {
	box-sizing: border-box;
	inline-size: 14px;
	block-size: 14px;
	border: 2px solid var(--sky-text-muted);
	border-radius: 999px;
}
.carousel-nav__dot--on {
	inline-size: 32px;
	border-color: var(--sky-accent);
	background: var(--sky-accent);
}
.carousel-nav__count {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-body);
}
/* A narrow slot keeps both buttons whole; the place in the carousel gives way. */
@container carousel (max-inline-size: 340px) {
	.carousel-nav {
		gap: 0;
		padding-inline: 0;
	}
	.carousel-nav__dots {
		gap: 6px;
	}
	.carousel-nav__dot,
	.carousel-nav__dot--on {
		inline-size: 8px;
		block-size: 8px;
	}
	.carousel-nav__count {
		font-size: var(--sky-text-small);
	}
}
@container carousel (max-inline-size: 220px) {
	.carousel-nav__dots,
	.carousel-nav__count {
		display: none;
	}
}
</style>
