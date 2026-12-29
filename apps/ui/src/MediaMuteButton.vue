<script setup lang="ts">
/**
 * Mutes what plays on the hub, and turns its sound on again (`media.mute`), beside a slider for
 * the Media volume. What it is beside shows it only while it plays, or is muted.
 */
import { SkyButton } from "@skyhold/ui-kit";
import { useI18n } from "vue-i18n";
import { useInvoke } from "./bridge/useCore";

defineProps<{ muted: boolean }>();
const emit = defineEmits<{ mute: [muted: boolean] }>();
const { t } = useI18n();
const invoke = useInvoke();
function toggle(muted: boolean) {
	void invoke("media.mute", { muted });
	emit("mute", muted);
}
</script>

<template>
	<SkyButton
		icon-only
		:icon="muted ? 'speakerOff' : 'speaker'"
		:label="t(muted ? 'widgets.media.unmute' : 'widgets.media.mute')"
		data-media-mute
		@click.stop="toggle(!muted)"
	/>
</template>
