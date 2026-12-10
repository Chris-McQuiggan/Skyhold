/**
 * Errors the admin host returns to the admin server (ADR-031). The code and message are safe to
 * show in the admin GUI; they never contain a password, credential or stored value.
 */
export class AdminError extends Error {
	constructor(
		readonly code: string,
		message: string,
		/** HTTP status for the server to answer with. */
		readonly status = 400,
		readonly details?: Record<string, unknown>,
	) {
		super(message);
		this.name = "AdminError";
	}
}

export const unauthenticated = () =>
	new AdminError("not-signed-in", "Sign in first", 401);
export const reauthRequired = () =>
	new AdminError(
		"reauth-required",
		"Enter your password again to do this",
		403,
	);
export const passwordChangeRequired = () =>
	new AdminError(
		"password-change-required",
		"Change the initial password first",
		403,
	);
export const notAvailable = (what: string) =>
	new AdminError(
		"not-available",
		`${what} is not available on this hub yet`,
		501,
	);
