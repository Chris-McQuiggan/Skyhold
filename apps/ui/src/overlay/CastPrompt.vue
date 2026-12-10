<script setup lang="ts">
/**
 * Questions about a cast (DLNA plugin D1, D2), in the shared zone just above the dock: whether a
 * new device may play, where a video or picture goes, and which place it may take when every one
 * is in use. Nothing is replaced unless someone chooses it here.
 */
import type { CastPrompt, Target, WidgetInstance } from "@skyhold/core";
import { SkyButton } from "@skyhold/ui-kit";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../bridge/useCore";
import { configuredOf, useAppName, useApps } from "../dock/apps";
import { useNow } from "../time";

const props = defineProps<{ bottomPx: number }>();
const { t, locale } = useI18n();
const invoke = useInvoke();
const now = useNow();
const prompt = useCoreState<CastPrompt | null>("media.castPrompt", null);
const targets = useCoreState<Target[]>("layout.targets", []);
const instances = useCoreState<Record<string, WidgetInstance>>(
	"widgets.instances",
	{},
);
const { byId } = useApps();
const appName = useAppName();

const secondsLeft = computed(() =>
	prompt.value
		? Math.max(
				0,
				Math.ceil((prompt.value.until - now.value.epochMilliseconds) / 1000),
			)
		: 0,
);
function names(ids: string[]): string {
	const labels = ids.map((id) => {
		const w = instances.value[id];
		if (!w) return "";
		const app = w.element ? undefined : byId(configuredOf(w));
		return app ? appName(app) : t(`widgets.${w.type}`);
	});
	return new Intl.ListFormat(locale.value, { type: "conjunction" }).format(
		new Set(labels.filter(Boolean)),
	);
}
/** The places that may be taken, each named by what it would replace. */
const places = computed(() =>
	targets.value
		.filter((p) => prompt.value?.zones?.includes(p.zone as never))
		.map((p) => ({
			id: p.targetId,
			label: p.replaces.length
				? t("widgets.castPrompt.replace", { name: names(p.replaces) })
				: t(`widgets.castPrompt.${p.zone}`),
		})),
);
const question = computed(() => {
	const p = prompt.value;
	if (!p) return "";
	// A sender with no name of its own is known only by its address: say it once.
	if (p.kind === "authorise" && p.sender === p.address)
		return t("widgets.castPrompt.authoriseAddress", { address: p.address });
	if (p.kind === "authorise")
		return t("widgets.castPrompt.authorise", {
			sender: p.sender,
			address: p.address ?? "",
		});
	return t(
		p.mediaClass === "image"
			? "widgets.castPrompt.picture"
			: "widgets.castPrompt.video",
		{ sender: p.sender },
	);
});
function answer(value: string, targetId?: string) {
	if (prompt.value)
		void invoke("cast.answer", {
			id: prompt.value.id,
			answer: value,
			...(targetId ? { targetId } : {}),
		});
}
</script>

<template>
	<section
		v-if="prompt"
		class="cast-prompt"
		role="alertdialog"
		:aria-label="question"
		data-covers-web
		:data-cast-prompt="prompt.kind"
		:style="{ insetBlockEnd: `${props.bottomPx}px` }"
	>
		<header class="cast-prompt__head">
			<strong>{{ question }}</strong>
			<span class="cast-prompt__left">{{
				t("widgets.castPrompt.left", { count: secondsLeft })
			}}</span>
		</header>
		<div class="cast-prompt__row">
			<template v-if="prompt.kind === 'authorise'">
				<SkyButton
					v-for="a in ['once', 'always', 'block']"
					:key="a"
					:label="t(`widgets.castPrompt.${a}`)"
					:data-cast-answer="a"
					@click="answer(a)"
				/>
			</template>
			<template v-else>
				<template v-if="prompt.kind === 'where'">
					<SkyButton
						v-for="a in ['full', 'adult', 'shared']"
						:key="a"
						:label="t(`widgets.castPrompt.${a}`)"
						:data-cast-answer="a"
						@click="answer(a)"
					/>
				</template>
				<template v-else>
					<SkyButton
						v-for="p in places"
						:key="p.id"
						:label="p.label"
						data-cast-answer="target"
						@click="answer('target', p.id)"
					/>
				</template>
				<SkyButton
					v-if="prompt.mediaClass === 'video'"
					:label="t('widgets.castPrompt.sound')"
					data-cast-answer="sound"
					@click="answer('sound')"
				/>
				<SkyButton
					:label="t('widgets.castPrompt.refuse')"
					data-cast-answer="refuse"
					@click="answer('refuse')"
				/>
			</template>
		</div>
	</section>
</template>

<style scoped>
.cast-prompt {
	position: absolute;
	inset-inline: var(--sky-space-3);
	z-index: 40;
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
	margin-block-end: var(--sky-space-2);
	padding: var(--sky-space-3);
	border: 4px solid var(--sky-accent);
	border-radius: var(--sky-radius-l);
	background: var(--sky-surface);
	color: var(--sky-text);
	font-size: var(--sky-text-body);
	box-shadow: var(--sky-elevation-2);
}
.cast-prompt__head {
	display: flex;
	justify-content: space-between;
	gap: var(--sky-space-2);
}
.cast-prompt__left {
	flex: none;
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
	font-variant-numeric: tabular-nums;
}
.cast-prompt__row {
	display: flex;
	flex-wrap: wrap;
	gap: var(--sky-hit-gap);
}
</style>
