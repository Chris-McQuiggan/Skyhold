#!/usr/bin/env python3
"""Virtual multi-touch screen for the M0 input spikes (S1, S2).

Creates a 10-slot direct-touch device through uinput, so that libinput, the compositor (cage)
and Chromium see real kernel touch events and route them exactly as they would route the panel's.
It plays back scripts of touch frames sent as JSON lines on a command FIFO and acknowledges each
on an ack FIFO. Needs root (or write access to /dev/uinput) and python3-evdev.

Command (one JSON object per line):
  {"frames": [{"delay": ms, "contacts": {"0": [x, y], "1": [x, y]}}, ...]}
x and y are normalised to 0..1 across the output. A slot missing from a frame is lifted.
  {"quit": true} removes the device and exits.

This is a test tool only. It is not installed on production systems.
"""

import argparse
import json
import time

from evdev import AbsInfo, UInput, ecodes as e

RANGE = 32767
SLOTS = 10


def make_device(width_mm: int, height_mm: int) -> UInput:
    def axis(maximum: int, resolution: int = 0) -> AbsInfo:
        return AbsInfo(value=0, min=0, max=maximum, fuzz=0, flat=0, resolution=resolution)

    res_x = max(1, RANGE // width_mm)
    res_y = max(1, RANGE // height_mm)
    caps = {
        e.EV_KEY: [e.BTN_TOUCH],
        e.EV_ABS: [
            (e.ABS_X, axis(RANGE, res_x)),
            (e.ABS_Y, axis(RANGE, res_y)),
            (e.ABS_MT_SLOT, axis(SLOTS - 1)),
            (e.ABS_MT_TRACKING_ID, axis(65535)),
            (e.ABS_MT_POSITION_X, axis(RANGE, res_x)),
            (e.ABS_MT_POSITION_Y, axis(RANGE, res_y)),
            (e.ABS_MT_TOUCH_MAJOR, axis(255)),
        ],
    }
    return UInput(
        caps,
        name="Skyhold Virtual Touch (spike)",
        vendor=0x1D6B,
        product=0x0104,
        version=1,
        input_props=[e.INPUT_PROP_DIRECT],
    )


class Player:
    def __init__(self, dev: UInput):
        self.dev = dev
        self.active: dict[int, tuple[int, int]] = {}
        self.next_id = 1

    def frame(self, contacts: dict[int, tuple[float, float]]) -> None:
        dev = self.dev
        for slot in list(self.active):
            if slot not in contacts:
                dev.write(e.EV_ABS, e.ABS_MT_SLOT, slot)
                dev.write(e.EV_ABS, e.ABS_MT_TRACKING_ID, -1)
                del self.active[slot]
        for slot, (nx, ny) in contacts.items():
            x = round(min(max(nx, 0), 1) * RANGE)
            y = round(min(max(ny, 0), 1) * RANGE)
            dev.write(e.EV_ABS, e.ABS_MT_SLOT, slot)
            if slot not in self.active:
                dev.write(e.EV_ABS, e.ABS_MT_TRACKING_ID, self.next_id)
                self.next_id = (self.next_id + 1) % 65535 or 1
                dev.write(e.EV_ABS, e.ABS_MT_TOUCH_MAJOR, 30)
            dev.write(e.EV_ABS, e.ABS_MT_POSITION_X, x)
            dev.write(e.EV_ABS, e.ABS_MT_POSITION_Y, y)
            self.active[slot] = (x, y)
        if self.active:
            first = next(iter(self.active.values()))
            dev.write(e.EV_ABS, e.ABS_X, first[0])
            dev.write(e.EV_ABS, e.ABS_Y, first[1])
        dev.write(e.EV_KEY, e.BTN_TOUCH, 1 if self.active else 0)
        dev.syn()

    def play(self, frames: list[dict]) -> int:
        for f in frames:
            time.sleep(max(0, f.get("delay", 0)) / 1000)
            self.frame({int(k): tuple(v) for k, v in f.get("contacts", {}).items()})
        if self.active:
            self.frame({})
        return len(frames)


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--cmd", required=True, help="command FIFO to read")
    p.add_argument("--ack", required=True, help="ack FIFO to write")
    p.add_argument("--width-mm", type=int, default=680)
    p.add_argument("--height-mm", type=int, default=1210)
    a = p.parse_args()
    dev = make_device(a.width_mm, a.height_mm)
    player = Player(dev)
    print(f"vtouch: created {dev.device.path}", flush=True)
    try:
        while True:
            with open(a.cmd, encoding="utf-8") as cmd, open(a.ack, "w", encoding="utf-8") as ack:
                for line in cmd:
                    msg = json.loads(line)
                    if msg.get("quit"):
                        ack.write('{"ok":true,"quit":true}\n')
                        ack.flush()
                        return
                    n = player.play(msg.get("frames", []))
                    ack.write(json.dumps({"ok": True, "frames": n}) + "\n")
                    ack.flush()
    finally:
        dev.close()
        print("vtouch: removed device", flush=True)


if __name__ == "__main__":
    main()
