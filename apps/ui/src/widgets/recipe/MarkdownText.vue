<script setup lang="ts">
/** Step and note text as limited Markdown: paragraphs, emphasis and lists, never HTML. */
import { parseMarkdown, type Inline } from "@skyhold/sdk";
import { computed } from "vue";
import { htmlToText } from "./model";

const props = defineProps<{ source: string }>();
const blocks = computed(() => parseMarkdown(props.source, htmlToText));
const tag = (i: Inline) => (i.strong ? "strong" : i.em ? "em" : "span");
</script>

<template>
	<div class="md">
		<template v-for="(block, b) in blocks" :key="b">
			<p v-if="block.kind === 'p'">
				<component :is="tag(i)" v-for="(i, n) in block.inline" :key="n">{{
					i.text
				}}</component>
			</p>
			<component :is="block.kind" v-else>
				<li v-for="(item, n) in block.items" :key="n">
					<component :is="tag(i)" v-for="(i, m) in item" :key="m">{{
						i.text
					}}</component>
				</li>
			</component>
		</template>
	</div>
</template>

<style scoped>
.md p {
	margin-block: 0 0.6em;
}
.md p:last-child {
	margin-block-end: 0;
}
.md ul,
.md ol {
	margin-block: 0 0.6em;
	padding-inline-start: 1.4em;
}
</style>
