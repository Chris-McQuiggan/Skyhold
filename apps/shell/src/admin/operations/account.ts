import { adminSettings, plainHttp } from "../config";
import { NONE, obj, type OperationDeps, type OperationTable } from "./common";

/** The administrator's own account and sessions, and the Overview page. */
export function accountOperations({ services, internals }: OperationDeps) {
	return {
		// --- Account -------------------------------------------------------------------------
		"account.status": {
			args: NONE,
			audit: false,
			run: () => ({
				username: adminSettings(services.runningConfig().admin).username,
				passwordChangedAt: internals.account.changedAt,
			}),
		},
		"account.changeUsername": {
			args: obj(
				{
					username: {
						type: "string",
						minLength: 1,
						maxLength: 64,
						pattern: "^[A-Za-z0-9._@-]+$",
					},
				},
				["username"],
			),
			reauth: true,
			run: async ({ username }: { username: string }, ctx) => {
				await internals.changeUsername(username, ctx);
				ctx.detail = "username changed";
			},
		},
		"sessions.list": {
			args: NONE,
			audit: false,
			run: (_a, ctx) => internals.sessions.list(ctx.session.id),
		},
		"sessions.revoke": {
			args: obj({ handle: { type: "string", pattern: "^[A-Za-z0-9_-]{8}$" } }, [
				"handle",
			]),
			run: ({ handle }: { handle: string }) => ({
				revoked: internals.sessions.revokeHandle(handle),
			}),
		},
		"sessions.revokeAll": {
			args: obj({ includeCurrent: { type: "boolean" } }),
			run: ({ includeCurrent }: { includeCurrent?: boolean }, ctx) => ({
				revoked: internals.sessions.revokeAll(
					includeCurrent ? undefined : ctx.session.id,
				),
			}),
		},
		// --- Overview ------------------------------------------------------------------------
		"overview.read": {
			args: NONE,
			audit: false,
			run: async () => {
				const s = adminSettings(services.runningConfig().admin);
				const health = services.health();
				const store = services.credentials?.status();
				const notes: string[] = [];
				if (store?.mode === "plaintext") notes.push("credentials-plaintext");
				if (!store || store.mode === "unavailable")
					notes.push("credentials-unavailable");
				const http = plainHttp(s);
				if (http) notes.push(`http-${http}`);
				if (s.allowPublic) notes.push("public-ranges");
				if (internals.account.initialStillSet)
					notes.push("initial-password-set");
				return {
					version: services.version,
					startedAt: services.startedAt,
					health: health.overall,
					attention: Object.values(health.items).filter(
						(i) => i.status !== "ok",
					),
					updates: await services.system.updatesStatus().catch(() => null),
					remote: services.remoteState(),
					notes,
				};
			},
		},
	} satisfies Partial<OperationTable>;
}
