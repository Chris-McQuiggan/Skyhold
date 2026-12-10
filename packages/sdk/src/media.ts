/**
 * Plugin media path (ADR-019): bytes a plugin fetched (images, video) travel to the host on a
 * second message port, separate from the JSON-RPC control port, as structured-clone frames.
 *
 * - `MediaServer` runs in the plugin: it answers `request` frames with a `head`, `chunk`s and
 *   `end` (or `error`), sending a chunk only while it holds credit.
 * - `MediaClient` runs in the host: it sends requests, grants credit as the consumer reads, and
 *   exposes each response as an async iterable of chunks.
 *
 * Neither knows about Electron; the transport is a `MediaChannel`.
 */

export const MEDIA_CONTENT_TYPES = [
	"image/jpeg",
	"image/png",
	"image/webp",
	"image/avif",
	"image/gif",
	"video/mp4",
	"video/webm",
	// Audio (ADR-019).
	"audio/mpeg",
	"audio/mp4",
	"audio/aac",
	"audio/flac",
	"audio/x-flac",
	"audio/ogg",
	"audio/opus",
	"audio/wav",
	"audio/x-wav",
	"audio/webm",
	// Timed text tracks (ADR-019).
	"text/vtt",
] as const;

export type MediaContentType = (typeof MEDIA_CONTENT_TYPES)[number];

export const MEDIA_LIMITS = {
	/** Largest response to a request without a byte range. */
	maxUnrangedBytes: 32 * 1024 * 1024,
	maxChunkBytes: 256 * 1024,
	initialCredit: 8,
	concurrentPerInstance: 8,
	headTimeoutMs: 15_000,
	idleTimeoutMs: 30_000,
	defaultMaxAgeSeconds: 3600,
} as const;

export const isMediaContentType = (v: unknown): v is MediaContentType =>
	(MEDIA_CONTENT_TYPES as readonly unknown[]).includes(v);

/** Audio and video may be unbounded; images never (ADR-019). */
export const isStreamable = (type: string) =>
	type.startsWith("audio/") || type.startsWith("video/");

export type ImageContentType = Extract<MediaContentType, `image/${string}`>;

/** An image's type from its first bytes, for a server that labels them loosely; else null. */
export function imageType(bytes: Uint8Array): ImageContentType | null {
	const has = (offset: number, text: string) =>
		[...text].every((c, i) => bytes[offset + i] === c.charCodeAt(0));
	if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
		return "image/jpeg";
	if (bytes[0] === 0x89 && has(1, "PNG")) return "image/png";
	if (has(0, "GIF8")) return "image/gif";
	if (has(0, "RIFF") && has(8, "WEBP")) return "image/webp";
	if (has(4, "ftyp") && (has(8, "avif") || has(8, "avis"))) return "image/avif";
	return null;
}

/** The one text type: WebVTT tracks for `<track>` (ADR-019). */
export const TEXT_TRACK_TYPE = "text/vtt";

/** Largest text track response (ADR-019). */
export const MAX_TEXT_TRACK_BYTES = 2 * 1024 * 1024;

/** Open unbounded responses per instance (ADR-019). */
export const MAX_UNBOUNDED_PER_INSTANCE = 4;

/** Inclusive byte range; `end` omitted means "to the end". */
export interface ByteRange {
	start: number;
	end?: number;
}

export type MediaErrorCode =
	| "not-found"
	| "unavailable"
	| "provider-error"
	| "invalid-response"
	| "timeout"
	| "too-large"
	| "cancelled"
	/** Too many unbounded streams open for this instance. */
	| "busy";

export type MediaFrame =
	| {
			id: number;
			type: "request";
			ref: string;
			method: "GET" | "HEAD";
			range?: ByteRange;
			credit: number;
	  }
	| { id: number; type: "credit"; n: number }
	| { id: number; type: "cancel" }
	| {
			id: number;
			type: "head";
			contentType: string;
			/** Total size of the resource, when known. */
			size?: number;
			/** The range actually served (206), when the request had one. */
			range?: { start: number; end: number };
			maxAge?: number;
			/** No end and no size or ranges (ADR-019). */
			unbounded?: true;
	  }
	| { id: number; type: "chunk"; data: Uint8Array }
	| { id: number; type: "end" }
	| { id: number; type: "error"; code: MediaErrorCode };

