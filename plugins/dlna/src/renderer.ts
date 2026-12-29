/**
 * The MediaRenderer's state and its UPnP actions (DLNA plugin document "Integration", "Data
 * flow"). Sender actions become `cast.*` calls to the core; the core's `cast.status` becomes the
 * transport state senders read and receive as GENA `LastChange` events. Media is served to the
 * renderer only through the media path, proxied from the sender's URL; the renderer never sees it.
 */
import { randomBytes } from "node:crypto";
import {
	isMediaContentType,
	type CastLoad,
	type CastMediaClass,
	type CastStatus,
	type CastTransport,
	type CastVideoMode,
	type CastVolume,
	type MediaContentType,
	type MediaRequest,
	type MediaResult,
} from "@skyhold/sdk";
import { parseDidl, type DidlItem } from "./didl";
import { describeUrl, FetchRefused, type Fetcher } from "./fetcher";
import type { Senders, Standing } from "./senders";
import { UpnpError } from "./soap";
import {
	AV_TRANSPORT,
	CONNECTION_MANAGER,
	formatTime,
	parseTime,
	RENDERING_CONTROL,
	SINK_PROTOCOL_INFO,
	SINK_TYPES,
	type ServiceDef,
} from "./upnp";
import { escapeXml } from "./xml";

interface Item {
	uri: string;
	metadata: string;
	ref: string;
	artworkRef?: string;
	contentType: MediaContentType;
	mediaClass: CastMediaClass;
	size?: number;
	ranges: boolean;
	didl: DidlItem;
}

/**
 * Whether the hub can seek in an item: only one it relays with ranges, which needs the
 * source to answer ranges and give its size, and not an image.
 */
const seekable = (item: Item): boolean =>
	item.ranges && item.size !== undefined && item.mediaClass !== "image";

interface Source {
	url: string;
	contentType: MediaContentType;
	size?: number;
	ranges: boolean;
}

export interface RendererDeps {
	fetcher: Fetcher;
	cast: {
		load(load: CastLoad): void;
		transport(t: CastTransport): void;
		volume(v: CastVolume): void;
		queued(next: boolean): void;
	};
	videoCasts?: CastVideoMode;
	/** Who may play when the hub asks first (D1); without it, every sender may. */
	senders?: Pick<Senders, "standing" | "active" | "ended" | "ask">;
	log(
		level: "info" | "warn",
		message: string,
		data?: Record<string, unknown>,
	): void;
	/** A service's evented state changed: send GENA events. */
	onChange(service: ServiceDef["id"]): void;
}

const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const MAX_SOURCES = 64;
const newRef = () => `c-${randomBytes(9).toString("base64url")}`;

const mediaClassOf = (didl: DidlItem, contentType: string): CastMediaClass =>
	didl.mediaClass ??
	(contentType.startsWith("video/")
		? "video"
		: contentType.startsWith("image/")
			? "image"
			: "audio");

/** Actions that change what the hub plays: only for a sender that may. */
const CONTROLS = new Set([
	"AVTransport.SetNextAVTransportURI",
	"AVTransport.Pause",
	"AVTransport.Stop",
	"AVTransport.Seek",
	"AVTransport.Next",
	"RenderingControl.SetVolume",
	"RenderingControl.SetMute",
	"RenderingControl.SelectPreset",
]);

type Reply = Record<string, string | number | boolean>;

/** One action's arguments, and who sent it (User-Agent or address) from where. */
interface Call {
	args: Record<string, string>;
	sender: string;
	address: string;
}

const SERVICES: Record<ServiceDef["id"], ServiceDef> = {
	AVTransport: AV_TRANSPORT,
	RenderingControl: RENDERING_CONTROL,
	ConnectionManager: CONNECTION_MANAGER,
};

/** The renderer has one audio channel. */
function masterChannel(args: Record<string, string>): void {
	if ((args.Channel ?? "Master") !== "Master")
		throw new UpnpError(402, "Invalid Args");
}

/** A new sender's item, kept out of the hub's session until someone allows the sender. */
interface Held {
	item: Item;
	address: string;
	sender: string;
	state: "ready" | "asking" | "refused";
}

export class Renderer {
	private held: Held | null = null;
	private senderAddress = "";
	private current: Item | null = null;
	private next: Item | null = null;
	private status: CastStatus = {
		state: "stopped",
		positionSec: 0,
		volume: 50,
		muted: false,
	};
	private sender = "";
	/** Media refs the plugin serves, newest last. */
	private readonly sources = new Map<string, Source>();

