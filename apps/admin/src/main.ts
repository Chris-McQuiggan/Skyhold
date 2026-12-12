/**
 * Admin GUI entry (ADR-031, R4). `/login` and `/account/password` are real URLs with standard
 * forms so password managers can save and fill them (R9); every other path is the console.
 */
import "@skyhold/ui-kit/tokens.css";
import "@skyhold/ui-kit/isolate.css";
import "./style.css";
import { createApp } from "vue";
import App from "./App.vue";
import { i18n } from "./i18n";

const dark = window.matchMedia?.("(prefers-color-scheme: dark)");
const applyTheme = () =>
	document.documentElement.setAttribute(
		"data-theme",
		dark?.matches ? "dark" : "light",
	);
applyTheme();
dark?.addEventListener?.("change", applyTheme);

createApp(App).use(i18n).mount("#app");