export interface MediaChannel {
	post(frame: MediaFrame): void;
	onFrame(listener: (frame: unknown) => void): void;
}

/** Two connected in-memory channels, for tests and in-process plugins. */
export function createMediaChannelPair(): [MediaChannel, MediaChannel] {
	const listeners: [Array<(f: unknown) => void>, Array<(f: unknown) => void>] =
		[[], []];
	const make = (self: 0 | 1): MediaChannel => ({
		post: (frame) => {
			const copy = structuredClone(frame);
			queueMicrotask(() =>
				listeners[self === 0 ? 1 : 0].forEach((l) => l(copy)),
			);
		},
		onFrame: (l) => listeners[self].push(l),
	});
	return [make(0), make(1)];
}

// ---- Plugin side ----------------------------------------------------------------------------

export interface MediaRequest {
	ref: string;
	method: "GET" | "HEAD";
	range?: ByteRange;
}

export interface MediaResult {
	contentType: MediaContentType;
	/** Total size of the resource, when known. */
	size?: number;
	/**
	 * The bytes. A `Uint8Array` is the whole resource; the server slices it to the requested
	 * range. An async iterable must already be the requested range, described by `range`.
	 */
	body: Uint8Array | AsyncIterable<Uint8Array>;
	range?: { start: number; end: number };
	/** Seconds the consumer may reuse the response. */
	maxAge?: number;
	/**
	 * A stream with no end or no ranges (ADR-019): sent without size or range, from
	 * the start whatever was asked. Only cast targets and granted instances may send one.
	 */
	unbounded?: boolean;
}

/** Answer a request, or return null when the ref is unknown. Throw for a provider failure. */
export type MediaHandler = (
	request: MediaRequest,
) => Promise<MediaResult | null>;

/** The Range header value asking for `range`: `bytes=100-199`, or `bytes=100-` to the end. */
export const rangeHeader = (range: ByteRange): string =>
	`bytes=${range.start}-${range.end ?? ""}`;

/**
 * A provider's streamed response as the result for `request`: its body as chunks (none for HEAD),
 * with its range and size from `Content-Range` or `Content-Length`. A provider that ignored the
 * range sent the whole resource, which is described as such. An unbounded result has neither.
 */
export async function relayResponse(
	res: Response,
	request: Pick<MediaRequest, "method" | "range">,
	contentType: MediaContentType,
	unbounded = false,
): Promise<MediaResult> {
	const head = request.method === "HEAD";
	if (head) await res.body?.cancel().catch(() => {});
	const body = head ? (async function* () {})() : chunksOf(res);
	if (unbounded) return { contentType, body, unbounded: true };
	const out: MediaResult = { contentType, body, maxAge: 0 };
	const span = /bytes (\d+)-(\d+)\/(\d+|\*)/.exec(
		res.headers.get("content-range") ?? "",
	);
	const length = Number(res.headers.get("content-length") ?? NaN);
	if (res.status === 206 && span) {
		out.range = { start: Number(span[1]), end: Number(span[2]) };
		if (span[3] !== "*") out.size = Number(span[3]);
	} else if (Number.isFinite(length)) {
		out.size = length;
		if (request.range) out.range = { start: 0, end: length - 1 };
	}
	return out;
}

async function* chunksOf(res: Response): AsyncGenerator<Uint8Array> {
	if (!res.body) return;
	const reader = res.body.getReader();
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) return;
			if (value?.byteLength) yield value;
		}
	} finally {
		void reader.cancel().catch(() => {});
	}
}

export class MediaServer {
	private readonly streams = new Map<
		number,
		{ credit: number; cancelled: boolean; wake: (() => void) | null }
	>();