	constructor(private readonly d: RendererDeps) {
		this.status.volume = 50;
	}

	/** The core's view of the session. */
	setStatus(status: CastStatus): void {
		this.status = status;
		if (status.state !== "stopped" && this.senderAddress)
			this.d.senders?.active(this.senderAddress);
		this.d.onChange("AVTransport");
		this.d.onChange("RenderingControl");
		// The item ended by itself, rather than being stopped, and the sender queued another: play it
		// (SetNextAVTransportURI).
		if (status.ended) this.advance();
	}

	private remember(source: Source): string {
		const ref = newRef();
		this.sources.set(ref, source);
		while (this.sources.size > MAX_SOURCES)
			this.sources.delete(this.sources.keys().next().value as string);
		return ref;
	}

	private async prepare(uri: string, metadata: string): Promise<Item> {
		const didl = parseDidl(metadata);
		let probe;
		try {
			probe = await this.d.fetcher.probe(uri);
		} catch (error) {
			this.d.log("warn", "A sender's media could not be opened", {
				url: describeUrl(uri),
				reason: error instanceof FetchRefused ? error.message : "unreachable",
			});
			throw new UpnpError(716, "Resource not found");
		}
		const type = (probe.contentType || didl.contentType || "").toLowerCase();
		if (
			!(SINK_TYPES as readonly string[]).includes(type) ||
			!isMediaContentType(normalType(type))
		)
			throw new UpnpError(714, "Illegal MIME-type");
		const contentType = normalType(type) as MediaContentType;
		const item: Item = {
			uri,
			metadata,
			contentType,
			mediaClass: mediaClassOf(didl, contentType),
			ranges: probe.ranges,
			didl,
			ref: "",
			...(probe.size !== undefined ? { size: probe.size } : {}),
		};
		item.ref = this.remember({
			url: uri,
			contentType,
			ranges: probe.ranges,
			...(probe.size !== undefined ? { size: probe.size } : {}),
		});
		if (didl.artworkUrl) {
			try {
				const art = await this.d.fetcher.probe(didl.artworkUrl);
				if (
					art.contentType.startsWith("image/") &&
					isMediaContentType(art.contentType)
				)
					item.artworkRef = this.remember({
						url: didl.artworkUrl,
						contentType: art.contentType,
						ranges: false,
						...(art.size !== undefined ? { size: art.size } : {}),
					});
			} catch {
				// Artwork is optional.
			}
		}
		return item;
	}

	private loadIntoCore(item: Item): void {
		this.d.cast.load({
			ref: item.ref,
			mediaClass: item.mediaClass,
			...(this.d.videoCasts ? { videoCasts: this.d.videoCasts } : {}),
			sender: this.sender || "A device on the network",
			...(item.didl.title ? { title: item.didl.title } : {}),
			...(item.didl.artists ? { artists: item.didl.artists } : {}),
			...(item.didl.album ? { album: item.didl.album } : {}),
			...(item.didl.durationSec ? { durationSec: item.didl.durationSec } : {}),
			...(item.artworkRef ? { artworkRef: item.artworkRef } : {}),
		});
	}

	/** Play the item the sender queued next: at the end of this one, or when asked to go on. */
	advance(): void {
		const n = this.next;
		if (!n) return;
		this.current = n;
		this.next = null;
		this.loadIntoCore(n);
		this.d.cast.transport({ action: "play" });
		this.d.onChange("AVTransport");
	}

	private transportState(): string {
		if (!this.current) return "NO_MEDIA_PRESENT";
		switch (this.status.state) {
			case "playing":
				return "PLAYING";
			case "paused":
				return "PAUSED_PLAYBACK";
			case "transitioning":
				return "TRANSITIONING";
			default:
				return "STOPPED";
		}
	}

	private transportActions(): string {
		if (!this.current) return "";
		return [
			"Play",
			"Pause",
			"Stop",
			...(seekable(this.current) ? ["Seek"] : []),
			...(this.next ? ["Next"] : []),
		].join(",");
	}

	/** Make an item the hub's cast. */
	private take(item: Item, sender: string, address: string): void {
		if (this.senderAddress && this.senderAddress !== address)
			this.d.senders?.ended(this.senderAddress);
		this.sender = sender;
		this.senderAddress = address;
		this.current = item;
		this.next = null;
		this.d.senders?.active(address);
		this.loadIntoCore(item);
		this.d.log("info", "Cast set", {
			url: describeUrl(item.uri),
			sender,
			mediaClass: item.mediaClass,
		});
		this.d.onChange("AVTransport");
	}

