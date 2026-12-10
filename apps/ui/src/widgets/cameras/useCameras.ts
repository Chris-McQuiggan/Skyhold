/** The cameras of the current widget's `camera.stream` provider (design 8.5). */
import type { CameraInfo } from "@skyhold/sdk";
import { computed, shallowRef, type ComputedRef, type ShallowRef } from "vue";
import { useClient } from "../../bridge/useCore";
import { useCapability } from "../../capabilities";

export function useCameras(): ComputedRef<CameraInfo[]> {
	const { data } = useCapability("camera.stream");
	return computed(() => data.value?.cameras ?? []);
}

/**
 * The camera the glance showed when it was tapped, for the Cameras app that tap opens: it starts
 * there and clears it.
 */
export function useOpenOnCamera(): ShallowRef<string | null> {
	const client = useClient();
	let hint = openOn.get(client);
	if (!hint) openOn.set(client, (hint = shallowRef(null)));
	return hint;
}
/** One per connection to a core: a page has one, tests have several. */
const openOn = new WeakMap<object, ShallowRef<string | null>>();
