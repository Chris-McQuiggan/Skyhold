#!/usr/bin/env bash
# Prepares a Debian 13 amd64 machine as a Skyhold appliance host (environment.yml,
# production target "x86-appliance"). Idempotent; run as root:
#
#   sudo apps/shell/deploy/host/setup-x86-host.sh [--admin-user NAME] [--output NAME]
#        [--transform normal|90|180|270] [--enable-kiosk]
#
# What it does:
#   - installs the session packages (sway, Mesa/VA-API drivers, PipeWire) and security updates
#   - creates the unprivileged kiosk user "skyhold" (no password, no shell) and its data dir
#   - stops the machine suspending (lid, idle, sleep targets): it is a wall appliance; where GNOME
#     is installed, its desktop also never blanks, locks or suspends (dconf system defaults)
#   - caps the journal, keeps it persistent
#   - SSH: key-only, admin user only, private (LAN) source addresses only; firewall drops SSH
#     from anywhere else (sshd-skyhold.conf, nftables.conf)
#   - installs kiosk-session and skyhold-kiosk.service, and writes the host settings to
#     /etc/skyhold/kiosk.env: the GPU, the output that shows the hub (--output, else the first
#     connected external output) and its rotation (--transform, sway's clockwise terms; a panel
#     hung portrait with its normal bottom edge facing right is 90), and the maintenance escape
#     hatch key (SKYHOLD_EXIT_KEY, Ctrl+Shift+Escape). Existing values are kept unless an
#     option replaces them.
#   - --enable-kiosk also makes the kiosk the boot session and disables the desktop display
#     manager, only once a built application is installed, so the host never boots to a black
#     screen
#   - creates the admin remote's self-signed certificate once (/etc/skyhold/admin-tls, ADR-031)
#   - creates the credential store key once (/etc/credstore.encrypted/skyhold.credkey, sealed
#     by systemd-creds, ADR-014)
#   - creates the settings files that do not exist yet, each with every key documented and
#     commented out: /etc/skyhold/secrets.env (root only, 0600) and
#     /var/lib/skyhold/data/config.jsonc. Current reference copies of all three go to
#     /etc/skyhold/examples/ on every run. See the deploy README, "Production configuration".
#
# It does not install the application itself: see install-from-source.sh. A hub installed from
# the .deb package (ADR-026) needs neither script.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "run as root" >&2; exit 1; }
# The package does all of this itself, and files written here would override it (ADR-026).
if [[ "$(dpkg-query -W -f='${db:Status-Status}' skyhold 2>/dev/null)" == installed ]]; then
	echo "The skyhold package is installed: run sudo skyhold-setup instead (or remove the package first)." >&2
	exit 1
fi
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ADMIN_USER="${SUDO_USER:-hub}"
ENABLE_KIOSK=0 OUTPUT= TRANSFORM=
while [[ $# -gt 0 ]]; do
	case "$1" in
	--admin-user) ADMIN_USER=$2; shift 2 ;;
	--output) OUTPUT=$2; shift 2 ;;
	--transform) TRANSFORM=$2; shift 2 ;;
	--enable-kiosk) ENABLE_KIOSK=1; shift ;;
	*) echo "unknown option $1" >&2; exit 2 ;;
	esac
done
step() { printf '\n== %s\n' "$1"; }
case "${TRANSFORM:-normal}" in normal | 90 | 180 | 270) ;; *) echo "--transform must be normal, 90, 180 or 270" >&2; exit 2 ;; esac

step "Packages"
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
	sway wlr-randr grim \
	libgtk-3-0t64 libnss3 libgbm1 libasound2t64 libpulse0 libxss1 libxkbcommon0 libgl1 libegl1 \
	fonts-dejavu-core mesa-va-drivers intel-media-va-driver vainfo \
	pipewire pipewire-pulse wireplumber \
	libinput-tools nftables openssh-server unattended-upgrades rsync openssl

step "Security updates (unattended-upgrades, no automatic reboot)"
cat >/etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
systemctl enable --now unattended-upgrades.service >/dev/null

step "Kiosk user"
if ! id skyhold >/dev/null 2>&1; then
	useradd --system --create-home --home-dir /var/lib/skyhold --shell /usr/sbin/nologin \
		--comment "Skyhold kiosk" skyhold
fi
usermod -aG video,render,input,audio skyhold
install -d -o skyhold -g skyhold -m 0750 /var/lib/skyhold /var/lib/skyhold/data
install -d -o root -g root -m 0755 /opt/skyhold

step "No suspend: lid, idle and sleep targets"
install -d /etc/systemd/logind.conf.d
cat >/etc/systemd/logind.conf.d/10-skyhold.conf <<'EOF'
# Skyhold appliance: never suspend from the lid or idle; display power is the panel's job.
[Login]
HandleLidSwitch=ignore
HandleLidSwitchExternalPower=ignore
HandleLidSwitchDocked=ignore
IdleAction=ignore
EOF
systemctl mask --quiet sleep.target suspend.target hibernate.target hybrid-sleep.target \
	suspend-then-hibernate.target

