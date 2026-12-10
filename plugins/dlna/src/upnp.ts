/**
 * UPnP AV MediaRenderer:1 descriptions (DLNA plugin document "Integration", D5): the device
 * description and the three service descriptions (SCPD), generated from one table so the actions
 * the plugin answers and the ones it describes cannot drift.
 */
import { escapeXml } from "./xml";

export const DEVICE_TYPE = "urn:schemas-upnp-org:device:MediaRenderer:1";

interface Arg {
	name: string;
	dir: "in" | "out";
	variable: string;
}
interface Variable {
	name: string;
	type: "string" | "ui4" | "i4" | "ui2" | "boolean";
	events?: boolean;
	allowed?: string[];
	range?: { min: number; max: number; step?: number };
}
export interface ServiceDef {
	/** Short id used in paths: `/AVTransport/control`. */
	id: "AVTransport" | "RenderingControl" | "ConnectionManager";
	type: string;
	serviceId: string;
	actions: Record<string, Arg[]>;
	variables: Variable[];
}

const inArg = (name: string, variable: string): Arg => ({
	name,
	dir: "in",
	variable,
});
const outArg = (name: string, variable: string): Arg => ({
	name,
	dir: "out",
	variable,
});
const instance = inArg("InstanceID", "A_ARG_TYPE_InstanceID");

export const AV_TRANSPORT: ServiceDef = {
	id: "AVTransport",
	type: "urn:schemas-upnp-org:service:AVTransport:1",
	serviceId: "urn:upnp-org:serviceId:AVTransport",
	actions: {
		SetAVTransportURI: [
			instance,
			inArg("CurrentURI", "AVTransportURI"),
			inArg("CurrentURIMetaData", "AVTransportURIMetaData"),
		],
		SetNextAVTransportURI: [
			instance,
			inArg("NextURI", "NextAVTransportURI"),
			inArg("NextURIMetaData", "NextAVTransportURIMetaData"),
		],
		GetMediaInfo: [
			instance,
			outArg("NrTracks", "NumberOfTracks"),
			outArg("MediaDuration", "CurrentMediaDuration"),
			outArg("CurrentURI", "AVTransportURI"),
			outArg("CurrentURIMetaData", "AVTransportURIMetaData"),
			outArg("NextURI", "NextAVTransportURI"),
			outArg("NextURIMetaData", "NextAVTransportURIMetaData"),
			outArg("PlayMedium", "PlaybackStorageMedium"),
			outArg("RecordMedium", "RecordStorageMedium"),
			outArg("WriteStatus", "RecordMediumWriteStatus"),
		],
		GetTransportInfo: [
			instance,
			outArg("CurrentTransportState", "TransportState"),
			outArg("CurrentTransportStatus", "TransportStatus"),
			outArg("CurrentSpeed", "TransportPlaySpeed"),
		],
		GetPositionInfo: [
			instance,
			outArg("Track", "CurrentTrack"),
			outArg("TrackDuration", "CurrentTrackDuration"),
			outArg("TrackMetaData", "CurrentTrackMetaData"),
			outArg("TrackURI", "CurrentTrackURI"),
			outArg("RelTime", "RelativeTimePosition"),
			outArg("AbsTime", "AbsoluteTimePosition"),
			outArg("RelCount", "RelativeCounterPosition"),
			outArg("AbsCount", "AbsoluteCounterPosition"),
		],
		GetDeviceCapabilities: [
			instance,
			outArg("PlayMedia", "PossiblePlaybackStorageMedia"),
			outArg("RecMedia", "PossibleRecordStorageMedia"),
			outArg("RecQualityModes", "PossibleRecordQualityModes"),
		],
		GetTransportSettings: [
			instance,
			outArg("PlayMode", "CurrentPlayMode"),
			outArg("RecQualityMode", "CurrentRecordQualityMode"),
		],
		Stop: [instance],
		Play: [instance, inArg("Speed", "TransportPlaySpeed")],
		Pause: [instance],
		Seek: [
			instance,
			inArg("Unit", "A_ARG_TYPE_SeekMode"),
			inArg("Target", "A_ARG_TYPE_SeekTarget"),
		],
		Next: [instance],
		Previous: [instance],
		GetCurrentTransportActions: [
			instance,
			outArg("Actions", "CurrentTransportActions"),
		],
	},
	variables: [
		{
			name: "TransportState",
			type: "string",
			allowed: [
				"STOPPED",
				"PLAYING",
				"PAUSED_PLAYBACK",
				"TRANSITIONING",
				"NO_MEDIA_PRESENT",
			],
		},
		{
			name: "TransportStatus",
			type: "string",
			allowed: ["OK", "ERROR_OCCURRED"],
		},
		{
			name: "PlaybackStorageMedium",
			type: "string",
			allowed: ["NONE", "NETWORK"],
		},
		{
			name: "RecordStorageMedium",
			type: "string",
			allowed: ["NOT_IMPLEMENTED"],
		},
		{ name: "PossiblePlaybackStorageMedia", type: "string" },
		{ name: "PossibleRecordStorageMedia", type: "string" },
		{ name: "CurrentPlayMode", type: "string", allowed: ["NORMAL"] },
		{ name: "TransportPlaySpeed", type: "string", allowed: ["1"] },
		{
			name: "RecordMediumWriteStatus",
			type: "string",
			allowed: ["NOT_IMPLEMENTED"],
		},
		{
			name: "CurrentRecordQualityMode",
			type: "string",
			allowed: ["NOT_IMPLEMENTED"],
		},
		{ name: "PossibleRecordQualityModes", type: "string" },
		{ name: "NumberOfTracks", type: "ui4", range: { min: 0, max: 1 } },
		{ name: "CurrentTrack", type: "ui4", range: { min: 0, max: 1, step: 1 } },
		{ name: "CurrentTrackDuration", type: "string" },
		{ name: "CurrentMediaDuration", type: "string" },
		{ name: "CurrentTrackMetaData", type: "string" },
		{ name: "CurrentTrackURI", type: "string" },
		{ name: "AVTransportURI", type: "string" },
		{ name: "AVTransportURIMetaData", type: "string" },
		{ name: "NextAVTransportURI", type: "string" },
		{ name: "NextAVTransportURIMetaData", type: "string" },
		{ name: "RelativeTimePosition", type: "string" },
		{ name: "AbsoluteTimePosition", type: "string" },
		{ name: "RelativeCounterPosition", type: "i4" },
		{ name: "AbsoluteCounterPosition", type: "i4" },
		{ name: "CurrentTransportActions", type: "string" },
		{ name: "LastChange", type: "string", events: true },
		{
			name: "A_ARG_TYPE_SeekMode",
			type: "string",
			allowed: ["REL_TIME", "ABS_TIME", "TRACK_NR"],
		},
		{ name: "A_ARG_TYPE_SeekTarget", type: "string" },
		{ name: "A_ARG_TYPE_InstanceID", type: "ui4" },
	],
};

