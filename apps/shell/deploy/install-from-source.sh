#!/usr/bin/env bash
# Source installer for development hosts: copies a built checkout to /opt/skyhold so
# skyhold-kiosk.service can run it. A hub installed from the .deb package (ADR-026) does not
# use it.
#
#   pnpm install && pnpm build          # as the developer, in the checkout
#   sudo apps/shell/deploy/install-from-source.sh
#
# Each install goes to /opt/skyhold/releases/<commit>; /opt/skyhold/app points at the current
# one and /opt/skyhold/skyhold is the launcher the unit runs. The previous release stays for a
# rollback (ln -sfn releases/<old> /opt/skyhold/app). Application data lives in
# /var/lib/skyhold/data and is untouched.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "run as root (sudo)" >&2; exit 1; }
# The package does all of this itself, and files written here would override it (ADR-026).
if [[ "$(dpkg-query -W -f='${db:Status-Status}' skyhold 2>/dev/null)" == installed ]]; then
	echo "The skyhold package is installed: run sudo skyhold-setup instead (or remove the package first)." >&2
	exit 1
fi
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
[[ -f "$ROOT/apps/shell/dist/main.mjs" && -f "$ROOT/apps/ui/dist/index.html" && -f "$ROOT/apps/system/dist/helper.mjs" ]] ||
	{ echo "not built: run pnpm install && pnpm build in $ROOT first" >&2; exit 1; }
REV="$(git -C "$ROOT" rev-parse --short HEAD)$(git -C "$ROOT" diff --quiet || echo -dirty)"
DEST="/opt/skyhold/releases/$REV"

install -d -m 0755 /opt/skyhold/releases
rsync -a --delete --exclude .git --exclude 'test-results' --exclude 'playwright-report' \
	"$ROOT/" "$DEST/"
chown -R root:root "$DEST"
chmod -R go-w "$DEST"
ln -sfn "releases/$REV" /opt/skyhold/app.new && mv -T /opt/skyhold/app.new /opt/skyhold/app

cat >/opt/skyhold/skyhold <<'EOF'
#!/bin/sh
# Skyhold launcher (source install, see install-from-source.sh). Runs the shell with its own Electron.
APP=/opt/skyhold/app/apps/shell
ELECTRON="$(readlink -f "$APP/node_modules/electron/dist/electron")"
export SKYHOLD_DATA_DIR="${SKYHOLD_DATA_DIR:-/var/lib/skyhold/data}"
unset ELECTRON_RUN_AS_NODE
exec "$ELECTRON" "$APP" "$@"
EOF
chmod 0755 /opt/skyhold/skyhold
# The root helper (ADR-032), run by systemd through its socket as the packaged Electron's Node.js.
cat >/opt/skyhold/skyhold-system <<'EOF2'
#!/bin/sh
# skyhold-system launcher (ADR-032): the bundled helper, run by Electron as Node.js.
APP=/opt/skyhold/app
ELECTRON="$(readlink -f "$APP/apps/shell/node_modules/electron/dist/electron")"
export ELECTRON_RUN_AS_NODE=1
exec "$ELECTRON" "$APP/apps/system/dist/helper.mjs" "$@"
EOF2
chmod 0755 /opt/skyhold/skyhold-system
install -d -m 0700 /var/lib/skyhold-system
install -d -m 0750 -o skyhold -g skyhold /var/lib/skyhold/updates
install -m 0644 "$ROOT/apps/system/deploy/skyhold-system.socket" "$ROOT/apps/system/deploy/skyhold-system.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now skyhold-system.socket >/dev/null
# Electron will not run as root; check it as the kiosk user.
runuser -u skyhold -- "$(readlink -f /opt/skyhold/app/apps/shell/node_modules/electron/dist/electron)" --version >/dev/null 2>&1 ||
	echo "warning: Electron binary did not run; check $DEST/apps/shell/node_modules/electron" >&2
# Keep the two newest releases.
ls -1dt /opt/skyhold/releases/* | tail -n +3 | xargs -r rm -rf
echo "Installed $REV to $DEST"
systemctl is-active --quiet skyhold-kiosk.service && echo "Restart the hub: sudo systemctl restart skyhold-kiosk"
