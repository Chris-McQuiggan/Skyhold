/**
 * Navigation and permission policy for the UI view. The renderer is a local file; it may not
 * navigate anywhere else, open windows or request device permissions. Web widgets have their
 * own policy (ADR-010, `web-views.ts`).
 */

import { normalize, resolve, sep } from "node:path";

export const UI_SCHEME = "skyhold";

/**
 * Map a skyhold://ui/... URL to a file inside the renderer build, or null if it would escape
 * the build directory or names another host.
 */
export function resolveUiAsset(root: string, url: string): string | null {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return null;
	}
	if (parsed.protocol !== `${UI_SCHEME}:` || parsed.host !== "ui") return null;
	const relative =
		decodeURIComponent(parsed.pathname).replace(/^\/+/, "") || "index.html";
	const base = resolve(root);
	const file = normalize(resolve(base, relative));
	return file === base || file.startsWith(base + sep) ? file : null;
}

export function isAllowedUiNavigation(target: string, uiUrl: string): boolean {
	try {
		const t = new URL(target);
		const u = new URL(uiUrl);
		if (u.protocol === `${UI_SCHEME}:`)
			return (
				t.protocol === u.protocol &&
				t.host === u.host &&
				t.pathname === u.pathname
			);
		return t.origin === u.origin;
	} catch {
		return false;
	}
}

/** Environment variables passed through to the app's own child processes, if any. */
export const ENV_ALLOWLIST = [
	// Needed to load Electron's own libraries where they are not in the default search path.
	"LD_LIBRARY_PATH",
	"HOME",
	"LANG",
	"LC_ALL",
	"TZ",
	"XDG_RUNTIME_DIR",
	"WAYLAND_DISPLAY",
	"DISPLAY",
] as const;
