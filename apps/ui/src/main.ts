import { FH_SCROLL_LABELS } from "@skyhold/ui-kit";
import { createApp, h } from "vue";
import App from "./App.vue";
import { CLIENT } from "./bridge/useCore";
import { connect } from "./bridge/connect";
import { createAppI18n, DEFAULT_LOCALE } from "./i18n";
import { installPointerLog } from "./dev/pointerLog";
import { readForcedFailures } from "./layout/failures";
import { installCursorHiding } from "./layout/cursorHiding";
import { installPointerQuirks } from "./layout/pointerQuirks";

readForcedFailures(location.search);
// First, so every handler sees mended input (a WSLg mouse moves as a separate pen).
installPointerQuirks();
// Then: hide the pointer after pen or touch input, show it again for a mouse.
installCursorHiding();
const i18n = createAppI18n(DEFAULT_LOCALE);

connect()
	.then(({ client }) => {
		const app = createApp(App);
		app.provide(CLIENT, client);
		// Development aid (?debug=1): the page's own UI-channel invoke, for scripted checks.
		if (new URLSearchParams(location.search).has("debug")) {
			(window as { __skyholdInvoke?: unknown }).__skyholdInvoke =
				client.invoke.bind(client);
			installPointerLog();
		}
		app.use(i18n);
		const { t } = i18n.global as unknown as { t(key: string): string };
		app.provide(FH_SCROLL_LABELS, () => ({
			up: t("common.scrollUp"),
			down: t("common.scrollDown"),
		}));
		app.config.errorHandler = (error) =>
			console.error("Unhandled renderer error", error);
		app.mount("#app");
	})
	.catch((error) => {
		console.error(error);
		createApp({
			render: () =>
				h(
					"p",
					{ class: "fatal" },
					(i18n.global as unknown as { t(key: string): string }).t(
						"common.connectFailed",
					),
				),
		}).mount("#app");
	});
