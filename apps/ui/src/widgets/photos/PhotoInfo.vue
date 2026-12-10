<script setup lang="ts">
/**
 * A photo's details (docs/plugins/immich.md, "photo detail"): when and where it was taken, who is
 * in it, its tags, albums and description, and the camera on request. A person opens their photos.
 */
import type { PhotoDetail } from "@skyhold/sdk";
import { SkyButton, SkyIcon } from "@skyhold/ui-kit";
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import { useSettings } from "../../settings";
import { cameraLine, coordinates, placeName, whenTaken } from "./format";

defineProps<{ photo: PhotoDetail }>();
defineEmits<{ person: [person: PhotoDetail["people"][number]] }>();
const { t } = useI18n();
const settings = useSettings();
const showCamera = ref(false);
</script>

<template>
	<dl class="photos__info">
		<dt>{{ t("widgets.photo.when") }}</dt>
		<dd>{{ whenTaken(photo, settings.locale, settings.timeZone) }}</dd>
		<template v-if="photo.place">
			<dt>{{ t("widgets.photo.where") }}</dt>
			<dd>
				{{ placeName(photo.place) }}
				<small
					v-if="coordinates(photo.place, settings.locale)"
					class="photos__muted"
				>
					<br />{{ coordinates(photo.place, settings.locale) }}
				</small>
			</dd>
		</template>
		<template v-if="photo.people.length">
			<dt>{{ t("widgets.photo.who") }}</dt>
			<dd class="photos__chips">
				<SkyButton
					v-for="p in photo.people"
					:key="p.id"
					:label="p.name"
					@click="$emit('person', p)"
				/>
			</dd>
		</template>
		<template v-if="photo.tags.length">
			<dt>{{ t("widgets.photo.tags") }}</dt>
			<dd>{{ photo.tags.map((x) => x.path).join(", ") }}</dd>
		</template>
		<template v-if="photo.albums.length">
			<dt>{{ t("widgets.photo.albums") }}</dt>
			<dd>{{ photo.albums.map((x) => x.name).join(", ") }}</dd>
		</template>
		<template v-if="photo.description">
			<dt>{{ t("widgets.photo.description") }}</dt>
			<dd>{{ photo.description }}</dd>
		</template>
		<template v-if="photo.camera">
			<dt>
				<button
					type="button"
					class="photos__disclose"
					:aria-expanded="showCamera"
					@click="showCamera = !showCamera"
				>
					{{ t("widgets.photo.camera") }}
					<SkyIcon
						:name="showCamera ? 'chevronUp' : 'chevronDown'"
						:size="24"
					/>
				</button>
			</dt>
			<dd v-if="showCamera">
				{{ cameraLine(photo.camera, settings.locale) }}
			</dd>
		</template>
	</dl>
</template>

<style scoped>
.photos__info {
	display: grid;
	grid-template-columns: auto 1fr;
	align-content: start;
	gap: var(--sky-space-1) var(--sky-space-2);
	margin: 0;
	font-size: var(--sky-text-body);
}
.photos__info dt {
	color: var(--sky-text-muted);
}
.photos__info dd {
	margin: 0;
}
.photos__chips {
	display: flex;
	flex-wrap: wrap;
	gap: var(--sky-space-1);
}
.photos__disclose {
	display: inline-flex;
	align-items: center;
	gap: 4px;
	min-block-size: var(--sky-hit-min);
	padding: 0;
	border: 0;
	background: none;
	color: inherit;
	font: inherit;
	cursor: pointer;
}
.photos__muted {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
</style>