export const RENDERING_CONTROL: ServiceDef = {
	id: "RenderingControl",
	type: "urn:schemas-upnp-org:service:RenderingControl:1",
	serviceId: "urn:upnp-org:serviceId:RenderingControl",
	actions: {
		ListPresets: [instance, outArg("CurrentPresetNameList", "PresetNameList")],
		SelectPreset: [instance, inArg("PresetName", "A_ARG_TYPE_PresetName")],
		GetMute: [
			instance,
			inArg("Channel", "A_ARG_TYPE_Channel"),
			outArg("CurrentMute", "Mute"),
		],
		SetMute: [
			instance,
			inArg("Channel", "A_ARG_TYPE_Channel"),
			inArg("DesiredMute", "Mute"),
		],
		GetVolume: [
			instance,
			inArg("Channel", "A_ARG_TYPE_Channel"),
			outArg("CurrentVolume", "Volume"),
		],
		SetVolume: [
			instance,
			inArg("Channel", "A_ARG_TYPE_Channel"),
			inArg("DesiredVolume", "Volume"),
		],
	},
	variables: [
		{ name: "PresetNameList", type: "string" },
		{ name: "LastChange", type: "string", events: true },
		{ name: "Mute", type: "boolean" },
		{ name: "Volume", type: "ui2", range: { min: 0, max: 100, step: 1 } },
		{ name: "A_ARG_TYPE_Channel", type: "string", allowed: ["Master"] },
		{ name: "A_ARG_TYPE_InstanceID", type: "ui4" },
		{
			name: "A_ARG_TYPE_PresetName",
			type: "string",
			allowed: ["FactoryDefaults"],
		},
	],
};

export const CONNECTION_MANAGER: ServiceDef = {
	id: "ConnectionManager",
	type: "urn:schemas-upnp-org:service:ConnectionManager:1",
	serviceId: "urn:upnp-org:serviceId:ConnectionManager",
	actions: {
		GetProtocolInfo: [
			outArg("Source", "SourceProtocolInfo"),
			outArg("Sink", "SinkProtocolInfo"),
		],
		GetCurrentConnectionIDs: [outArg("ConnectionIDs", "CurrentConnectionIDs")],
		GetCurrentConnectionInfo: [
			inArg("ConnectionID", "A_ARG_TYPE_ConnectionID"),
			outArg("RcsID", "A_ARG_TYPE_RcsID"),
			outArg("AVTransportID", "A_ARG_TYPE_AVTransportID"),
			outArg("ProtocolInfo", "A_ARG_TYPE_ProtocolInfo"),
			outArg("PeerConnectionManager", "A_ARG_TYPE_ConnectionManager"),
			outArg("PeerConnectionID", "A_ARG_TYPE_ConnectionID"),
			outArg("Direction", "A_ARG_TYPE_Direction"),
			outArg("Status", "A_ARG_TYPE_ConnectionStatus"),
		],
	},
	variables: [
		{ name: "SourceProtocolInfo", type: "string", events: true },
		{ name: "SinkProtocolInfo", type: "string", events: true },
		{ name: "CurrentConnectionIDs", type: "string", events: true },
		{
			name: "A_ARG_TYPE_ConnectionStatus",
			type: "string",
			allowed: [
				"OK",
				"ContentFormatMismatch",
				"InsufficientBandwidth",
				"UnreliableChannel",
				"Unknown",
			],
		},
		{ name: "A_ARG_TYPE_ConnectionManager", type: "string" },
		{
			name: "A_ARG_TYPE_Direction",
			type: "string",
			allowed: ["Input", "Output"],
		},
		{ name: "A_ARG_TYPE_ProtocolInfo", type: "string" },
		{ name: "A_ARG_TYPE_ConnectionID", type: "i4" },
		{ name: "A_ARG_TYPE_AVTransportID", type: "i4" },
		{ name: "A_ARG_TYPE_RcsID", type: "i4" },
	],
};