	constructor(
		private readonly channel: MediaChannel,
		private readonly handler: MediaHandler,
	) {
		channel.onFrame((raw) => this.receive(raw));
	}

	private receive(raw: unknown): void {
		const f = raw as MediaFrame;
		if (!f || typeof f !== "object" || typeof f.id !== "number") return;
		const stream = this.streams.get(f.id);
		switch (f.type) {
			case "request":
				if (stream) return;
				this.streams.set(f.id, {
					credit: f.credit,
					cancelled: false,
					wake: null,
				});
				void this.serve(f);
				return;
			case "credit":
				if (stream && f.n > 0) {
					stream.credit += f.n;
					stream.wake?.();
				}
				return;
			case "cancel":
				if (stream) {
					stream.cancelled = true;
					stream.wake?.();
				}
				return;
			default:
				// Frames only a server sends: ignored.
				return;
		}
	}

	private async serve(
		f: Extract<MediaFrame, { type: "request" }>,
	): Promise<void> {
		const { id } = f;
		const stream = this.streams.get(id)!;
		const post = (frame: MediaFrame): void => {
			if (!stream.cancelled) this.channel.post(frame);
		};
		try {
			const result = await this.handler({
				ref: f.ref,
				method: f.method,
				...(f.range ? { range: f.range } : {}),
			});
			if (!result) return post({ id, type: "error", code: "not-found" });
			if (!isMediaContentType(result.contentType))
				return post({ id, type: "error", code: "invalid-response" });
			let body = result.body;
			let range = result.range;
			let size = result.size;
			if (result.unbounded) {
				if (!isStreamable(result.contentType))
					return post({ id, type: "error", code: "invalid-response" });
				range = undefined;
				size = undefined;
			} else if (body instanceof Uint8Array) {
				size = body.byteLength;
				if (f.range) {
					const start = Math.min(f.range.start, size);
					const end = Math.min(f.range.end ?? size - 1, size - 1);
					body = body.subarray(start, end + 1);
					range = { start, end };
				}
			}
			post({
				id,
				type: "head",
				contentType: result.contentType,
				...(size !== undefined ? { size } : {}),
				...(range ? { range } : {}),
				...(result.maxAge !== undefined && !result.unbounded
					? { maxAge: result.maxAge }
					: {}),
				...(result.unbounded ? { unbounded: true as const } : {}),
			});
			if (f.method === "HEAD") return post({ id, type: "end" });
			const chunks = body instanceof Uint8Array ? [body] : body;
			for await (const piece of chunks) {
				for (
					let at = 0;
					at < piece.byteLength;
					at += MEDIA_LIMITS.maxChunkBytes
				) {
					while (stream.credit <= 0 && !stream.cancelled)
						await new Promise<void>((r) => (stream.wake = r));
					stream.wake = null;
					if (stream.cancelled) return;
					stream.credit--;
					// Copy so the frame owns exactly its bytes, not a view of a larger buffer.
					post({
						id,
						type: "chunk",
						data: piece.slice(at, at + MEDIA_LIMITS.maxChunkBytes),
					});
				}
			}
			post({ id, type: "end" });
		} catch {
			post({ id, type: "error", code: "provider-error" });
		} finally {
			this.streams.delete(id);
		}
	}
}

// ---- Host side ------------------------------------------------------------------------------

export interface MediaTimers {
	setTimeout(fn: () => void, ms: number): unknown;
	clearTimeout(handle: unknown): void;
}

const globalTimers: MediaTimers = {
	setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
	clearTimeout: (h) =>
		globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
};

export interface MediaHead {
	contentType: MediaContentType;
	size?: number;
	range?: { start: number; end: number };
	maxAge?: number;
	unbounded?: true;
}

export type MediaClientResult =
	| {
			ok: true;
			head: MediaHead;
			body: AsyncIterable<Uint8Array> & { cancel(): void };
	  }
	| { ok: false; code: MediaErrorCode };

