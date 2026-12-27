/**
 * Follows a hub that is about to restart: asks it something every second, and reloads the page
 * once it answers again, so the page is the new version's own (ADR-045). Without a kept sign-in
 * the reload ends at the sign-in form.
 */
import { onScopeDispose, ref } from "vue";
import { ApiError, session } from "./api";

const POLL_MS = 1_000;
const ANSWER_MS = 10_000;
/** How long to wait for a restart that does not come, once nothing is under way. */
const PATIENCE_MS = 5 * 60_000;

/** The hub gave no answer of its own: it is stopped, or a proxy in front of it says so. */
export const isAway = (e: unknown): boolean =>
	!(e instanceof ApiError) || e.status >= 502;

export function useRestart(
	reload: () => void = () => window.location.reload(),
) {
	/** Waiting for the hub, or following what it does. */
	const following = ref(false);
	/** The hub has stopped answering, so it is restarting. */
	const away = ref(false);
	let run = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;

	function stop() {
		run++;
		clearTimeout(timer);
		following.value = false;
		away.value = false;
	}

	/**
	 * `ask` answers whether to go on: "busy" while the hub works, "waiting" for a restart to come,
	 * or "restarted" when it can tell that it did.
	 */
	function follow(ask: () => Promise<"busy" | "waiting" | "restarted">) {
		stop();
		const mine = run;
		following.value = true;
		let patientSince = Date.now();
		const step = async () => {
			let tooLong: ReturnType<typeof setTimeout> | undefined;
			try {
				const answer = await Promise.race([
					ask(),
					new Promise<never>((_, reject) => {
						tooLong = setTimeout(
							() => reject(new Error("No answer")),
							ANSWER_MS,
						);
					}),
				]);
				if (mine !== run) return;
				if (away.value || answer === "restarted") return reload();
				if (answer === "busy") patientSince = Date.now();
				else if (Date.now() - patientSince > PATIENCE_MS) return stop();
			} catch (e) {
				if (mine !== run) return;
				if (isAway(e)) away.value = true;
				// Signed out: the hub is back, and the reload leads to the sign-in form.
				else if ((e as ApiError).status === 401) return reload();
			} finally {
				clearTimeout(tooLong);
			}
			timer = setTimeout(() => void step(), POLL_MS);
		};
		timer = setTimeout(() => void step(), POLL_MS);
	}

	/** After asking for a restart or reboot: reload once the hub has been away and is back. */
	const reloadWhenBack = () =>
		follow(async () => {
			await session();
			return "waiting";
		});

	onScopeDispose(stop);
	return { following, away, follow, reloadWhenBack, stop };
}
