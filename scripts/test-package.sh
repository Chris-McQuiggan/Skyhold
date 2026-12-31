#!/bin/bash
# Installs a built package on a booted Debian 13 with real systemd (ADR-026): a fresh
# install, the firewall, the voice satellite's setup with a stand-in for its program, an upgrade from
# inside the helper's sandbox, a source install taken over, and removal. Needs root, mmdebstrap, systemd-container and network access.
#
#   sudo scripts/test-package.sh dist-deb/skyhold_<version>_<arch>.deb
set -euo pipefail
DEB="$(readlink -f "${1:?usage: test-package.sh <package.deb>}")"
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
WORK="$(mktemp -d /var/tmp/sky-package.XXXXXX)"
M=sky-package
cleanup() {
	local status=$?
	machinectl terminate "$M" 2>/dev/null || true
	sleep 2
	[ "$status" = 0 ] || tail -n 60 "$WORK/console" 2>/dev/null || true
	rm -rf "$WORK"
	exit "$status"
}
trap cleanup EXIT

deps="$(dpkg-deb -f "$DEB" Depends | tr -d '\n ')"
# What the helper installs for the satellite (ADR-048): the machine has no network to fetch it.
satellite=python3,python3-venv,libmpv2,curl,ca-certificates,pulseaudio-utils
mmdebstrap --variant=minbase \
	--include="systemd-sysv,dbus,passwd,apt,openssh-server,procps,$satellite,$deps" \
	--aptopt='APT::Install-Recommends "false"' trixie "$WORK/root" http://deb.debian.org/debian
cp "$DEB" "$WORK/root/root/skyhold.deb"
# A release of the satellite's program that needs nothing and says what it can reach.
fake="$WORK/linux-voice-assistant-9.9.9"
install -d "$fake/linux_voice_assistant" "$fake/wakewords"
printf '[project]\nname = "fake"\nversion = "9.9.9"\ndependencies = []\n' >"$fake/pyproject.toml"
touch "$fake/linux_voice_assistant/__init__.py"
cat >"$fake/linux_voice_assistant/__main__.py" <<'EOF'
import json, os, socket, subprocess, sys
if "--help" in sys.argv:
    sys.exit(0)
def readable(path):
    try:
        os.listdir(path) if os.path.isdir(path) else open(path).close()
        return True
    except OSError:
        return False
sound = subprocess.run(["pactl", "list", "short", "sinks"], capture_output=True, text=True).stdout
report = {
    "user": os.getuid(), "name": sys.argv[sys.argv.index("--name") + 1],
    "sinks": sorted(line.split("\t")[1] for line in sound.splitlines()),
    "reads": [p for p in ("/var/lib/skyhold/data", "/etc/skyhold/secrets.env", "/dev/snd", "/home/alex",
                          "/var/lib/skyhold-system", "/run/skyhold-system/socket") if readable(p)],
    "version": __import__("importlib.metadata").metadata.version("linux-voice-assistant"),
}
with open("/var/lib/skyhold-satellite/report.json", "w") as file:
    json.dump(report, file)
with open("/var/lib/skyhold-satellite/encryption.key", "w") as file:
    file.write("A" * 43 + "=")
server = socket.create_server(("127.0.0.1", 6055))
while True:
    client, _ = server.accept()
    client.sendall(b"hello\n")
    client.close()
EOF
install -d "$WORK/root/srv/satellite"
tar -C "$WORK" -czf "$WORK/root/srv/satellite/v9.9.9.tar.gz" linux-voice-assistant-9.9.9
install -d "$WORK/root/etc/systemd/system/skyhold-satellite-install@.service.d"
printf '[Service]\nEnvironment=SKYHOLD_SATELLITE_SOURCE=file:///srv/satellite\n' \
	>"$WORK/root/etc/systemd/system/skyhold-satellite-install@.service.d/test.conf"
cat >"$WORK/root/root/ask" <<'EOF'
#!/usr/bin/python3
# ask <socket> [line]: what comes back, as the kiosk user.
import socket, sys
s = socket.socket(socket.AF_UNIX)
s.settimeout(120)
s.connect(sys.argv[1])
if len(sys.argv) > 2:
    s.sendall(sys.argv[2].encode() + b"\n")
