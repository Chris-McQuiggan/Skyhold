import { describe, expect, it } from "vitest";
import { parseDump, pipewireAudio } from "../src/platform/pipewire";

const node = (id: number, name: string, extra: object = {}) => ({
	id,
	type: "PipeWire:Interface:Node",
	info: {
		props: { "media.class": "Audio/Sink", "node.name": name, ...extra },
	},
});
const dump = JSON.stringify([
	node(41, "alsa_output.hdmi", { "node.description": "DELL C5522QT" }),
	node(57, "alsa_output.usb"),
	node(60, "auto_null"),
	node(61, "mic", { "media.class": "Audio/Source" }),
	{
		id: 30,
		type: "PipeWire:Interface:Metadata",
		props: { "metadata.name": "default" },
		metadata: [
			{
				subject: 0,
				key: "default.audio.sink",
				value: { name: "alsa_output.usb" },
			},
		],
	},
]);

describe("audio outputs through PipeWire (design 7.2)", () => {
	it("lists real outputs by their stable name, and which is in use", () => {
		expect(parseDump(dump)).toEqual([
			{
				id: "alsa_output.hdmi",
				name: "DELL C5522QT",
				isDefault: false,
				node: 41,
			},
			{
				id: "alsa_output.usb",
				name: "alsa_output.usb",
				isDefault: true,
				node: 57,
			},
		]);
		expect(() => parseDump("{}")).toThrow();
	});

	it("sets the default by the id the name has now, and refuses anything unlisted", async () => {
		const calls: string[][] = [];
		const audio = pipewireAudio(async (command, args) => {
			calls.push([command, ...args]);
			if (command === "pw-dump") return dump;
			if (args[0] === "get-volume") return "Volume: 0.63\n";
			return "";
		});
		await audio.setDefault("alsa_output.hdmi");
		expect(calls.at(-1)).toEqual(["wpctl", "set-default", "41"]);
		await expect(audio.setDefault("41; reboot")).rejects.toThrow();
		expect(calls.at(-1)).toEqual(["pw-dump"]);
		await audio.clearDefault!();
		expect(calls.at(-1)).toEqual(["wpctl", "clear-default", "0"]);
		expect(await audio.getVolume()).toBe(63);
		expect(calls.at(-1)).toEqual([
			"wpctl",
			"get-volume",
			"@DEFAULT_AUDIO_SINK@",
		]);
		await audio.setVolume(30.4);
		expect(calls.at(-1)).toEqual([
			"wpctl",
			"set-volume",
			"@DEFAULT_AUDIO_SINK@",
			"30%",
		]);
		await expect(audio.setVolume(101)).rejects.toThrow();
	});

	it("lists the outputs of a card's other profiles, and switches the card to choose one", async () => {
		const profile = (
			index: number,
			name: string,
			description: string,
			available = "yes",
		) => ({
			index,
			name,
			description,
			available,
		});
		const card = (active: string) => ({
			id: 44,
			type: "PipeWire:Interface:Device",
			info: {
				props: {
					"media.class": "Audio/Device",
					"device.name": "alsa_card.pci-0000_00_1f.3",
					"device.description": "Built-in Audio",
				},
				params: {
					EnumProfile: [
						profile(0, "off", "Off"),
						profile(
							1,
							"output:analog-stereo+input:analog-stereo",
							"Analog Stereo Duplex",
						),
						profile(2, "output:analog-stereo", "Analog Stereo Output"),
						profile(
							3,
							"output:hdmi-stereo+input:analog-stereo",
							"Digital Stereo (HDMI) Output + Analog Stereo Input",
						),
						profile(4, "output:hdmi-stereo", "Digital Stereo (HDMI) Output"),
						// A second HDMI with nothing plugged in.
						profile(
							5,
							"output:hdmi-stereo-extra1",
							"Digital Stereo (HDMI 2) Output",
							"no",
						),
						profile(6, "pro-audio", "Pro Audio", "unknown"),
					],
					Profile: [{ name: active }],
				},
			},
		});
		const analog = JSON.stringify([
			card("output:analog-stereo+input:analog-stereo"),
			node(55, "alsa_output.pci-0000_00_1f.3.analog-stereo", {
				"node.description": "Built-in Audio Analog Stereo",
			}),
		]);
		const hdmi = JSON.stringify([
			card("output:hdmi-stereo+input:analog-stereo"),
			node(70, "alsa_output.pci-0000_00_1f.3.hdmi-stereo", {
				"node.description": "Built-in Audio Digital Stereo (HDMI)",
			}),
		]);
		expect(parseDump(analog)).toEqual([
			{
				id: "alsa_output.pci-0000_00_1f.3.analog-stereo",
				name: "Built-in Audio Analog Stereo",
				isDefault: false,
				node: 55,
			},
			{
				id: "alsa_output.pci-0000_00_1f.3.hdmi-stereo",
				name: "Built-in Audio Digital Stereo (HDMI)",
				isDefault: false,
				profile: { device: 44, index: 3 },
			},
		]);
		let current = analog;
		let dumps = 0;
		const calls: string[][] = [];
		const audio = pipewireAudio(
			async (command, args) => {
				calls.push([command, ...args]);
				if (command === "pw-dump") {
					// The node appears a moment after the switch.
					if (calls.some((c) => c[1] === "set-profile") && ++dumps > 1)
						current = hdmi;
					return current;
				}
				return "";
			},
			async () => {},
		);
		await audio.setDefault("alsa_output.pci-0000_00_1f.3.hdmi-stereo");
		expect(calls).toContainEqual(["wpctl", "set-profile", "44", "3"]);
		expect(calls.at(-1)).toEqual(["wpctl", "set-default", "70"]);
		// Now the speakers are the other profile.
		expect((await audio.listSinks()).map((s) => s.name)).toEqual([
			"Built-in Audio Digital Stereo (HDMI)",
			"Built-in Audio Analog Stereo",
		]);
	});
});