	/** A held sender pressed Play: ask at the panel, and play only if someone allows it. */
	private async askFor(held: Held): Promise<void> {
		held.state = "asking";
		const allowed = await this.d.senders!.ask(held.address, held.sender);
		// It set another item, or another new sender came, while the question was open.
		if (this.held?.address !== held.address) return;
		const item = this.held.item;
		if (!allowed) {
			this.held.state = "refused";
			return;
		}
		this.held = null;
		this.take(item, held.sender, held.address);
		this.d.cast.transport({ action: "play" });
	}

	/** Run one action. `sender` names who is casting (User-Agent or address). */
	async handle(
		service: ServiceDef["id"],
		action: string,
		args: Record<string, string>,
		sender: string,
		address = sender,
	): Promise<Reply> {
		const name = `${service}.${action}`;
		const run = Object.hasOwn(SERVICES[service].actions, action)
			? this.actions[name]
			: undefined;
		if (!run) throw new UpnpError(401, "Invalid Action");
		if ("InstanceID" in args && args.InstanceID?.trim() !== "0")
			throw new UpnpError(718, "Invalid InstanceID");
		const call: Call = { args, sender, address };
		const standing = this.d.senders?.standing(address) ?? "allowed";
		if (standing !== "allowed") {
			const answer = await this.fromNewSender(name, call, standing);
			if (answer) return answer;
		}
		return run(call);
	}

	/**
	 * An action from a sender that may not play yet (D1). Its item is held out of the hub's
	 * session until someone at the panel allows it, and it may not control the session. Null when
	 * the action runs as for any sender.
	 */
	private async fromNewSender(
		name: string,
		{ args, sender, address }: Call,
		standing: Exclude<Standing, "allowed">,
	): Promise<Reply | null> {
		const held = this.held?.address === address ? this.held : null;
		if (name === "AVTransport.Stop" && held) {
			this.held = null;
			return {};
		}
		if (CONTROLS.has(name))
			throw new UpnpError(701, "Transition not available");
		if (name === "AVTransport.SetAVTransportURI") {
			// Refused before anything is fetched for it.
			if (standing !== "unknown")
				throw new UpnpError(701, "Transition not available");
			// Someone else's question is open.
			if (this.held?.state === "asking" && !held)
				throw new UpnpError(701, "Transition not available");
			const uri = (args.CurrentURI ?? "").trim();
			if (!uri) {
				if (held) this.held = null;
				return {};
			}
			const item = await this.prepare(uri, args.CurrentURIMetaData ?? "");
			const before = this.held?.address === address ? this.held : null;
			this.held = {
				item,
				address,
				sender,
				state: before?.state === "asking" ? "asking" : "ready",
			};
			return {};
		}
		if (name === "AVTransport.Play") {
			if (!held) throw new UpnpError(701, "Transition not available");
			if (held.state !== "asking") {
				if (standing !== "unknown")
					throw new UpnpError(701, "Transition not available");
				void this.askFor(held);
			}
			return {};
		}
		// What the new sender sees of its own item; nobody else's view changes.
		if (name === "AVTransport.GetTransportInfo" && held)
			return {
				CurrentTransportState:
					held.state === "asking" ? "TRANSITIONING" : "STOPPED",
				CurrentTransportStatus:
					held.state === "refused" ? "ERROR_OCCURRED" : "OK",
				CurrentSpeed: "1",
			};
		return null;
	}