print(s.makefile().readline(), end="")
EOF
install -m 0755 "$WORK/root/root/ask" "$WORK/root/usr/local/bin/ask"
chroot "$WORK/root" useradd --create-home --groups sudo alex
install -d "$WORK/root/home/alex/.ssh"
echo "ssh-ed25519 AAAA test" >"$WORK/root/home/alex/.ssh/authorized_keys"
systemd-nspawn --quiet --directory "$WORK/root" --machine "$M" --boot --private-network \
	--capability=CAP_NET_ADMIN >"$WORK/console" 2>&1 &
for _ in $(seq 60); do
	systemctl -M "$M" is-system-running 2>/dev/null | grep -qE 'running|degraded' && break
	sleep 1
done

# run [systemd-run options --] command: in the machine, as root.
run() { systemd-run -M "$M" --quiet --wait --pipe --collect "$@" </dev/null; }
sh_() { run /bin/bash -c "$1"; }
ok() {
	if sh_ "$2" >"$WORK/out" 2>&1; then echo "ok    $1"; else
		echo "FAIL  $1" >&2
		cat "$WORK/out" >&2
		exit 1
	fi
}

ok "a fresh install, asking nothing" \
	"DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends /root/skyhold.deb"
sh_ "skyhold-setup --report"
ok "the host setup finished" "systemctl show skyhold-setup -p Result --value | grep -qx success"
ok "the kiosk is the boot session" "systemctl is-enabled skyhold-kiosk && test \"\$(systemctl get-default)\" = graphical.target"
ok "the helper listens" "systemctl is-active skyhold-system.socket"
ok "the app runs as the kiosk user" "runuser -u skyhold -- env ELECTRON_RUN_AS_NODE=1 \$(readlink -f /opt/skyhold/app/apps/shell/node_modules/electron/dist/electron) -e 'process.exit(0)'"
ok "the firewall is loaded" "nft list table inet skyhold | grep -q 'dport 8443'"
ok "it survives nftables being restarted" "systemctl enable --now nftables; systemctl restart nftables; sleep 2; nft list table inet skyhold | grep -q 'dport 8443'"
ok "it follows the admin remote's port" "sed -i '0,/{/s//{ \"admin\": { \"port\": 9443 },/' /var/lib/skyhold/data/config.jsonc; for i in 1 2 3 4 5 6 7 8 9 10; do nft list table inet skyhold | grep -q 'dport 9443' && exit 0; sleep 1; done; exit 1"
ok "SSH is limited to keys from the LAN" "sshd -T -C user=alex,host=x,addr=192.168.1.2 | grep -qx 'passwordauthentication no' && nft list table inet skyhold | grep -q 'dport 22'"
ok "the lid and sleep do nothing" "systemd-analyze cat-config systemd/logind.conf | grep -q '^HandleLidSwitch=ignore' && systemd-analyze cat-config systemd/sleep.conf | grep -q '^AllowSuspend=no'"

