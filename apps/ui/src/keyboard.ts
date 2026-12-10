/**
 * On-screen keyboards (design 4.2): one per widget frame, docked to the bottom of that widget,
 * so two people can type in two widgets at once without sharing focus. Layouts are locale data
 * at `locales/<bcp47>/keyboard.json`, following the UI locale with en-GB as the fallback.
 *
 * A text field asks its frame's keyboard to type into it; the field keeps its own value, so the
 * keyboard only sends edits.
 */
import type { KeyboardLayout } from "@skyhold/ui-kit";
import type { InjectionKey, Ref } from "vue";

const files = import.meta.glob<KeyboardLayout>("../locales/*/keyboard.json", {
	eager: true,
	import: "default",
});

export function keyboardLayout(locale: string): KeyboardLayout {
	const byLocale = Object.fromEntries(
		Object.entries(files).map(([path, layout]) => [
			/locales\/([^/]+)\//.exec(path)?.[1] ?? "",
			layout,
		]),
	);
	return (
		byLocale[locale] ??
		byLocale[locale.split("-")[0] ?? ""] ??
		byLocale["en-GB"]!
	);
}

export interface KeyboardTarget {
	insert(text: string): void;
	backspace(): void;
	enter(): void;
	/** Label for the enter key, for example "Search". */
	enterLabel?: string;
}

export interface FrameKeyboard {
	/** The field the frame's keyboard types into, if open. */
	target: Ref<KeyboardTarget | null>;
	open(target: KeyboardTarget): void;
	close(target?: KeyboardTarget): void;
}

export const FRAME_KEYBOARD: InjectionKey<FrameKeyboard> =
	Symbol("frame-keyboard");