export const SERVICES = [
	AV_TRANSPORT,
	RENDERING_CONTROL,
	CONNECTION_MANAGER,
] as const;

/** Formats the renderer plays (D4); confirmed in spike S7. */
export const SINK_TYPES = [
	"audio/mpeg",
	"audio/flac",
	"audio/x-flac",
	"audio/mp4",
	"audio/aac",
	"audio/ogg",
	"audio/wav",
	"audio/x-wav",
	"video/mp4",
	"video/webm",
	"image/jpeg",
	"image/png",
	"image/webp",
] as const;

export const SINK_PROTOCOL_INFO = SINK_TYPES.map(
	(t) => `http-get:*:${t}:*`,
).join(",");

export function scpd(service: ServiceDef): string {
	const actions = Object.entries(service.actions)
		.map(
			([name, args]) =>
				`<action><name>${name}</name><argumentList>${args
					.map(
						(a) =>
							`<argument><name>${a.name}</name><direction>${a.dir}</direction><relatedStateVariable>${a.variable}</relatedStateVariable></argument>`,
					)
					.join("")}</argumentList></action>`,
		)
		.join("");
	const variables = service.variables
		.map(
			(v) =>
				`<stateVariable sendEvents="${v.events ? "yes" : "no"}"><name>${v.name}</name><dataType>${v.type}</dataType>${
					v.allowed
						? `<allowedValueList>${v.allowed.map((x) => `<allowedValue>${x}</allowedValue>`).join("")}</allowedValueList>`
						: ""
				}${
					v.range
						? `<allowedValueRange><minimum>${v.range.min}</minimum><maximum>${v.range.max}</maximum>${v.range.step ? `<step>${v.range.step}</step>` : ""}</allowedValueRange>`
						: ""
				}</stateVariable>`,
		)
		.join("");
	return `<?xml version="1.0" encoding="utf-8"?>
<scpd xmlns="urn:schemas-upnp-org:service-1-0"><specVersion><major>1</major><minor>0</minor></specVersion><actionList>${actions}</actionList><serviceStateTable>${variables}</serviceStateTable></scpd>`;
}

export function deviceDescription(options: {
	uuid: string;
	friendlyName: string;
}): string {
	const services = SERVICES.map(
		(s) =>
			`<service><serviceType>${s.type}</serviceType><serviceId>${s.serviceId}</serviceId><SCPDURL>/${s.id}.xml</SCPDURL><controlURL>/${s.id}/control</controlURL><eventSubURL>/${s.id}/event</eventSubURL></service>`,
	).join("");
	return `<?xml version="1.0" encoding="utf-8"?>
<root xmlns="urn:schemas-upnp-org:device-1-0" xmlns:dlna="urn:schemas-dlna-org:device-1-0"><specVersion><major>1</major><minor>0</minor></specVersion><device><deviceType>${DEVICE_TYPE}</deviceType><friendlyName>${escapeXml(options.friendlyName)}</friendlyName><manufacturer>Skyhold</manufacturer><manufacturerURL>https://github.com/Chris-McQuiggan/Skyhold</manufacturerURL><modelDescription>Skyhold media renderer</modelDescription><modelName>Skyhold</modelName><modelNumber>1</modelNumber><UDN>uuid:${options.uuid}</UDN><dlna:X_DLNADOC>DMR-1.50</dlna:X_DLNADOC><serviceList>${services}</serviceList></device></root>`;
}

/** `H:MM:SS` for UPnP time values; `0:00:00` for unknown. */
export function formatTime(seconds: number | undefined): string {
	if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0)
		return "0:00:00";
	const s = Math.floor(seconds);
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	return `${h}:${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** Parse `H+:MM:SS[.F+]` (also `MM:SS`); undefined when it is not a time. */
export function parseTime(value: string): number | undefined {
	const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:\.(\d+))?$/.exec(value.trim());
	if (!m) return undefined;
	return (
		Number(m[1] ?? 0) * 3600 +
		Number(m[2]) * 60 +
		Number(m[3]) +
		(m[4] ? Number(`0.${m[4]}`) : 0)
	);
}