# The voice satellite (ADR-048), through the helper as the hub does it.
helper() { echo "runuser -u skyhold -- ask /run/skyhold-system/socket '$1'"; }
ok "a voice satellite is installed" "$(helper '{"op":"satellite.install","args":{"release":"9.9.9","name":"Kitchen hub"}}') | tee /dev/stderr | grep -q '\"ok\":true'"
ok "it runs as its own user, sees one speaker and none of the hub's files" "cat /var/lib/skyhold-satellite/report.json; python3 -c '
import json, pwd
r = json.load(open(\"/var/lib/skyhold-satellite/report.json\"))
assert r[\"user\"] == pwd.getpwnam(\"skyhold-satellite\").pw_uid
assert r[\"name\"] == \"Kitchen hub\" and r[\"version\"] == \"9.9.9\"
assert r[\"sinks\"] == [\"hub_hears\", \"hub_speaker\"] and r[\"reads\"] == []'"
ok "the hub reaches its interface through its own socket" "runuser -u skyhold -- ask /run/skyhold-satellite-panel.sock | grep -qx hello"
ok "and its sound" "runuser -u skyhold -- pactl --server unix:/run/skyhold-satellite/hub/sound list short sources | grep -q hub_microphone"
ok "nobody else reaches either" "for who in skyhold alex; do ! runuser -u \$who -- timeout 5 bash -c 'exec 3<>/dev/tcp/127.0.0.1/6055 && head -n 1 <&3 | grep -q hello' || exit 1; done; ! runuser -u alex -- ask /run/skyhold-satellite-panel.sock && ! runuser -u alex -- pactl --server unix:/run/skyhold-satellite/hub/sound info"
ok "also after nftables was restarted" "systemctl restart nftables; sleep 5; systemctl is-active skyhold-satellite && ! runuser -u skyhold -- timeout 5 bash -c 'exec 3<>/dev/tcp/127.0.0.1/6055 && head -n 1 <&3 | grep -q hello' && nft list table inet skyhold_satellite"
ok "its key goes to the hub" "$(helper '{"op":"satellite.key"}') | grep -q 'AAAA='"
ok "a release that is not there leaves the present one" "$(helper '{"op":"satellite.install","args":{"release":"9.9.10"}}') | grep -q fetch-failed; systemctl is-active skyhold-satellite && test \"\$(readlink /var/lib/skyhold-satellite/current)\" = versions/9.9.9"

# As the hub's own Update button does it: the helper's sandbox hides /home and refuses netfilter.
sh_ "cp -a /etc/ssh/sshd_config.d/10-skyhold.conf /root/ssh-before; nft delete table inet skyhold"
sh_ "cp /root/skyhold.deb /var/tmp/skyhold.deb"
run -p NoNewPrivileges=yes -p ProtectHome=yes -p PrivateTmp=yes -p ProtectKernelTunables=yes \
	-p ProtectKernelModules=yes -p ProtectControlGroups=yes -p UMask=0077 \
	-p BindReadOnlyPaths=/var/tmp/skyhold.deb:/tmp/skyhold.deb \
	-p "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6" -E DEBIAN_FRONTEND=noninteractive \
	apt-get install -y --reinstall --no-remove /tmp/skyhold.deb >"$WORK/out" 2>&1 || {
	cat "$WORK/out" >&2
	exit 1
}
ok "its setup ran outside the sandbox" "nft list table inet skyhold | grep -q 'dport 9443' && cmp /etc/ssh/sshd_config.d/10-skyhold.conf /root/ssh-before"
ok "it left readable modes despite the helper's umask" "test \"\$(stat -c %a /etc/skyhold/kiosk.env)\" = 644 && test \"\$(stat -c %a /etc/skyhold/secrets.env)\" = 600"

ok "the satellite is running again" "systemctl is-active skyhold-satellite"
ok "the satellite is removed whole" "$(helper '{"op":"satellite.remove"}') | grep -q '\"release\":null' && ! id skyhold-satellite && test ! -e /var/lib/skyhold-satellite && ! systemctl is-active skyhold-satellite skyhold-satellite-sound skyhold-satellite-panel.socket && ! nft list table inet skyhold_satellite"

ok "removal gives back what it changed, and keeps the data" "apt-get remove -y skyhold && ! nft list table inet skyhold 2>/dev/null && test ! -e /etc/ssh/sshd_config.d/10-skyhold.conf && test -f /var/lib/skyhold/data/config.jsonc"

ok "a source install, taken over" "
rm -rf /opt/skyhold; mkdir -p /opt/skyhold/releases/abc; echo old >/opt/skyhold/releases/abc/f
ln -s releases/abc /opt/skyhold/app
printf '[Service]\nExecStart=/bin/sleep infinity\n' >/etc/systemd/system/skyhold-kiosk.service
systemctl daemon-reload; systemctl start skyhold-kiosk
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends /root/skyhold.deb &&
test ! -L /opt/skyhold/app && grep -qx old /opt/skyhold/releases/abc/f &&
systemctl cat skyhold-kiosk | grep -q '^# /usr/lib/systemd/system'"
echo "All package checks passed."