step "Desktop (if GNOME is installed): never blank, lock or suspend"
# Only matters while a desktop is still the boot session (before --enable-kiosk) or for a
# maintenance login. System-wide dconf defaults: a user who changed a setting keeps their value.
if command -v dconf >/dev/null; then
	install -d /etc/dconf/profile /etc/dconf/db/skyhold.d
	if [[ ! -f /etc/dconf/profile/user ]]; then
		printf 'user-db:user\nsystem-db:skyhold\n' >/etc/dconf/profile/user
	elif ! grep -qx 'system-db:skyhold' /etc/dconf/profile/user; then
		echo 'system-db:skyhold' >>/etc/dconf/profile/user
	fi
	cat >/etc/dconf/db/skyhold.d/00-skyhold-power <<'EOF'
# Skyhold appliance (setup-x86-host.sh): the desktop never blanks, locks or suspends.
[org/gnome/desktop/session]
idle-delay=uint32 0

[org/gnome/desktop/screensaver]
lock-enabled=false

[org/gnome/settings-daemon/plugins/power]
sleep-inactive-ac-type='nothing'
sleep-inactive-battery-type='nothing'
EOF
	dconf update
	echo "  GNOME defaults: no blanking, lock or idle suspend"
else
	echo "  no dconf (no GNOME): nothing to do"
fi

step "Journal: persistent, capped at 200 MB"
install -d /etc/systemd/journald.conf.d /var/log/journal
cat >/etc/systemd/journald.conf.d/10-skyhold.conf <<'EOF'
[Journal]
Storage=persistent
SystemMaxUse=200M
EOF
systemctl restart systemd-journald

step "SSH: key-only for $ADMIN_USER from private addresses"
if [[ ! -s "/home/$ADMIN_USER/.ssh/authorized_keys" ]]; then
	echo "  skipped: /home/$ADMIN_USER/.ssh/authorized_keys is empty; add a key first or you will be locked out" >&2
else
	sed "s/\bhub@/$ADMIN_USER@/g" "$HERE/sshd-skyhold.conf" >/etc/ssh/sshd_config.d/10-skyhold.conf
	sshd -t
	systemctl reload ssh
	[[ -f /etc/nftables.conf.orig ]] || cp /etc/nftables.conf /etc/nftables.conf.orig
	install -m 0755 "$HERE/nftables.conf" /etc/nftables.conf
	nft -c -f /etc/nftables.conf
	systemctl enable --now nftables >/dev/null
	systemctl restart nftables
fi

step "Kiosk service"
install -d -m 0755 /etc/skyhold /usr/local/libexec/skyhold
install -m 0755 "$HERE/../kiosk-session" /usr/local/libexec/skyhold/kiosk-session
# Reference copies of every settings file, with every key documented and commented out; they are
# refreshed on each run. The live files below are created from them once and never overwritten.
install -d -m 0755 /etc/skyhold/examples
install -m 0644 "$HERE/../kiosk.example.env" /etc/skyhold/examples/kiosk.env
install -m 0644 "$HERE/../secrets.example.env" /etc/skyhold/examples/secrets.env
install -m 0644 "$HERE/../config.example.jsonc" /etc/skyhold/examples/config.jsonc
ENV=/etc/skyhold/kiosk.env
[[ -f $ENV ]] || install -m 0644 "$HERE/../kiosk.example.env" "$ENV"
# set_key KEY VALUE [replace]: add KEY if missing; replace an existing value only if asked.
set_key() {
	if grep -q "^$1=" "$ENV"; then
		[[ ${3:-} == replace ]] && sed -i "s|^$1=.*|$1=$2|" "$ENV"
	else
		echo "$1=$2" >>"$ENV"
	fi
	return 0
}
# Pin sway to the boot GPU (the one driving the outputs) on hybrid-graphics laptops.
for c in /sys/class/drm/card[0-9]; do
	[[ "$(cat "$c/device/boot_vga" 2>/dev/null)" == 1 ]] && set_key WLR_DRM_DEVICES "/dev/dri/$(basename "$c")"
done
# The hub's output: the option, else the first connected external output (not the laptop's own
# eDP/LVDS/DSI panel). sway names outputs like the DRM connector without the card prefix.
if [[ -n $OUTPUT ]]; then
	set_key SKYHOLD_OUTPUT "$OUTPUT" replace
elif ! grep -q '^SKYHOLD_OUTPUT=' "$ENV"; then
	for c in /sys/class/drm/card[0-9]-*; do
		name="${c##*/card[0-9]-}"
		[[ "$(cat "$c/status" 2>/dev/null)" == connected ]] || continue
		[[ $name == eDP-* || $name == LVDS-* || $name == DSI-* ]] && continue
		[[ $name == Unknown-* || $name == Virtual-* || $name == Writeback-* ]] && continue
		set_key SKYHOLD_OUTPUT "$name"
		break
	done
fi
if [[ -n $TRANSFORM ]]; then
	set_key SKYHOLD_TRANSFORM "$TRANSFORM" replace
else
	set_key SKYHOLD_TRANSFORM normal
