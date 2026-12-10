/**
 * The settings PIN prompt (design 8). When a command fails with `pin-required`, the UI asks for
 * the PIN on the device, unlocks with `pin.unlock` and runs the command again. One prompt at a
 * time; the prompt resolves false when cancelled.
 */
import { shallowRef } from "vue";

export interface PinRequest {
	/** Check a PIN; resolves to an error key or null when accepted. */
	submit(pin: string): Promise<string | null>;
	cancel(): void;
}

export const pinRequest = shallowRef<PinRequest | null>(null);

export function askForPin(
	unlock: (pin: string) => Promise<string | null>,
): Promise<boolean> {
	pinRequest.value?.cancel();
	return new Promise((resolve) => {
		const request: PinRequest = {
			submit: async (pin) => {
				const problem = await unlock(pin);
				if (problem === null) {
					pinRequest.value = null;
					resolve(true);
				}
				return problem;
			},
			cancel: () => {
				if (pinRequest.value === request) pinRequest.value = null;
				resolve(false);
			},
		};
		pinRequest.value = request;
	});
}
