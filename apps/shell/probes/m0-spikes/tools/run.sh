#!/usr/bin/env bash
# Runs one spike probe under sway (the production compositor, ADR-027) or cage (--compositor), on a
# VT or headless.
#
#   tools/run.sh <s1|s2|s3|s5> [--mode headless|vt] [--output WxH] [--scale N] [-- probe args]
#
# --mode headless (default): the compositor with the wlroots headless backend on the Intel render
#   node, at --output (default 2160x3840, the portrait panel) and --scale (default 2). No input
#   devices.
#   Runs alongside a desktop session without disturbing it.
# --mode vt: the compositor on a free VT with DRM and libinput, as the kiosk unit runs it, plus a
#   uinput virtual touchscreen (tools/vtouch.py, needs sudo). The VT is the first of tty4-tty12
#   with no logind session and not on screen: taking over a VT hangs it up, which ends any desktop
#   session on it. The screen switches to that VT for the
#   run and back afterwards. --panel <output> (for example HDMI-A-1) turns every other output
#   off so the laptop screen does not extend the layout, and --transform <normal|90|
#   180|270> rotates that output (the hung panel is portrait). s6 is interactive and uses the
#   real panel only, so it starts no virtual touchscreen.
# --compositor sway|cage (default sway): sway runs a generated kiosk config (no bar, borders or
#   keybindings; every window fullscreen) and, in vt mode, maps touch and pen to --panel, so input
#   follows --transform without a calibration matrix. cage is kept for comparison with the earlier
#   M0 runs; it has no tablet (pen) support, so S6 needs sway.
#
# Every vt run shows instructions on the panel (an intro card, then a banner; see main.cjs).
# Ctrl+Shift+Escape ends the run: under sway it is a compositor key binding, so it works whatever
# has focus; under cage the probe's views catch it. The probe writes <out>/aborted, the session
# ends, the console returns to the VT that was active before, and this script exits 130, so a
# batch loop such as `for v in ...; do tools/run.sh ... || break; done` stops too.
#
# Probe arguments (after --) include --video=<h264-1080|h264-2160|vp9-1080|vp9-2160>,
# --hwdecode=off, --gpu=/dev/dri/renderD129, --seconds=60, --plugins=6 and --offline=1. Results go to
# ~/skyhold-spike-results/<spike>-<timestamp>/ unless --out= is given.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SPIKE="${1:?spike id (s1, s2, s3, s5, s6)}"
shift
MODE=headless OUTPUT=2160x3840 SCALE=2 PANEL= TRANSFORM= COMPOSITOR=sway WAYLAND_DEBUG_PROBE=0
while [[ $# -gt 0 ]]; do
	case "$1" in
	--mode) MODE=$2; shift 2 ;;
	--output) OUTPUT=$2; shift 2 ;;
	--scale) SCALE=$2; shift 2 ;;
	--panel) PANEL=$2; shift 2 ;;
	--transform) TRANSFORM=$2; shift 2 ;;
	--compositor) COMPOSITOR=$2; shift 2 ;;
	--wayland-debug) WAYLAND_DEBUG_PROBE=1; shift ;;
	--) shift; break ;;
	*) echo "unknown option $1" >&2; exit 2 ;;
	esac
done
[[ $COMPOSITOR == sway || $COMPOSITOR == cage ]] || { echo "unknown compositor $COMPOSITOR" >&2; exit 2; }
ELECTRON="$(cd "$HERE/../.." && node -e 'console.log(require("electron"))')"
OUT="$HOME/skyhold-spike-results/$SPIKE-$MODE-$(date +%Y%m%d-%H%M%S)"
for a in "$@"; do [[ $a == --out=* ]] && OUT="${a#--out=}"; done
mkdir -p "$OUT"
MEDIA="${MEDIA:-$HOME/.cache/skyhold-spikes/media}"
PROBE=("$ELECTRON" "$HERE" --ozone-platform=wayland "--spike=$SPIKE" "--out=$OUT" "--media=$MEDIA" "$@")
RENDER="${RENDER_NODE:-$(for n in /dev/dri/renderD*; do [[ "$(cat /sys/class/drm/$(basename "$n")/device/vendor)" == 0x8086 ]] && echo "$n" && break; done)}"
CARD="/dev/dri/$(ls /sys/class/drm/$(basename "$RENDER")/device/drm | grep -m1 '^card')"
unset ELECTRON_RUN_AS_NODE DISPLAY

