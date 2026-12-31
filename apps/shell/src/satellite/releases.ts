/**
 * The releases of the voice satellite's program (ADR-048), from its makers' project on GitHub: which is
 * the newest, looked up once a day while a satellite is installed, and when the administrator asks.
 */
import { SATELLITE_RELEASE } from "@skyhold/system/protocol";
import { compareReleaseVersions } from "../system/updater";

/** The release that this version of Skyhold was tested with. */
export const TESTED_RELEASE = "2.2.1";
const LATEST =
	"https://api.github.com/repos/OHF-Voice/linux-voice-assistant/releases/latest";

/** The newest release, or null when it is not numbered as they are. */
export async function latestRelease(
	get: typeof fetch = fetch,
): Promise<string | null> {
	const r = await get(LATEST, {
		headers: {
			Accept: "application/vnd.github+json",
			"X-GitHub-Api-Version": "2022-11-28",
			"User-Agent": "skyhold-updater",
		},
		signal: AbortSignal.timeout(30_000),
	});
	if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
	const { tag_name } = (await r.json()) as { tag_name?: unknown };
	const release = String(tag_name ?? "").replace(/^v/, "");
	return SATELLITE_RELEASE.test(release) ? release : null;
}

export const isNewer = (a: string, b: string) =>
	compareReleaseVersions(a, b) > 0;