fi
# Maintenance escape hatch: the key ends the kiosk and leaves a console login on tty1. Set it empty
# in kiosk.env to bind nothing.
set_key SKYHOLD_EXIT_KEY ctrl+shift+Escape
echo "  host settings ($ENV, values set):"
grep -E '^[A-Z_]+=' "$ENV" | sed 's/^/    /'
# Secrets and service URLs: root-only plaintext, read by systemd when it starts the unit (ADR-028).
if [[ ! -f /etc/skyhold/secrets.env ]]; then
	install -m 0600 -o root -g root "$HERE/../secrets.example.env" /etc/skyhold/secrets.env
	echo "  created /etc/skyhold/secrets.env (root only; every key commented out)"
fi
chmod 0600 /etc/skyhold/secrets.env
chown root:root /etc/skyhold/secrets.env
# Credential store key (ADR-014): 32 random bytes sealed by systemd-creds with the TPM2 and the
# host key, or the host key alone where there is no TPM2. The unit loads it with
# LoadCredentialEncrypted=skyhold.credkey. Created once and never replaced: a new key would
# make the stored credentials unreadable (the hub then keeps the old store aside).
CREDKEY=/etc/credstore.encrypted/skyhold.credkey
if [[ ! -f $CREDKEY ]]; then
	install -d -m 0700 -o root -g root /etc/credstore.encrypted
	head -c 32 /dev/urandom | systemd-creds encrypt --name=skyhold.credkey - "$CREDKEY"
	chmod 0600 "$CREDKEY"
	echo "  created $CREDKEY (credential store key, sealed by systemd-creds)"
fi
# Admin remote TLS (ADR-031): a self-signed certificate for the host name, <host>.local and the
# current addresses, created once and never replaced. The key is readable by the kiosk group only.
# Its SHA-256 fingerprint is shown under Settings › System › Advanced › Admin remote.
TLS=/etc/skyhold/admin-tls
if [[ ! -f $TLS/cert.pem || ! -f $TLS/key.pem ]]; then
	install -d -m 0750 -o root -g skyhold "$TLS"
	san="DNS:$(hostname),DNS:$(hostname).local,DNS:localhost,IP:127.0.0.1"
	for ip in $(hostname -I 2>/dev/null); do
		[[ $ip == *:* ]] && continue
		san+=",IP:$ip"
	done
	openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 3650 \
		-subj "/CN=$(hostname).local" -addext "subjectAltName=$san" \
		-keyout "$TLS/key.pem" -out "$TLS/cert.pem" 2>/dev/null
	chown root:skyhold "$TLS/key.pem" "$TLS/cert.pem"
	chmod 0640 "$TLS/key.pem"
	chmod 0644 "$TLS/cert.pem"
	echo "  created $TLS (admin remote certificate, $(openssl x509 -in "$TLS/cert.pem" -noout -fingerprint -sha256 | cut -d= -f2))"
fi
# Host configuration (MQTT, plugin instances), in the kiosk user's data directory.
if [[ ! -f /var/lib/skyhold/data/config.jsonc ]]; then
	install -m 0640 -o skyhold -g skyhold "$HERE/../config.example.jsonc" /var/lib/skyhold/data/config.jsonc
	echo "  created /var/lib/skyhold/data/config.jsonc (every plugin instance disabled)"
fi
# Check the generated sway configuration before it is used at boot.
(
	set -a
	. "$ENV"
	set +a
	/usr/local/libexec/skyhold/kiosk-session --print-config
) >/run/skyhold-sway.check
chmod 0644 /run/skyhold-sway.check
# sway starts a backend even to validate, and refuses to without XDG_RUNTIME_DIR: give the check
# its own runtime directory and the headless backend, with no display or input devices.
check_runtime="$(mktemp -d)"
chown skyhold: "$check_runtime"
chmod 0700 "$check_runtime"
if ! runuser -u skyhold -- env -u DISPLAY -u WAYLAND_DISPLAY XDG_RUNTIME_DIR="$check_runtime" \
	WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 \
	sway --validate --config /run/skyhold-sway.check >/dev/null 2>&1; then
	rm -rf "$check_runtime"
	echo "  the generated sway configuration is invalid: see /run/skyhold-sway.check" >&2
	exit 1
fi
rm -rf "$check_runtime" /run/skyhold-sway.check
install -m 0644 "$HERE/../skyhold-kiosk.service" /etc/systemd/system/skyhold-kiosk.service
systemctl daemon-reload
if ((ENABLE_KIOSK)); then
	# Never disable the desktop without a built, installed app to boot into.
	[[ -x /opt/skyhold/skyhold && -f /opt/skyhold/app/apps/shell/dist/main.mjs &&
		-f /opt/skyhold/app/apps/ui/dist/index.html ]] ||
		{ echo "  no built application in /opt/skyhold: build, run install-from-source.sh, then rerun" >&2; exit 1; }
	systemctl disable --quiet gdm3.service 2>/dev/null || true
	systemctl enable --quiet skyhold-kiosk.service
	systemctl set-default graphical.target >/dev/null
	echo "  kiosk enabled: reboot to start it (the desktop display manager is disabled)"
else
	echo "  installed, not enabled (rerun with --enable-kiosk to boot into the hub)"
fi
echo
echo "Done."