	/** Every action the services declare, by `Service.Action`. */
	private readonly actions: Record<
		string,
		(call: Call) => Reply | Promise<Reply>
	> = {
		"AVTransport.SetAVTransportURI": async ({ args, sender, address }) => {
			const uri = (args.CurrentURI ?? "").trim();
			if (!uri) {
				this.current = null;
				this.d.cast.transport({ action: "stop" });
				this.d.onChange("AVTransport");
				return {};
			}
			const item = await this.prepare(uri, args.CurrentURIMetaData ?? "");
			this.take(item, sender, address);
			return {};
		},
		"AVTransport.SetNextAVTransportURI": async ({ args }) => {
			const uri = (args.NextURI ?? "").trim();
			this.next = uri
				? await this.prepare(uri, args.NextURIMetaData ?? "")
				: null;
			this.d.cast.queued(this.next !== null);
			this.d.onChange("AVTransport");
			return {};
		},
		"AVTransport.Play": () => {
			if (!this.current) throw new UpnpError(701, "Transition not available");
			this.d.cast.transport({ action: "play" });
			return {};
		},
		"AVTransport.Pause": () => {
			if (!this.current) throw new UpnpError(701, "Transition not available");
			this.d.cast.transport({ action: "pause" });
			return {};
		},
		"AVTransport.Stop": ({ address }) => {
			if (this.current) this.d.cast.transport({ action: "stop" });
			this.d.senders?.ended(address);
			return {};
		},
		"AVTransport.Seek": ({ args }) => {
			const unit = args.Unit;
			if (unit !== "REL_TIME" && unit !== "ABS_TIME")
				throw new UpnpError(710, "Seek mode not supported");
			const seconds = parseTime(args.Target ?? "");
			if (seconds === undefined)
				throw new UpnpError(711, "Illegal seek target");
			if (!this.current) throw new UpnpError(701, "Transition not available");
			// A live stream, or a source without ranges, is relayed unbounded (`media`).
			if (!seekable(this.current))
				throw new UpnpError(710, "Seek mode not supported");
			this.d.cast.transport({ action: "seek", seconds });
			return {};
		},
		"AVTransport.Next": () => {
			if (!this.next) throw new UpnpError(701, "Transition not available");
			this.advance();
			return {};
		},
		"AVTransport.Previous": () => {
			throw new UpnpError(701, "Transition not available");
		},
		"AVTransport.GetTransportInfo": () => ({
			CurrentTransportState: this.transportState(),
			CurrentTransportStatus: this.status.error ? "ERROR_OCCURRED" : "OK",
			CurrentSpeed: "1",
		}),
		"AVTransport.GetPositionInfo": () => {
			const s = this.status;
			return {
				Track: this.current ? 1 : 0,
				TrackDuration: formatTime(
					s.durationSec ?? this.current?.didl.durationSec,
				),
				TrackMetaData: this.current?.metadata || "NOT_IMPLEMENTED",
				TrackURI: this.current?.uri ?? "",
				RelTime: formatTime(s.positionSec),
				AbsTime: formatTime(s.positionSec),
				RelCount: 2147483647,
				AbsCount: 2147483647,
			};
		},
		"AVTransport.GetMediaInfo": () => ({
			NrTracks: this.current ? 1 : 0,
			MediaDuration: formatTime(
				this.status.durationSec ?? this.current?.didl.durationSec,
			),
			CurrentURI: this.current?.uri ?? "",
			CurrentURIMetaData: this.current?.metadata ?? "",
			NextURI: this.next?.uri ?? "",
			NextURIMetaData: this.next?.metadata ?? "",
			PlayMedium: this.current ? "NETWORK" : "NONE",
			RecordMedium: "NOT_IMPLEMENTED",
			WriteStatus: "NOT_IMPLEMENTED",
		}),
		"AVTransport.GetDeviceCapabilities": () => ({
			PlayMedia: "NETWORK",
			RecMedia: "NOT_IMPLEMENTED",
			RecQualityModes: "NOT_IMPLEMENTED",
		}),
		"AVTransport.GetTransportSettings": () => ({
			PlayMode: "NORMAL",
			RecQualityMode: "NOT_IMPLEMENTED",
		}),
		"AVTransport.GetCurrentTransportActions": () => ({
			Actions: this.transportActions(),
		}),
		"RenderingControl.ListPresets": () => ({
			CurrentPresetNameList: "FactoryDefaults",
		}),
		"RenderingControl.SelectPreset": ({ args }) => {
			if (args.PresetName !== "FactoryDefaults")
				throw new UpnpError(701, "Invalid preset name");
			// The level is the hub's Media volume (ADR-036), which a preset leaves alone.
			this.d.cast.volume({ muted: false });
			return {};
		},
		"RenderingControl.GetVolume": ({ args }) => {
			masterChannel(args);
			return { CurrentVolume: this.status.volume };
		},
		"RenderingControl.SetVolume": ({ args }) => {
			masterChannel(args);
			const level = Number(args.DesiredVolume);
			if (!Number.isInteger(level) || level < 0 || level > 100)
				throw new UpnpError(402, "Invalid Args");
			// D3: it sets the hub's Media volume, which the core holds to the cast cap (ADR-036).
			this.d.cast.volume({ level });
			return {};
		},
		"RenderingControl.GetMute": ({ args }) => {
			masterChannel(args);
			return { CurrentMute: this.status.muted };
		},
		"RenderingControl.SetMute": ({ args }) => {
			masterChannel(args);
			const v = (args.DesiredMute ?? "").trim().toLowerCase();
			this.d.cast.volume({ muted: v === "1" || v === "true" || v === "yes" });
			return {};
		},
		"ConnectionManager.GetProtocolInfo": () => ({
			Source: "",
			Sink: SINK_PROTOCOL_INFO,
		}),
		"ConnectionManager.GetCurrentConnectionIDs": () => ({ ConnectionIDs: "0" }),
		"ConnectionManager.GetCurrentConnectionInfo": ({ args }) => {
			if ((args.ConnectionID ?? "").trim() !== "0")
				throw new UpnpError(706, "Invalid connection reference");
			return {
				RcsID: 0,
				AVTransportID: 0,
				ProtocolInfo: this.current
					? `http-get:*:${this.current.contentType}:*`
					: "",
				PeerConnectionManager: "",
				PeerConnectionID: -1,
				Direction: "Input",
				Status: "OK",
			};
		},
	};

