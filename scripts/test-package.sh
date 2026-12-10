#!/bin/bash
# Installs a built package on a booted Debian 13 with real systemd (ADR-026): a fresh
# install, the firewall, an upgrade from inside the helper's sandbox, a source install taken over,
# and removal. Needs root, mmdebstrap, systemd-container and network access.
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
mmdebstrap --variant=minbase \
	--include="systemd-sysv,dbus,passwd,apt,openssh-server,procps,$deps" \
	--aptopt='APT::Install-Recommends "false"' trixie "$WORK/root" http://deb.debian.org/debian
cp "$DEB" "$WORK/root/root/skyhold.deb"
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
