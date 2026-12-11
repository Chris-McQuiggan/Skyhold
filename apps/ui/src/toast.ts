/**
 * A short confirmation as a toast, through the notification system (design 4.4): an `info`
 * notification raised from the UI channel. It shows in the notification layer and times out; it
 * never goes to the notification center, because the person at the screen just caused it. A `key`
 * replaces the previous toast with the same key instead of stacking.
 */
import { useInvoke } from "./bridge/useCore";

export function useToast(): (title: string, key?: string) => void {
	const invoke = useInvoke();
	return (title, key) =>
		void invoke("notify.raise", {
			urgency: "info",
			// The core accepts titles of up to 80 characters.
			title: title.length > 80 ? `${title.slice(0, 79)}…` : title,
			...(key ? { key } : {}),
		});
}