	/** The evented variables of a service, as GENA property values. */
	events(service: ServiceDef["id"]): Record<string, string> {
		const s = this.status;
		if (service === "ConnectionManager")
			return {
				SourceProtocolInfo: "",
				SinkProtocolInfo: SINK_PROTOCOL_INFO,
				CurrentConnectionIDs: "0",
			};
		const vars: Record<string, string> =
			service === "AVTransport"
				? {
						TransportState: this.transportState(),
						TransportStatus: s.error ? "ERROR_OCCURRED" : "OK",
						CurrentTransportActions: this.transportActions(),
						AVTransportURI: this.current?.uri ?? "",
						AVTransportURIMetaData: this.current?.metadata ?? "",
						CurrentTrackURI: this.current?.uri ?? "",
						CurrentTrackMetaData: this.current?.metadata ?? "",
						NextAVTransportURI: this.next?.uri ?? "",
						NumberOfTracks: this.current ? "1" : "0",
						CurrentTrackDuration: formatTime(
							s.durationSec ?? this.current?.didl.durationSec,
						),
						CurrentMediaDuration: formatTime(
							s.durationSec ?? this.current?.didl.durationSec,
						),
						TransportPlaySpeed: "1",
						PlaybackStorageMedium: this.current ? "NETWORK" : "NONE",
					}
				: {
						Volume: String(s.volume),
						Mute: s.muted ? "1" : "0",
						PresetNameList: "FactoryDefaults",
					};
		const ns =
			service === "AVTransport"
				? "urn:schemas-upnp-org:metadata-1-0/AVT/"
				: "urn:schemas-upnp-org:metadata-1-0/RCS/";
		const inner = Object.entries(vars)
			.map(([k, v]) =>
				service === "RenderingControl" && (k === "Volume" || k === "Mute")
					? `<${k} channel="Master" val="${escapeXml(v)}"/>`
					: `<${k} val="${escapeXml(v)}"/>`,
			)
			.join("");
		return {
			LastChange: `<Event xmlns="${ns}"><InstanceID val="0">${inner}</InstanceID></Event>`,
		};
	}

	/** Serve a media ref by proxying the sender's URL (ADR-019). */
	async media(request: MediaRequest): Promise<MediaResult | null> {
		const source = this.sources.get(request.ref);
		if (!source) return null;
		const streamable = !source.contentType.startsWith("image/");
		// Without ranges or a size, an audio or video source is relayed as an unbounded stream.
		const unbounded =
			streamable && (!source.ranges || source.size === undefined);
		const res = await this.d.fetcher.open(
			source.url,
			request.method,
			!unbounded && request.range ? request.range : undefined,
		);
		if (!streamable) {
			const chunks: Uint8Array[] = [];
			let n = 0;
			for await (const c of res.body as AsyncIterable<Uint8Array>) {
				n += c.byteLength;
				if (n > MAX_IMAGE_BYTES) {
					res.body.destroy();
					throw new Error("picture too large");
				}
				chunks.push(c);
			}
			return {
				contentType: source.contentType,
				body: new Uint8Array(Buffer.concat(chunks)),
				maxAge: 0,
			};
		}
		const body = (async function* () {
			for await (const c of res.body as AsyncIterable<Buffer>)
				yield new Uint8Array(c);
		})();
		if (unbounded)
			return { contentType: source.contentType, unbounded: true, body };
		return {
			contentType: source.contentType,
			body,
			maxAge: 0,
			...(source.size !== undefined ? { size: source.size } : {}),
			...(res.range ? { range: res.range } : {}),
		};
	}
}

/** The media path's names for the formats senders announce. */
function normalType(t: string): string {
	return t === "audio/x-flac"
		? "audio/flac"
		: t === "audio/x-wav"
			? "audio/wav"
			: t;
}
