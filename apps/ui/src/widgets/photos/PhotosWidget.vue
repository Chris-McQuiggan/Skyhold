<script setup lang="ts">
/** Photos: the slideshow as a layout element, the browser as an opened widget. */
import { useCapability } from "../../capabilities";
import ElementPlaceholder from "../ElementPlaceholder.vue";
import { useWidget } from "../context";
import PhotoBrowser from "./PhotoBrowser.vue";
import PhotoSlideshow from "./PhotoSlideshow.vue";

const { instance } = useWidget();
const photos = useCapability("photos");
</script>

<template>
	<ElementPlaceholder v-if="!photos.data.value" />
	<PhotoSlideshow v-else-if="instance.element" />
	<PhotoBrowser v-else />
</template>
