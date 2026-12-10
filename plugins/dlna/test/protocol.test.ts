import { describe, expect, it } from "vitest";
import { fetchAddressAllowed, parseCidr4, senderAllowed } from "../src/access";
import { parseDidl } from "../src/didl";
import { createFetcher, describeUrl, FetchRefused } from "../src/fetcher";
import { parseSoap, soapFault, soapResponse, UpnpError } from "../src/soap";
import { matching, notifyMessage, parseSearch, targets } from "../src/ssdp";
import {
	deviceDescription,
	formatTime,
	parseTime,
	scpd,
	AV_TRANSPORT,
} from "../src/upnp";
import { parseXml, XmlError } from "../src/xml";

// As Home Assistant's dlna_dmr (async_upnp_client) sends it.
const HA_SET_URI = `<?xml version="1.0"?>
<s:Envelope s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/" xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:SetAVTransportURI xmlns:u="urn:schemas-upnp-org:service:AVTransport:1"><InstanceID>0</InstanceID><CurrentURI>http://192.168.1.20:8123/api/tts_proxy/abc.mp3?token=SECRET</CurrentURI><CurrentURIMetaData>&lt;DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/"&gt;&lt;item id="0" parentID="-1" restricted="false"&gt;&lt;dc:title&gt;Dinner is ready &amp;amp; hot&lt;/dc:title&gt;&lt;upnp:artist&gt;Home Assistant&lt;/upnp:artist&gt;&lt;upnp:class&gt;object.item.audioItem.musicTrack&lt;/upnp:class&gt;&lt;res protocolInfo="http-get:*:audio/mpeg:*" duration="0:00:03.500"&gt;http://x/a.mp3&lt;/res&gt;&lt;/item&gt;&lt;/DIDL-Lite&gt;</CurrentURIMetaData></u:SetAVTransportURI></s:Body></s:Envelope>`;

describe("XML", () => {
	it("refuses DOCTYPEs, entities, oversized and deep documents", () => {
		expect(() =>
			parseXml('<!DOCTYPE x [<!ENTITY a "b">]><x>&a;</x>', 1000),
		).toThrow(XmlError);
		expect(() => parseXml("<x>" + "y".repeat(2000) + "</x>", 1000)).toThrow(
			/too large/,
		);
		expect(() =>
			parseXml("<a>".repeat(40) + "</a>".repeat(40), 10_000),
		).toThrow(/deeply/);
		expect(() => parseXml("<a><b></a>", 100)).toThrow(XmlError);
		expect(parseXml("<a x='1&amp;2'>&#65;&lt;</a>", 100)).toMatchObject({
			name: "a",
			attrs: { x: "1&2" },
			text: "A<",
		});
	});
});

describe("SOAP and DIDL-Lite", () => {
	it("parses Home Assistant's SetAVTransportURI and its escaped metadata", () => {
		const call = parseSoap(
			HA_SET_URI,
			'"urn:schemas-upnp-org:service:AVTransport:1#SetAVTransportURI"',
		);
		expect(call.action).toBe("SetAVTransportURI");
		expect(call.args.InstanceID).toBe("0");
		expect(parseDidl(call.args.CurrentURIMetaData)).toEqual({
			title: "Dinner is ready & hot",
			artists: ["Home Assistant"],
			mediaClass: "audio",
			contentType: "audio/mpeg",
			durationSec: 3.5,
		});
		expect(() => parseSoap(HA_SET_URI, '"urn:x#Play"')).toThrow(UpnpError);
		expect(parseDidl("<!DOCTYPE x><DIDL-Lite/>")).toEqual({});
	});

	it("writes responses and faults with escaping", () => {
		expect(
			soapResponse(AV_TRANSPORT.type, "GetVolume", {
				CurrentVolume: 5,
				X: "<a&b>",
			}),
		).toContain("<X>&lt;a&amp;b&gt;</X>");
		expect(soapFault(714, "Illegal MIME-type")).toContain(
			"<errorCode>714</errorCode>",
		);
	});
});

