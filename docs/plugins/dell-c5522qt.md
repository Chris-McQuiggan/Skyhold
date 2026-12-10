# Dell C5522QT Display Control Plugin

The canonical requirements are in [the design](../skyhold.md#47-presence-and-display-power);
this document adds provider-specific detail. Keep shared capability contracts provider-neutral;
put only this provider's behaviour here.

## Purpose

The reference panel is a Dell C5522QT 55-inch 4K interactive touch monitor with built-in
speakers. A panel connected over HDMI or DisplayPort often ignores software brightness control,
and operating-system display power management (DPMS) can only blank the signal. This plugin
controls the panel directly through its documented external control interface. Skyhold can
then turn the panel on and off and set its brightness and speaker volume.

The primary transport is **RS-232 through a USB serial adapter** from the Skyhold host. The
panel then needs no network cable, and the host can be on Wi-Fi. The panel's LAN control
interface is an optional, alternative transport using the same protocol.

The plugin provides the provider-neutral `display.control` capability. Other monitors can be
supported by other plugins providing the same capability. Where no provider exists, the core falls
back to the platform adapter and then to software dimming (design 4.7).

## Status

Approved; vx. Spike S8 is the first step of the implementation, and serial and LAN control may
become separate plugins. Until then display power uses the platform adapter and software dimming
(design 4.7).

## Manifest summary

| Field             | Value                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------- |
| Kinds             | `datasource`                                                                                      |
| Provides          | `display.control`                                                                                 |
| Consumes          | None                                                                                              |
| Command requests  | None. The core routes `display.*` commands to the selected provider.                              |
| Network           | None for RS-232. For the LAN transport, the configured monitor address on TCP port 4661 only.     |
| Device access     | The configured serial device (read and write), declared so the plugin host can allow it (ADR-012) |
| Runtime libraries | [`serialport`](https://serialport.io/docs/) (MIT, Node-API native binary)                         |

## User experience

- The display sleeps and wakes with presence and idle timers, and actually powers the panel down
  rather than showing black.
- The brightness slider and the `display.brightness` command control the panel's backlight.
- The panel's speakers appear as a volume target where the panel is the audio sink.
- The health checklist shows the panel's connection state, transport and model.

## Configuration

Per plugin instance.

Required:

- Transport: `serial` (default) or `lan`.
- For `serial`: the device path. Use a stable `/dev/serial/by-id/...` path rather than
  `/dev/ttyUSB0`, whose number can change between boots. The setup wizard lists serial devices
  and identifies the panel by sending Get Display Name.
- For `lan`: the monitor IP address. The factory default is `10.0.50.100`; give the panel a static
  address or a DHCP reservation through the monitor's web management page.

Optional:

- Polling interval for power and brightness state (default 30 s).
- Whether this plugin controls panel volume or leaves it to the audio sink.

No credentials: neither interface has authentication (see Security).

## Hardware and host setup

- A **USB-to-RS-232** adapter with a 9-pin D-Sub connector, at RS-232 voltage levels. A 3.3 V or
  5 V TTL serial adapter will not work and may damage the port. Adapters based on genuine FTDI or
  Prolific chips use kernel drivers already in Debian and Raspberry Pi OS. Dell does not supply
  the cable.
- The panel's RS-232 port is **male**
  ([Quicklaunch support note](https://quicklaunch.ucworkspace.com/support/solutions/articles/3000111824-serial-connection-with-dell-c5518qt-and-c5522qt-monitors);
  Dell's documents say only "9-pin D-Sub"). USB adapters are also male, so a female-to-female
  adapter is needed between them.
- Dell's user guide gives pin 2 as RX, pin 3 as TX and pin 5 as GND, the same as a PC port. Two
  such ports normally need a crossover, so start with a **null-modem** female-to-female adapter.
  Dell's external control guide says a straight or null-modem cable works. If the panel does not
  reply, try a straight-through female-to-female gender changer instead. Record which one worked
  in S8.

### Recommended parts (UK)

These are RS-232-level adapters with genuine FTDI or Prolific chips and Linux kernel support,
available from UK suppliers at the time of writing. None has yet been tested with this
panel; S8 confirms the chosen combination.

| Part                                         | Chip     | Length | Connector  | UK sources                                                                                                                                                                                                         |
| -------------------------------------------- | -------- | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| FTDI US232R-100-BULK                         | FT232R   | 1 m    | DB9 male   | Farnell 4566426, [RS 687-7806](https://uk.rs-online.com/web/p/interface-adapters-converters/6877806)                                                                                                               |
| FTDI US232R-10-BULK                          | FT232R   | 10 cm  | DB9 male   | [Farnell 4566425](https://uk.farnell.com/ftdi/us232r-10-bulk/cbl-usb-typ-a-rs232-converter/dp/4566425), CPC SC10161 (as US232R-10-BST)                                                                             |
| StarTech ICUSB2321F                          | FT232RL  | 1.8 m  | DB9 male   | [Novatech](https://www.novatech.co.uk/products/startech-com-1-port-ftdi-usb-to-serial-rs232-adapter-cable-with-com-retention-db-9-male-and-type-a-male-usb/icusb2321f.html), Rapid Online 19-9794, Currys Business |
| Plugable PL2303-DB9                          | PL2303GT | 1.5 m  | DB9 male   | [Amazon UK B00425S1H8](https://www.amazon.co.uk/dp/B00425S1H8). Needs Linux kernel 5.5 or later, which both targets have                                                                                           |
| StarTech NM9FF null-modem adapter (required) | —        | —      | DB9 F to F | [Novatech STA-102182](https://www.novatech.co.uk/products/startech-com-db9-rs232-serial-null-modem-adapter-ff/nm9ff.html), Currys Business                                                                         |

The FTDI US232R-100-BULK plus the NM9FF is the first choice, because FTDI makes both the chip and
the cable. Avoid unbranded "PL2303HX" adapters: that chip is discontinued, and many cheap
adapters use counterfeit chips.

- The appliance user needs access to the device. The installer adds it to the `dialout` group, or
  installs a udev rule granting access to the matching adapter only.

## Integration

Source: the Dell C5522QT/C6522QT External Control Guide, published by Dell. Its official location is the Dell support site for the C5522QT ("External
Control Guide").

Verified from the guide:

- RS-232C: 9-pin D-Sub, 9600 bps, 8 data bits, no parity, 1 stop bit.
- LAN: RJ-45 10/100BASE-T. TCP, with commands carried in the TCP payload. Port `4661` (fixed).
  Default IP `10.0.50.100`, which can be changed through Dell Web Management for Displays.
- The same communication format applies to both transports:
  - Command frame: `[0x37][0x51][Len][R/W][Cmd][Data0..DataN][Chk]`, where Read is `0xEB` and
    Write is `0xEA`.
  - Reply frame: `[0x6F][0x37][Len][0x02][RC][Cmd][Data0..DataN][Chk]`, with result codes 0
    success, 1 timeout, 2 parameter error, 3 not connected, 4 other failure.
  - Checksum: XOR of every byte from the first byte to the end of the data.
  - Worked example: Get Display Name is sent as `37 51 02 EB 01 8E`.

Implementation notes:

- Keep the frame codec transport-independent, with a `serial` and a `lan` transport behind one
  interface. Serial is a byte stream, so the reader reassembles reply frames using the header and
  `Len` byte, and sends one command at a time with a reply timeout.
- `serialport` ships Node-API prebuilt binaries for Linux x64 and arm64, so it needs no rebuild
  for each Electron release. Package only the target architecture's prebuilt binary, and make sure
  a stale locally compiled `build/Release` binary is not packaged instead.
- Under ADR-012 the plugin's utility process must be allowed to load this native addon and to
  read and write the configured device path, and nothing else.

To confirm during implementation: the command codes for power, power status, backlight or
brightness, volume and mute are in section 5 of the guide. Text extraction failed on its embedded
font, so transcribe them from the official PDF and test each one on the panel. Do not guess codes.

To confirm in spike S8, on the panel:

- whether RS-232 (and, if used, LAN) control stays available in standby, and can switch the panel
  back on;
- the panel's behaviour when touched in standby;
- how long power-on takes, and whether it disturbs the HDMI or DisplayPort link (the compositor and Electron
  must recover their output);
- that the chosen USB adapter and cable type work on the laptop, and on the Pi 5 when available
  (non-blocking, [design section 13](../skyhold.md#13-hardware-qualification)).

## Security

Neither interface has authentication. RS-232 is reachable only by whatever is physically
connected to it, which is why it is the default. If the LAN transport is used, anyone on the same
network can control the panel. In that case recommend a network segment or firewall rule that
allows only the Skyhold host to reach TCP 4661, and show this advice in the setup wizard. The
plugin connects only to the configured device or address.

## Failure behaviour

| State      | Examples                                                                          | Behaviour                                                                                                                 |
| ---------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `degraded` | A command times out; a reply has a non-zero result code                           | Retry with backoff. The core falls back to software dimming for brightness until it recovers.                             |
| `down`     | Serial device missing (adapter unplugged); address unreachable; repeated failures | Report `down` with a reason. Reopen the device when it reappears. The core uses the platform adapter or software dimming. |

## Future work

- Input switching (for example to show another source), if a use case appears.

## Definition of done

- [ ] Command codes are transcribed from the official guide and verified on the panel.
- [ ] Power on, power off and power status work over RS-232. Wake from standby is confirmed or
      documented as unsupported (S8).
- [ ] Brightness and volume set and read back correctly.
- [ ] Frames, checksums and serial frame reassembly are covered by unit tests using the guide's
      worked example.
- [ ] The LAN transport passes the same codec tests and a manual check on the panel.
- [ ] Unplugging the adapter, or losing the network, degrades to software dimming without affecting
      anything else, and control recovers when the device returns.
- [ ] The setup wizard finds the panel on a serial device, and shows the LAN security advice when
      LAN is chosen.
