<script setup lang="ts">
import { onMounted } from "vue";
import { useI18n } from "vue-i18n";
import { formatDuration, formatTime, problemLines } from "../i18n";
import { useOp } from "../use";

const { t } = useI18n();
const { data, error, load } = useOp("overview.read");
onMounted(load);
</script>

<template>
	<h1>{{ t("nav.overview") }}</h1>
	<p v-if="error" class="error">{{ error }}</p>
	<template v-if="data">
		<p v-for="note in data.notes" :key="note" class="banner">
			{{ t(`overview.notes.${note}`) }}
		</p>
		<div class="card">
			<p>{{ t("overview.version", { version: data.version }) }}</p>
			<p>
				{{
					t("overview.running", {
						since: formatTime(data.startedAt),
						duration: formatDuration((Date.now() - data.startedAt) / 1000),
					})
				}}
			</p>
			<p>
				{{ t("overview.health") }}
				<strong :class="`status-${data.health}`">{{
					t(`status.${data.health}`)
				}}</strong>
			</p>
			<p v-if="data.updates?.available && !data.updates.skipped">
				{{ t("overview.update", { version: data.updates.version ?? "" }) }}
				<a href="/updates">{{ t("nav.updates") }}</a>
			</p>
		</div>
		<h2>{{ t("overview.attention") }}</h2>
		<p v-if="!data.attention.length" class="ok">{{ t("overview.allWell") }}</p>
		<ul v-else>
			<li v-for="item in data.attention" :key="item.id">
				<strong :class="`status-${item.status}`">{{ item.id }}</strong>
				<span v-for="line in problemLines(item)" :key="line" class="line">{{
					line
				}}</span>
			</li>
		</ul>
		<h2>{{ t("overview.address") }}</h2>
		<ul>
			<li v-for="url in data.remote.urls" :key="url" class="mono">{{ url }}</li>
		</ul>
		<p v-if="data.remote.fingerprint">
			{{ t("overview.fingerprint") }}
			<span class="mono">{{ data.remote.fingerprint }}</span>
		</p>
	</template>
</template>