describe("descriptions", () => {
	it("describe the device and every action the renderer answers", () => {
		const d = deviceDescription({
			uuid: "u-1",
			friendlyName: "Skyhold (<kitchen>)",
		});
		expect(d).toContain("<UDN>uuid:u-1</UDN>");
		expect(d).toContain("Skyhold (&lt;kitchen&gt;)");
		expect(d).toContain("<controlURL>/AVTransport/control</controlURL>");
		const s = scpd(AV_TRANSPORT);
		expect(s).toContain("<name>SetNextAVTransportURI</name>");
		expect(s).toContain(
			'<stateVariable sendEvents="yes"><name>LastChange</name>',
		);
		expect(formatTime(3725)).toBe("1:02:05");
		expect(parseTime("01:02:05.5")).toBe(3725.5);
		expect(parseTime("bad")).toBeUndefined();
	});
});

describe("who may cast, and what may be fetched (D1, security)", () => {
	it("allows the hub's own subnets and listed ones, or only listed addresses", () => {
		const own = [parseCidr4("192.168.1.0/24")!];
		const extra = [parseCidr4("192.168.10.0/24")!];
		expect(senderAllowed("192.168.1.7", { own, extra, only: [] })).toBe(true);
		expect(senderAllowed("192.168.10.7", { own, extra, only: [] })).toBe(true);
		expect(senderAllowed("10.0.0.1", { own, extra, only: [] })).toBe(false);
		expect(
			senderAllowed("192.168.1.7", {
				own,
				extra,
				only: [parseCidr4("192.168.1.9")!],
			}),
		).toBe(false);
	});

	it("never fetches loopback, link-local, multicast, the hub itself or IPv6 literals", async () => {
		for (const a of [
			"127.0.0.1",
			"169.254.169.254",
			"224.0.0.1",
			"0.0.0.0",
			"::1",
		])
			expect(fetchAddressAllowed(a, [])).toBe(false);
		expect(fetchAddressAllowed("192.168.1.50", ["192.168.1.50"])).toBe(false);
		expect(fetchAddressAllowed("192.168.1.20", ["192.168.1.50"])).toBe(true);
		expect(fetchAddressAllowed("8.8.8.8", [])).toBe(true);
		const f = createFetcher({ ownAddresses: () => [] });
		await expect(f.open("http://127.0.0.1:9/a.mp3")).rejects.toBeInstanceOf(
			FetchRefused,
		);
		await expect(
			f.open("http://169.254.169.254/latest/meta-data"),
		).rejects.toBeInstanceOf(FetchRefused);
		await expect(f.open("http://localhost:9/a.mp3")).rejects.toBeInstanceOf(
			FetchRefused,
		);
		await expect(f.open("file:///etc/passwd")).rejects.toBeInstanceOf(
			FetchRefused,
		);
		expect(describeUrl("http://ha.local:8123/a.mp3?token=SECRET")).toMatch(
			/^ha\.local:8123#[0-9a-f]{8}$/,
		);
		expect(
			describeUrl("http://ha.local:8123/a.mp3?token=SECRET"),
		).not.toContain("SECRET");
	});
});

describe("SSDP", () => {
	it("answers M-SEARCH for what it is, and announces every target", () => {
		const search =
			'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 3\r\nST: urn:schemas-upnp-org:device:MediaRenderer:1\r\n\r\n';
		expect(parseSearch(search)).toEqual({
			st: "urn:schemas-upnp-org:device:MediaRenderer:1",
			mx: 3,
		});
		expect(parseSearch("NOTIFY * HTTP/1.1\r\n\r\n")).toBeNull();
		expect(
			matching("urn:schemas-upnp-org:device:MediaRenderer:1", "u"),
		).toHaveLength(1);
		expect(matching("ssdp:all", "u")).toHaveLength(6);
		expect(
			matching("urn:schemas-upnp-org:device:MediaServer:1", "u"),
		).toHaveLength(0);
		const msg = notifyMessage(
			"alive",
			targets("u")[0]!,
			"http://192.168.1.5:49494/description.xml",
			1800,
		);
		expect(msg).toContain("NTS: ssdp:alive");
		expect(msg).toContain("USN: uuid:u::upnp:rootdevice");
		expect(msg.endsWith("\r\n\r\n")).toBe(true);
	});
});
