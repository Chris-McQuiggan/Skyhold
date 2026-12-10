import {
	BridgeClient,
	createCore,
	createPortPair,
	type Core,
	type CoreOptions,
} from "@skyhold/core";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach } from "vitest";
import App from "../src/App.vue";
import { CLIENT } from "../src/bridge/useCore";
import { createAppI18n } from "../src/i18n";

// A test that leaves its app mounted leaves its timers running: a camera view would go on fetching
// after the test's own `fetch` is gone, for real, and keep the worker from closing.
const mounted: Array<() => void> = [];
afterEach(() => {
	for (const end of mounted.splice(0)) end();
});

/** Publish a stand-in for a core service's state: a test fills in only what it reads. */
export function fakeState(core: Core, path: string, value: unknown): void {
	core.state.set(path, value);
}

export async function settle(): Promise<void> {
	for (let i = 0; i < 5; i++) {
		await flushPromises();
		await new Promise((r) => setTimeout(r, 0));
	}
}

export async function mountApp(options: CoreOptions = {}): Promise<{
	wrapper: ReturnType<typeof mount>;
	core: Core;
}> {
	const core = createCore({
		logSink: () => {},
		layout: { showUnprovidedElements: true },
		...options,
	});
	core.start();
	const [server, port] = createPortPair();
	core.connect(server, "ui");
	const client = new BridgeClient({
		...port,
		// Tests stop the core themselves, and what unmounts afterwards still says goodbye.
		post: (message) => {
			try {
				port.post(message);
			} catch {
				// The core has stopped.
			}
		},
	});
	const wrapper = mount(App, {
		attachTo: document.body,
		global: {
			plugins: [createAppI18n()],
			provide: { [CLIENT as symbol]: client },
		},
	});
	mounted.push(() => {
		wrapper.unmount();
		core.stop();
	});
	await settle();
	return { wrapper, core };
}

export function buttonByText(wrapper: ReturnType<typeof mount>, text: string) {
	const button = wrapper.findAll("button").find((b) => b.text().includes(text));
	if (!button) throw new Error(`No button "${text}"`);
	return button;
}

export async function tapApp(
	wrapper: ReturnType<typeof mount>,
	type: string,
): Promise<void> {
	const icon = wrapper.get(`[data-app="${type}"]`);
	icon.element.dispatchEvent(
		new PointerEvent("pointerdown", { bubbles: true, pointerId: 1 }),
	);
	icon.element.dispatchEvent(
		new PointerEvent("pointerup", { bubbles: true, pointerId: 1 }),
	);
	await settle();
}

/** Opens Apps, then its Settings row, then the given settings tab (by its label). */
export async function openSettings(
	wrapper: ReturnType<typeof mount>,
	tab?: string,
): Promise<ReturnType<ReturnType<typeof mount>["get"]>> {
	await wrapper.get('[data-dock="apps"]').trigger("click");
	await settle();
	await wrapper.get('[data-apps="settings"]').trigger("click");
	await settle();
	const dialog = wrapper.get('[role="dialog"][aria-label="Settings"]');
	if (tab) {
		const button = dialog
			.findAll('[role="tab"]')
			.find((b) => b.text().startsWith(tab));
		if (!button) throw new Error(`No settings tab "${tab}"`);
		await button.trigger("click");
		await settle();
	}
	return dialog;
}

/** Taps an element in edit mode, so its own controls show. */
export async function selectElement(
	wrapper: ReturnType<typeof mount>,
	type: string,
): Promise<void> {
	const slot = wrapper
		.get(`[data-placeholder="${type}"]`)
		.element.closest("[data-slot-id]")!;
	slot
		.querySelector(".slot__edit")!
		.dispatchEvent(
			new PointerEvent("pointerdown", { bubbles: true, pointerId: 1 }),
		);
	window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1 }));
	await settle();
}
