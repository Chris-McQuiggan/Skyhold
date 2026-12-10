declare module "*.vue" {
	import type { DefineComponent } from "vue";
	const component: DefineComponent<object, object, unknown>;
	export default component;
}

interface Window {
	/** Exposed by the Electron preload; absent when the renderer runs in a plain browser. */
	skyhold?: { platform: string; shell: true };
}
