<script setup lang="ts">
/**
 * The outcome of Test connection, beside its button: a spinner while the hub asks the service, a
 * tick and how long it took when it answered, or an alert and the reason when it did not. Read
 * out politely by screen readers (a live region that stays in the page), and still without
 * motion for people who ask for less.
 */
import { SkyIcon } from "@skyhold/ui-kit";
import { useI18n } from "vue-i18n";

export type TestState =
	| { state: "testing" }
	| { state: "ok"; ms: number }
	| { state: "failed"; message: string };

defineProps<{ result: TestState | undefined }>();
const { t } = useI18n();
</script>

<template>
	<span class="test-result" role="status" aria-live="polite" data-test-result>
		<span
			v-if="result"
			class="test-result__pill"
			:class="`test-result__pill--${result.state}`"
			:data-state="result.state"
		>
			<span
				v-if="result.state === 'testing'"
				class="test-result__spinner"
				aria-hidden="true"
			/>
			<SkyIcon
				v-else
				:name="result.state === 'ok' ? 'check' : 'alert'"
				:size="18"
				aria-hidden="true"
			/>
			<span v-if="result.state === 'testing'">{{ t("config.testing") }}</span>
			<span v-else-if="result.state === 'ok'">
				{{ t("config.testOk") }}
				<span class="test-result__time">{{
					t("connection.tookMs", { ms: result.ms })
				}}</span>
			</span>
			<span v-else>{{ result.message }}</span>
		</span>
	</span>
</template>

<style scoped>
.test-result {
	display: inline-flex;
	min-block-size: 2.25rem;
	align-items: center;
}
.test-result__pill {
	display: inline-flex;
	align-items: center;
	gap: 0.4rem;
	padding: 0.3rem 0.75rem;
	border-radius: 999px;
	border: 1px solid currentColor;
	font-weight: 600;
	line-height: 1.3;
	animation: test-result-in 0.2s ease-out;
}
.test-result__pill--testing {
	color: inherit;
	border-color: var(--sky-border);
	font-weight: normal;
}
.test-result__pill--ok {
	color: var(--sky-ok);
	background: color-mix(in srgb, var(--sky-ok) 12%, transparent);
}
.test-result__pill--failed {
	color: var(--sky-danger);
	background: color-mix(in srgb, var(--sky-danger) 10%, transparent);
}
.test-result__time {
	font-weight: normal;
	opacity: 0.85;
}
.test-result__spinner {
	inline-size: 1rem;
	block-size: 1rem;
	border-radius: 50%;
	border: 2px solid currentColor;
	border-block-start-color: transparent;
	animation: test-result-spin 0.8s linear infinite;
}
@keyframes test-result-spin {
	to {
		transform: rotate(1turn);
	}
}
@keyframes test-result-in {
	from {
		opacity: 0;
		transform: scale(0.92);
	}
}
@media (prefers-reduced-motion: reduce) {
	.test-result__pill {
		animation: none;
	}
	.test-result__spinner {
		animation: none;
		border-block-start-color: currentColor;
		opacity: 0.6;
	}
}
</style>
