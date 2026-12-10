<script setup lang="ts">
/**
 * One entry of a Listen list, as a button: an item, with its cover, its title and the line under
 * it, or a chapter, with its length at the end. The list puts any action, such as Play, beside it.
 */
import { SkyIcon } from "@skyhold/ui-kit";
import { useI18n } from "vue-i18n";

defineProps<{
	title: string;
	/** The line under the title. */
	detail?: string;
	/** At the end of the entry: a chapter's length. */
	aside?: string;
	/** A small cover image. */
	cover?: string;
	/** A thumbnail even without a cover, which can say how far through the item someone is. */
	thumb?: boolean;
	percent?: number | null;
	finished?: boolean;
}>();
const { t } = useI18n();
</script>

<template>
	<button type="button" class="listen__entry">
		<span v-if="thumb" class="listen__thumb">
			<img v-if="cover" :src="cover" alt="" loading="lazy" />
			<SkyIcon v-else name="headphones" :size="32" />
			<span v-if="typeof percent === 'number'" class="listen__percent">{{
				t("widgets.listenView.percent", { n: percent })
			}}</span>
		</span>
		<img v-else-if="cover" :src="cover" alt="" loading="lazy" />
		<span class="listen__entry-text">
			<span>
				<SkyIcon
					v-if="finished"
					name="check"
					:size="20"
					:aria-label="t('widgets.listenView.finished')"
				/>
				{{ title }}
			</span>
			<small v-if="detail !== undefined" class="listen__muted">{{
				detail
			}}</small>
		</span>
		<small v-if="aside !== undefined" class="listen__muted">{{ aside }}</small>
	</button>
</template>

<style scoped>
.listen__entry {
	display: flex;
	flex: 1;
	align-items: center;
	gap: var(--sky-space-2);
	min-inline-size: 0;
	min-block-size: var(--sky-hit-min);
	padding: 0;
	border: 0;
	background: none;
	color: inherit;
	font: inherit;
	font-size: var(--sky-text-body);
	text-align: start;
	cursor: pointer;
}
.listen__entry img,
.listen__thumb {
	flex: none;
	inline-size: 64px;
	block-size: 64px;
	border-radius: var(--sky-radius-s);
	object-fit: cover;
}
.listen__thumb {
	position: relative;
	display: flex;
	align-items: center;
	justify-content: center;
	background: var(--sky-surface-muted);
}
.listen__percent {
	position: absolute;
	inset-block-end: 2px;
	inset-inline-end: 2px;
	padding-inline: 4px;
	border-radius: var(--sky-radius-s);
	background: var(--sky-surface);
	font-size: var(--sky-text-small);
}
.listen__entry-text {
	display: flex;
	flex: 1;
	flex-direction: column;
	min-inline-size: 0;
	overflow-wrap: anywhere;
}
.listen__muted {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
</style>
