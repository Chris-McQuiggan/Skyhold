#!/usr/bin/env bash
# Development environment setup for Skyhold on Debian 13 (native or WSL2).
#
#   scripts/setup-dev.sh           install what is missing (asks for sudo for system packages)
#   scripts/setup-dev.sh --check   report what is missing; change nothing
#
# Safe to run repeatedly. It installs: Electron's runtime libraries and a font (apt), checks
# Node.js 26, installs the pnpm version pinned in package.json, runs `pnpm install` (which also
# downloads Electron), and finally checks that Electron can load its libraries.
set -euo pipefail

CHECK_ONLY=0
[[ "${1:-}" == "--check" ]] && CHECK_ONLY=1

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# Electron runtime libraries (docs/environment.md). GTK 3 brings glib, atk, cairo, pango, cups
# and the X extension libraries with it. Mesa's libGL and libEGL let Chromium start its GPU
# process (on WSL through WSLg); without them it falls back to software rendering. libpulse0 lets
# Chromium play sound through PulseAudio (on WSL, WSLg's server); without it Chromium uses ALSA,
# which has no output device under WSL, so alarms are silent.
APT_PACKAGES=(libgtk-3-0t64 libnss3 libgbm1 libasound2t64 libpulse0 libxss1 libxkbcommon0 libgl1 libegl1 fonts-dejavu-core)
NODE_MAJOR=26

ok() { printf '  \033[32mok\033[0m       %s\n' "$1"; }
todo() { printf '  \033[33mmissing\033[0m  %s\n' "$1"; }
fail() { printf '\033[31m%s\033[0m\n' "$1" >&2; exit 1; }
problems=0

if ((CHECK_ONLY)); then echo "Skyhold development setup (check only)"; else echo "Skyhold development setup"; fi

# 1. Operating system ------------------------------------------------------------------------
if [[ -r /etc/os-release ]] && . /etc/os-release && [[ "${ID:-}" == "debian" || "${ID_LIKE:-}" == *debian* ]]; then
	ok "Debian-based system (${PRETTY_NAME:-unknown})"
else
	fail "This script supports Debian-based systems only. See docs/environment.md for other setups."
fi
grep -qi microsoft /proc/version 2>/dev/null && ok "WSL detected: the shell window opens through WSLg"

# 2. System packages -------------------------------------------------------------------------
missing_pkgs=()
for pkg in "${APT_PACKAGES[@]}"; do
	dpkg-query -W -f='${Status}' "$pkg" 2>/dev/null | grep -q "install ok installed" || missing_pkgs+=("$pkg")
done
if ((${#missing_pkgs[@]} == 0)); then
	ok "Electron runtime libraries"
elif ((CHECK_ONLY)); then
	todo "system packages: ${missing_pkgs[*]}"
	problems=1
else
	echo "  Installing system packages: ${missing_pkgs[*]}"
	sudo apt-get update
	sudo apt-get install --yes --no-install-recommends "${missing_pkgs[@]}"
	ok "Electron runtime libraries"
fi

# 3. Node.js ---------------------------------------------------------------------------------
if command -v node >/dev/null && [[ "$(node -p 'process.versions.node.split(".")[0]')" -ge $NODE_MAJOR ]]; then
	ok "Node.js $(node -v)"
else
	todo "Node.js $NODE_MAJOR or newer (found: $(command -v node >/dev/null && node -v || echo none))"
	echo "           Install it from https://nodejs.org or with a version manager (fnm, nvm), then re-run."
	((CHECK_ONLY)) && problems=1 || exit 1
fi

# 4. pnpm at the pinned version --------------------------------------------------------------
PNPM_VERSION="$(node -p "require('./package.json').packageManager.split('@')[1]")"
if command -v pnpm >/dev/null && [[ "$(pnpm --version)" == "$PNPM_VERSION" ]]; then
	ok "pnpm $PNPM_VERSION"
elif ((CHECK_ONLY)); then
	todo "pnpm $PNPM_VERSION (found: $(command -v pnpm >/dev/null && pnpm --version || echo none))"
	problems=1
else
	echo "  Installing pnpm $PNPM_VERSION"
	if command -v corepack >/dev/null; then
		corepack enable pnpm && corepack prepare "pnpm@$PNPM_VERSION" --activate
	else
		npm install --global "pnpm@$PNPM_VERSION"
	fi
	ok "pnpm $(pnpm --version)"
fi

# 5. Workspace dependencies and Electron -----------------------------------------------------
if ((CHECK_ONLY)); then
	[[ -d node_modules ]] && ok "workspace dependencies installed" || { todo "workspace dependencies (pnpm install)"; problems=1; }
else
	echo "  Installing workspace dependencies"
	pnpm install --frozen-lockfile
	ok "workspace dependencies and Electron"
fi

# 6. Can Electron load its libraries? --------------------------------------------------------
ELECTRON="$(cd apps/shell && node -p "try { require('electron') } catch { '' }" 2>/dev/null || true)"
if [[ -n "$ELECTRON" && -x "$ELECTRON" ]]; then
	missing_libs="$(ldd "$ELECTRON" 2>/dev/null | awk '/not found/ {print $1}' | tr '\n' ' ')"
	if [[ -z "$missing_libs" ]]; then
		ok "Electron can start"
	else
		todo "libraries Electron still cannot find: $missing_libs"
		problems=1
	fi
else
	todo "Electron binary (pnpm --filter @skyhold/shell exec install-electron)"
	problems=1
fi

echo
if ((problems)); then
	((CHECK_ONLY)) && echo "Run scripts/setup-dev.sh without --check to install what is missing." || echo "Setup finished with problems; see above."
	exit 1
fi
echo "Ready. Start the app with: pnpm dev"