interface ClientStream {
	resolveHead: (r: MediaClientResult) => void;
	headDone: boolean;
	chunks: Uint8Array[];
	done: boolean;
	error: MediaErrorCode | null;
	wake: (() => void) | null;
	timer: unknown;
	received: number;
	/** Chunks the plugin may still send: credit granted and not yet used. */
	owed: number;
	ranged: boolean;
	unbounded: boolean;
	/** A text track: capped at `MAX_TEXT_TRACK_BYTES`. */
	text?: boolean;
}

export class MediaClient {
	private nextId = 1;
	private readonly streams = new Map<number, ClientStream>();
	private closed = false;

	constructor(
		private readonly channel: MediaChannel,
		private readonly timers: MediaTimers = globalTimers,
		/** Whether this instance may send unbounded responses (ADR-019). */
		private readonly allowUnbounded: () => boolean = () => false,
	) {
		channel.onFrame((raw) => this.receive(raw));
	}

	request(request: MediaRequest): Promise<MediaClientResult> {
		if (this.closed) return Promise.resolve({ ok: false, code: "unavailable" });
		const id = this.nextId++;
		return new Promise((resolveHead) => {
			const s: ClientStream = {
				resolveHead,
				headDone: false,
				chunks: [],
				done: false,
				error: null,
				wake: null,
				timer: null,
				received: 0,
				owed: MEDIA_LIMITS.initialCredit,
				ranged: !!request.range,
				unbounded: false,
			};
			this.streams.set(id, s);
			this.arm(id, s, MEDIA_LIMITS.headTimeoutMs);
			this.channel.post({
				id,
				type: "request",
				ref: request.ref,
				method: request.method,
				...(request.range ? { range: request.range } : {}),
				credit: MEDIA_LIMITS.initialCredit,
			});
		});
	}

	/** The connection went away: fail everything in flight. */
	close(): void {
		this.closed = true;
		for (const id of [...this.streams.keys()]) this.finish(id, "unavailable");
	}

	private arm(id: number, s: ClientStream, ms: number): void {
		this.timers.clearTimeout(s.timer);
		s.timer = this.timers.setTimeout(() => this.abort(id, "timeout"), ms);
	}

	/**
	 * The idle timeout runs only while the plugin owes data (it holds unused credit). When the
	 * consumer stops reading, for example a paused video, the stream waits without a timeout.
	 */
	private idle(id: number, s: ClientStream): void {
		this.timers.clearTimeout(s.timer);
		s.timer =
			s.owed > 0
				? this.timers.setTimeout(
						() => this.abort(id, "timeout"),
						MEDIA_LIMITS.idleTimeoutMs,
					)
				: null;
	}

	private abort(id: number, code: MediaErrorCode): void {
		if (!this.streams.has(id)) return;
		this.channel.post({ id, type: "cancel" });
		this.finish(id, code);
	}

	private finish(id: number, error: MediaErrorCode | null): void {
		const s = this.streams.get(id);
		if (!s) return;
		this.streams.delete(id);
		this.timers.clearTimeout(s.timer);
		if (!s.headDone) {
			s.headDone = true;
			s.resolveHead({ ok: false, code: error ?? "invalid-response" });
		}
		s.done = true;
		s.error = error;
		s.wake?.();
	}

