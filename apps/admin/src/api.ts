/**
 * The admin protocol from the browser (admin remote design "HTTP interface"): JSON requests with
 * the `X-Skyhold-Admin` header that cross-site forms cannot send, and Server-Sent Events. The
 * session cookie is HttpOnly; this code never sees it.
 */
import type {
	AdminEvents,
	AdminOperationName,
	BackupUpload,
	LoginResult,
	OpArgs,
	OpResult,
	PasswordChanged,
	SessionState,
} from "@skyhold/shell/admin-contract";
import { reactive } from "vue";
import type { HealthMessage } from "@skyhold/core";

export class ApiError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string,
		readonly details?: {
			problems?: string[];
			messages?: HealthMessage[];
			says?: HealthMessage;
		},
		readonly retryAfterMs?: number,
	) {
		super(message);
	}
}

/** Shared state the shell reacts to: a re-auth prompt, sign-out. */
export const auth = reactive({
	/** Set while an operation waits for the password; the dialog resolves it. */
	reauth: null as null | { resolve: (ok: boolean) => void },
	username: "",
	signedOut: false,
});

async function post<T>(path: string, body: unknown): Promise<T> {
	const r = await fetch(path, {
		method: "POST",
		credentials: "same-origin",
		headers: {
			"Content-Type": "application/json",
			"X-Skyhold-Admin": "1",
		},
		body: JSON.stringify(body ?? {}),
	});
	return read<T>(r);
}

async function read<T>(r: Response): Promise<T> {
	const data = (await r.json().catch(() => ({}))) as {
		result?: T;
		error?: {
			code: string;
			message: string;
			details?: {
				problems?: string[];
				messages?: HealthMessage[];
				says?: HealthMessage;
			};
			retryAfterMs?: number;
		};
	};
	if (!r.ok || data.error) {
		const e = data.error ?? { code: "http", message: r.statusText };
		if (r.status === 401 && e.code === "not-signed-in") auth.signedOut = true;
		throw new ApiError(r.status, e.code, e.message, e.details, e.retryAfterMs);
	}
	return data.result as T;
}

export const login = (username: string, password: string) =>
	post<LoginResult>("/api/login", { username, password });
export const logout = () => post<null>("/api/logout", {});
export const changePassword = (current: string, next: string) =>
	post<PasswordChanged>("/api/password", { current, next });
export const reauth = (password: string) =>
	post<null>("/api/reauth", { password });
export const session = async () =>
	read<SessionState>(
		await fetch("/api/session", { credentials: "same-origin" }),
	);

/** Run `fn`; when the hub asks for re-auth, show the password dialog and retry once. */
async function withReauth<T>(fn: () => Promise<T>): Promise<T> {
	try {
		return await fn();
	} catch (error) {
		if (!(error instanceof ApiError) || error.code !== "reauth-required")
			throw error;
		const ok = await new Promise<boolean>(
			(resolve) => (auth.reauth = { resolve }),
		);
		auth.reauth = null;
		if (!ok) throw error;
		return fn();
	}
}

/** An operation's arguments, which may be left out when it needs none. */
export type OpArgsParam<N extends AdminOperationName> =
	Record<string, never> extends OpArgs<N>
		? [args?: OpArgs<N>]
		: [args: OpArgs<N>];

/** Run an admin operation; asks for the password and retries once when re-auth is needed. */
export function op<N extends AdminOperationName>(
	name: N,
	...[args]: OpArgsParam<N>
): Promise<OpResult<N>> {
	return withReauth(() => post<OpResult<N>>(`/api/op/${name}`, args ?? {}));
}

/** Download through fetch, so errors show in the page instead of a broken file. */
export function download(path: string, body?: unknown): Promise<void> {
	return withReauth(async () => {
		const r = body
			? await fetch(path, {
					method: "POST",
					credentials: "same-origin",
					headers: {
						"Content-Type": "application/json",
						"X-Skyhold-Admin": "1",
					},
					body: JSON.stringify(body),
				})
			: await fetch(path, { credentials: "same-origin" });
		if (!r.ok) await read(r);
		const name =
			/filename="([^"]+)"/.exec(
				r.headers.get("content-disposition") ?? "",
			)?.[1] ?? "download";
		const url = URL.createObjectURL(await r.blob());
		const a = document.createElement("a");
		a.href = url;
		a.download = name;
		a.click();
		setTimeout(() => URL.revokeObjectURL(url), 10_000);
	});
}

/** Upload a backup for restoring: the hub keeps it and says what it holds. */
export function uploadBackup(file: Blob): Promise<BackupUpload> {
	return withReauth(async () =>
		read<BackupUpload>(
			await fetch("/api/upload/backup", {
				method: "POST",
				credentials: "same-origin",
				headers: {
					"Content-Type": "application/octet-stream",
					"X-Skyhold-Admin": "1",
				},
				body: file,
			}),
		),
	);
}

/** Follow `GET /api/events`: each handler gets its topic's updates. Returns a stop function. */
export function events(on: {
	[T in keyof AdminEvents]?: (data: AdminEvents[T]) => void;
}): () => void {
	const topics = Object.keys(on) as Array<keyof AdminEvents>;
	const source = new EventSource(`/api/events?watch=${topics.join(",")}`);
	for (const topic of topics)
		source.addEventListener(topic, (e) => on[topic]?.(JSON.parse(e.data)));
	return () => source.close();
}
