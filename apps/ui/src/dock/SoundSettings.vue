<script setup lang="ts">
/**
 * Settings › Timer sound (design 4.5): a shipped tone or any MP3 in the sounds folder. Each can
 * be played once to try it, at the Alarms volume (ADR-036); a file that cannot be decoded is
 * marked and cannot be chosen.
 */
import { volumeGain, type SoundFile } from "@skyhold/core";
import { SkyButton } from "@skyhold/ui-kit";
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../bridge/useCore";
import { decodeSound, soundUrl } from "../overlay/alarm";
import { TONES, isTone, playTone } from "../overlay/tones";
import { useSettings } from "../settings";

const { t } = useI18n();
const invoke = useInvoke();
const settings = useSettings();
const sounds = useCoreState<{ files: SoundFile[] }>("settings.sounds", {
	files: [],
});
const broken = ref(new Set<string>());
const chosen = computed(() => {
	const id = settings.value.timerSound;
	return isTone(id) || sounds.value.files.some((f) => f.id === id)
		? id
		: "default";
});
const audio = useCoreState<{ volumes?: { alarms?: number } } | null>(
	"settings.audio",
	null,
);
const alarms = () => volumeGain(audio.value?.volumes?.alarms ?? 100);
let ctx: AudioContext | null = null;

async function preview(id: string) {
	try {
		ctx ??= new AudioContext();
		await ctx.resume();
	} catch {
		return;
	}
	if (isTone(id)) {
		playTone(ctx, id, ctx.currentTime + 0.02, 0.3 * alarms());
		return;
	}
	const buffer = await decodeSound(ctx, soundUrl(id));
	if (!buffer) {
		broken.value = new Set(broken.value).add(id);
		return;
	}
	const source = ctx.createBufferSource();
	const gain = ctx.createGain();
	gain.gain.value = alarms();
	source.buffer = buffer;
	source.connect(gain).connect(ctx.destination);
	source.start();
	source.stop(ctx.currentTime + Math.min(buffer.duration, 5));
}

const choose = (id: string) =>
	void invoke("settings.update", { timerSound: id });
</script>

<template>
	<div class="sounds">
		<span class="sounds__caption">{{ t("settings.sound.title") }}</span>
		<ul class="sounds__list">
			<li
				v-for="s in [
					...TONES.map((id) => ({ id, name: t(`settings.sound.tones.${id}`) })),
					...sounds.files,
				]"
				:key="s.id"
				class="sounds__item"
			>
				<SkyButton
					:label="s.name"
					:pressed="chosen === s.id"
					:disabled="broken.has(s.id)"
					@click="choose(s.id)"
				/>
				<SkyButton
					variant="quiet"
					icon="play"
					icon-only
					:label="t('settings.sound.try', { name: s.name })"
					@click="preview(s.id)"
				/>
				<small v-if="broken.has(s.id)" class="sounds__note">{{
					t("settings.sound.cannotPlay")
				}}</small>
			</li>
		</ul>
		<small class="sounds__note">{{ t("settings.sound.hint") }}</small>
	</div>
</template>

<style scoped>
.sounds {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
}
.sounds__caption,
.sounds__note {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
.sounds__list {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
	margin: 0;
	padding: 0;
	list-style: none;
}
.sounds__item {
	display: flex;
	align-items: center;
	gap: var(--sky-space-1);
}
</style>
