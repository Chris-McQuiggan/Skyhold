#!/usr/bin/env bash
# Generates the S2/S3/S5 test videos with ffmpeg: H.264 and VP9 at 1080p and 2160p, 20 seconds,
# 30 fps, at bitrates close to streaming services (H.264 6/20 Mb/s, VP9 4/16 Mb/s), with moving
# noise so the encoder cannot cheat. Written to ${1:-~/.cache/skyhold-spikes/media}.
set -euo pipefail
OUT="${1:-$HOME/.cache/skyhold-spikes/media}"
mkdir -p "$OUT"
src() { echo "testsrc2=size=$1:rate=30,noise=alls=12:allf=t+u"; }
make() {
	local name=$1 size=$2 codec=$3 rate=$4 ext=$5
	[[ -s "$OUT/$name.$ext" ]] && { echo "have $name.$ext"; return; }
	echo "making $name.$ext"
	if [[ $codec == h264 ]]; then
		ffmpeg -loglevel error -y -f lavfi -i "$(src "$size")" -t 20 -c:v libx264 -preset veryfast \
			-profile:v high -pix_fmt yuv420p -b:v "$rate" -maxrate "$rate" -bufsize "$rate" \
			-movflags +faststart "$OUT/$name.$ext"
	else
		ffmpeg -loglevel error -y -f lavfi -i "$(src "$size")" -t 20 -c:v libvpx-vp9 -deadline realtime \
			-cpu-used 8 -row-mt 1 -pix_fmt yuv420p -b:v "$rate" "$OUT/$name.$ext"
	fi
}
make h264-1080 1920x1080 h264 6M mp4
make h264-2160 3840x2160 h264 20M mp4
make vp9-1080 1920x1080 vp9 4M webm
make vp9-2160 3840x2160 vp9 16M webm
ls -la "$OUT"