if [[ $MODE == headless ]]; then
	HEADLESS=(env -u WAYLAND_DISPLAY -u SWAYSOCK WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1
		WLR_RENDER_DRM_DEVICE="$RENDER")
	if [[ $COMPOSITOR == sway ]]; then
		{
			echo '#!/bin/sh'
			printf '%q ' "${PROBE[@]}"
			echo
			echo 'swaymsg exit'
		} >"$OUT/session.sh"
		{
			echo 'default_border none'
			echo 'for_window [all] fullscreen enable'
			echo "output HEADLESS-1 mode --custom $OUTPUT scale $SCALE"
			echo "exec /bin/sh '$OUT/session.sh'"
		} >"$OUT/sway.config"
		"${HEADLESS[@]}" sway --config "$OUT/sway.config" 2>&1 | grep -vE '^\s*$' >>"$OUT/compositor.log" || true
	else
		"${HEADLESS[@]}" \
			cage -- sh -c "wlr-randr --output HEADLESS-1 --custom-mode $OUTPUT --scale $SCALE && exec \"\$@\"" \
			sh "${PROBE[@]}" 2>&1 | grep -vE '^\s*$' >>"$OUT/compositor.log" || true
	fi
elif [[ $MODE == vt ]]; then
	PREV_VT="$(sudo fgconsole)"
	# The first of tty4-tty12 with no login session that is not on screen. tty1-3 are left alone:
	# gdm's login screen, desktop sessions and the kiosk unit use them.
	VT=""
	for n in 4 5 6 7 8 9 10 11 12; do
		[[ $n == "$PREV_VT" ]] && continue
		loginctl list-sessions --no-legend | grep -qw "tty$n" && continue
		VT=$n
		break
	done
	[[ -n $VT ]] || { echo "no free VT in tty4-tty12" >&2; exit 1; }
	echo "using tty$VT (returning to VT $PREV_VT afterwards)"
	TOUCH_ARGS=()
	if [[ $SPIKE != s6 ]]; then
		CMD="$OUT/touch.cmd" ACK="$OUT/touch.ack"
		mkfifo "$CMD" "$ACK"
		sudo python3 "$HERE/tools/vtouch.py" --cmd "$CMD" --ack "$ACK" >>"$OUT/vtouch.log" 2>&1 &
		VTOUCH=$!
		TOUCH_ARGS=("--touch-cmd=$CMD" "--touch-ack=$ACK")
	fi
	cleanup() {
		trap - EXIT INT TERM
		sudo systemctl stop sky-spike.service 2>/dev/null || true
		[[ -n ${VTOUCH:-} ]] && sudo kill "$VTOUCH" 2>/dev/null || true
		sudo chvt "$PREV_VT" || true
	}
	trap cleanup EXIT
	trap 'cleanup; exit 130' INT TERM
	sleep 1
	# Session script run inside the compositor: arrange outputs (cage), then run the probe.
	{
		echo '#!/bin/sh'
		if [[ -n $PANEL && $COMPOSITOR == cage ]]; then
			echo "wlr-randr | grep -o '^[^ ]*' | grep -vx '$PANEL' | while read -r o; do wlr-randr --output \"\$o\" --off; done"
			[[ -n $TRANSFORM ]] && echo "wlr-randr --output '$PANEL' --transform '$TRANSFORM'"
		fi
		echo "wlr-randr >\"$OUT/outputs.txt\" 2>&1"
		# --wayland-debug: the probe (a Wayland client) logs every protocol message to
		# <out>/wayland-debug.log, for example to see which tablet tools the compositor sends.
		((WAYLAND_DEBUG_PROBE)) && printf 'WAYLAND_DEBUG=client '
		printf '%q ' "${PROBE[@]}" "${TOUCH_ARGS[@]}"
		((WAYLAND_DEBUG_PROBE)) && printf '2>%q' "$OUT/wayland-debug.log"
		echo
		[[ $COMPOSITOR == sway ]] && echo 'swaymsg exit'
	} >"$OUT/session.sh"
	# Ctrl+Shift+Escape under sway: mark the run aborted, let the probe save and exit, and end
	# the session even if the probe does not respond.
	{
		echo '#!/bin/sh'
		echo "echo 'Ctrl+Shift+Escape' >'$OUT/aborted'"
		echo "for i in 1 2 3 4 5 6 7 8 9 10; do [ -f '$OUT/results.json' ] && break; sleep 0.5; done"
		echo 'swaymsg exit'
	} >"$OUT/stop.sh"
	if [[ $COMPOSITOR == sway ]]; then
		{
			echo "bindsym --no-repeat --inhibited ctrl+shift+Escape exec /bin/sh '$OUT/stop.sh'"
			echo 'default_border none'
			echo 'default_floating_border none'
			echo 'focus_follows_mouse no'
			echo 'for_window [all] fullscreen enable'
			echo 'seat * hide_cursor 3000'
			if [[ -n $PANEL ]]; then
				echo "output * disable"
				echo "output $PANEL enable transform ${TRANSFORM:-normal}"
				# Map only real USB touchscreens and pen tablets, by sway identifier
				# (vendor:product:name). The S1 virtual touchscreen stays unmapped, so sway does
				# not rotate it: the probe already sends it display coordinates.
				for ev in /dev/input/event*; do
					props="$(udevadm info --query=property "$ev")"
					grep -qE '^ID_INPUT_(TOUCHSCREEN|TABLET)=1' <<<"$props" || continue
					grep -q '^ID_BUS=usb' <<<"$props" || continue
					sys="/sys/class/input/$(basename "$ev")/device"
					id="$((16#$(cat "$sys/id/vendor"))):$((16#$(cat "$sys/id/product"))):$(tr ' ' _ <"$sys/name")"
					echo "input \"$id\" map_to_output $PANEL"
				done | sort -u
			fi
			echo "exec /bin/sh '$OUT/session.sh'"
		} >"$OUT/sway.config"
		LAUNCH="exec sway --config '$OUT/sway.config'"
	else
		LAUNCH="exec cage -- /bin/sh '$OUT/session.sh'"
	fi
	sudo systemd-run --unit=sky-spike --collect --wait --quiet \
		-p User="$(id -un)" -p PAMName=login -p TTYPath="/dev/tty$VT" -p StandardInput=tty \
		-p TTYReset=yes -p TTYVHangup=yes -p UtmpIdentifier="tty$VT" \
		-p StandardOutput=append:"$OUT/compositor.log" -p StandardError=append:"$OUT/compositor.log" \
		-E XDG_SESSION_TYPE=wayland -E WLR_RENDER_DRM_DEVICE="$RENDER" -E WLR_DRM_DEVICES="$CARD" -E HOME="$HOME" -E PATH="$PATH" \
		/bin/sh -c "$LAUNCH" &
	RUN=$!
	sleep 1
	sudo chvt "$VT"
	wait "$RUN" || true
	cleanup
else
	echo "unknown mode $MODE" >&2
	exit 2
fi
echo "$OUT"
if [[ -f "$OUT/aborted" ]]; then
	echo "ABORTED ($(cat "$OUT/aborted")); returned to the desktop"
	exit 130
fi
[[ -f "$OUT/results.json" ]] && node -e '
const r = require(process.argv[1]);
for (const c of r.checks) console.log(c.pass === null ? "NOTE" : c.pass ? "PASS" : "FAIL", c.name);
' "$OUT/results.json"
