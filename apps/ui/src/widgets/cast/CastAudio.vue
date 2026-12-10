<script setup lang="ts">
/**
 * Background player for audio casts (DLNA plugin D2): plays without opening a widget; Now
 * playing shows it. Video and pictures play in the Media widget instead.
 */
import { ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useToast } from "../../toast";
import { useCastPlayback, useCastSession } from "./useCastPlayback";

const audio = ref<HTMLAudioElement | null>(null);
useCastPlayback(audio, (s) => s.mediaClass === "audio" || !!s.soundOnly);

// Nothing on screen shows a background cast's failure, so say it once (DLNA "Failure modes").
const { t } = useI18n();
const toast = useToast();
const cast = useCastSession();
watch(
	() =>
		cast.value?.error && !cast.value.widgetId ? cast.value.generation : null,
	(failed) => {
		if (failed !== null && cast.value)
			toast(
				t("widgets.castView.error", { sender: cast.value.sender }),
				"cast.error",
			);
	},
);
</script>

<template>
	<audio ref="audio" class="cast-audio" preload="auto" data-cast-audio />
</template>

<style scoped>
.cast-audio {
	display: none;
}
</style>