	private receive(raw: unknown): void {
		const f = raw as MediaFrame;
		if (!f || typeof f !== "object" || typeof f.id !== "number") return;
		const s = this.streams.get(f.id);
		if (!s) return;
		switch (f.type) {
			case "head": {
				if (s.headDone || !isMediaContentType(f.contentType))
					return this.abort(f.id, "invalid-response");
				// A text track is sized, whole and small (ADR-019).
				if (
					f.contentType === TEXT_TRACK_TYPE &&
					(f.unbounded ||
						f.range !== undefined ||
						s.ranged ||
						f.size === undefined ||
						f.size > MAX_TEXT_TRACK_BYTES)
				)
					return this.abort(
						f.id,
						(f.size ?? 0) > MAX_TEXT_TRACK_BYTES
							? "too-large"
							: "invalid-response",
					);
				if (f.unbounded) {
					if (
						!this.allowUnbounded() ||
						!isStreamable(f.contentType) ||
						f.size !== undefined ||
						f.range !== undefined
					)
						return this.abort(f.id, "invalid-response");
					const open = [...this.streams.values()].filter(
						(x) => x.unbounded,
					).length;
					if (open >= MAX_UNBOUNDED_PER_INSTANCE)
						return this.abort(f.id, "busy");
					s.unbounded = true;
				} else if (!s.ranged && (f.size ?? 0) > MEDIA_LIMITS.maxUnrangedBytes)
					return this.abort(f.id, "too-large");
				if (f.contentType === TEXT_TRACK_TYPE) s.text = true;
				s.headDone = true;
				this.idle(f.id, s);
				s.resolveHead({
					ok: true,
					head: {
						contentType: f.contentType,
						...(f.size !== undefined ? { size: f.size } : {}),
						...(f.range ? { range: f.range } : {}),
						...(f.maxAge !== undefined ? { maxAge: f.maxAge } : {}),
						...(s.unbounded ? { unbounded: true as const } : {}),
					},
					body: this.body(f.id, s),
				});
				return;
			}
			case "chunk": {
				if (
					!s.headDone ||
					!(f.data instanceof Uint8Array) ||
					f.data.byteLength > MEDIA_LIMITS.maxChunkBytes
				)
					return this.abort(f.id, "invalid-response");
				s.received += f.data.byteLength;
				if (
					!s.ranged &&
					!s.unbounded &&
					s.received > MEDIA_LIMITS.maxUnrangedBytes
				)
					return this.abort(f.id, "too-large");
				if (s.text && s.received > MAX_TEXT_TRACK_BYTES)
					return this.abort(f.id, "too-large");
				// More chunks than the credit granted breaks flow control.
				if (s.owed <= 0) return this.abort(f.id, "invalid-response");
				s.owed--;
				this.idle(f.id, s);
				s.chunks.push(f.data);
				s.wake?.();
				return;
			}
			case "end":
				return this.finish(f.id, null);
			case "error":
				return this.finish(f.id, f.code);
			default:
				// Frames only a consumer sends: ignored.
				return;
		}
	}

	private body(id: number, s: ClientStream) {
		const channel = this.channel;
		const cancel = () => {
			if (this.streams.has(id)) {
				channel.post({ id, type: "cancel" });
				this.finish(id, "cancelled");
			}
		};
		const iterator: AsyncIterator<Uint8Array> = {
			next: async () => {
				for (;;) {
					const chunk = s.chunks.shift();
					if (chunk) {
						if (!s.done) {
							channel.post({ id, type: "credit", n: 1 });
							s.owed++;
							// Restart the idle timeout only if it is not already running.
							if (s.timer === null) this.idle(id, s);
						}
						return { done: false, value: chunk };
					}
					if (s.done) {
						if (s.error && s.error !== "cancelled")
							throw new Error(`Media stream failed: ${s.error}`);
						return { done: true, value: undefined };
					}
					await new Promise<void>((r) => (s.wake = r));
					s.wake = null;
				}
			},
			return: async () => {
				cancel();
				return { done: true, value: undefined };
			},
		};
		return { [Symbol.asyncIterator]: () => iterator, cancel };
	}
}

/** Parse a single-range `Range` header (`bytes=0-`, `bytes=100-199`). Others give undefined. */
export function parseRangeHeader(
	value: string | null | undefined,
): ByteRange | undefined {
	const m = value?.trim().match(/^bytes=(\d+)-(\d*)$/);
	if (!m) return undefined;
	const start = Number(m[1]);
	const end = m[2] ? Number(m[2]) : undefined;
	if (!Number.isSafeInteger(start) || (end !== undefined && end < start))
		return undefined;
	return end === undefined ? { start } : { start, end };
}
