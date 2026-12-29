<script setup lang="ts">
/**
 * Text that is read while it is spoken: at the first of `sizes` (largest first, in canvas px) at
 * which all of it fits its box. Where it fits at none, it moves up at about the pace of the voice,
 * so that what is being said stays in sight. With reduced motion it stands still, and what does not
 * fit fades out: all of it is heard. A new text needs a new one of these (`key`).
 */
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useSettings } from "../../settings";

const props = defineProps<{
	text: string;
	sizes: readonly number[];
	/** Somebody is saying it now. */
	speaking: boolean;
}>();

/** About what a voice says in a second, in characters. */
const PACE = 15;
const settings = useSettings();
const box = ref<HTMLElement | null>(null);
const cut = ref(false);
/**
 * How it moves, once it does. The box is never without a style from here: with the last of it, Vue
 * would take away the text's size too.
 */
const along = ref<Record<string, string> | null>(null);

function fit() {
	const el = box.value;
	if (!el) return;
	cut.value = !props.sizes.some((px) => {
		el.style.fontSize = `${px}px`;
		return el.scrollHeight <= el.clientHeight + 1;
	});
	if (!cut.value || settings.value.reducedMotion) along.value = null;
	else if (props.speaking) {
		// The line that is being said is at about the middle of what is seen.
		const seconds = props.text.length / PACE;
		const seen = el.clientHeight / el.scrollHeight;
		along.value = {
			"--by": `${el.clientHeight - el.scrollHeight}px`,
			"--after": `${(seconds * seen) / 2}s`,
			"--lasts": `${seconds * (1 - seen)}s`,
		};
	}
	// Otherwise it goes on as it is: the voice may have been the quicker one.
}
let observer: ResizeObserver | undefined;
onMounted(() => {
	fit();
	const parent = box.value?.parentElement;
	if (!parent || typeof ResizeObserver === "undefined") return;
	observer = new ResizeObserver(fit);
	observer.observe(parent);
});
watch([() => props.speaking, () => props.sizes], fit, { flush: "post" });
onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
	<p
		ref="box"
		class="spoken"
		:class="{ 'spoken--cut': cut, 'spoken--moves': along }"
		:style="along ?? {}"
	>
		<span class="spoken__text">{{ text }}</span>
	</p>
</template>

<style scoped>
@property --spoken-top {
	syntax: "<length>";
	inherits: false;
	initial-value: 0px;
}
.spoken {
	--fade: 0.4em;
	margin: 0;
	min-block-size: 0;
	overflow: hidden;
	overflow-wrap: anywhere;
	text-wrap: pretty;
}
.spoken--cut {
	mask-image: linear-gradient(
		transparent,
		#000 var(--spoken-top),
		#000 calc(100% - var(--fade)),
		transparent
	);
}
.spoken__text {
	display: block;
}
/* The start fades only once it begins to leave, and the end comes to rest clear of the fade. */
.spoken--moves {
	animation: spoken-leaves 0.5s linear var(--after) both;
}
.spoken--moves .spoken__text {
	animation: spoken-along var(--lasts) linear var(--after) both;
}
@keyframes spoken-leaves {
	to {
		--spoken-top: 0.4em;
	}
}
@keyframes spoken-along {
	to {
		transform: translateY(calc(var(--by) - var(--fade)));
	}
}
</style>
