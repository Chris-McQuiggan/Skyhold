# ADR-032: The skyhold-system Helper

## Status

Accepted

Date: 2026-11-26

## Context

Design 7.2 names a small privileged helper reached over a Unix socket, with a narrow allowlist of
operations and minimal privileges under systemd. Updates (ADR-026), reboot, journal reading and
kiosk display settings need root. Production hosts have no separate Node.js; Node.js cannot read a
Unix socket peer's credentials without a native module, so socket permissions are the
authentication. Display power goes through sway's IPC as the kiosk user (ADR-027), and restarting
Skyhold is the shell exiting under `Restart=always`, so neither needs the helper.

## Decision

1. **A socket-activated root service** ([`apps/system`](../../apps/system/), units in
   [`apps/system/deploy`](../../apps/system/deploy/)). `skyhold-system.socket` listens on
   `/run/skyhold-system/socket` (`root:skyhold`, 0660); the service runs as root on connection
   and exits when idle. The kiosk unit never runs as root.
2. **Runtime:** the packaged Electron's Node.js (`ELECTRON_RUN_AS_NODE=1`) running a bundled,
   root-owned `helper.mjs`, with Node.js built-ins only.
3. **Protocol** ([`server.ts`](../../apps/system/src/server.ts)): one JSON request and reply per
   line, `{ "op", "args" }`. Over 4 KB, unknown operations or invalid arguments are refused. Each
   request is journaled with its operation and outcome. Arguments have fixed patterns; the helper
   never takes a command, and the only path it accepts is a GPU device it checks itself.
4. **Operations** ([`operations.ts`](../../apps/system/src/operations.ts)), the whole allowlist:

   | Operation         | What it does                                                                                                                                                                    |
   | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `system.reboot`   | `systemctl reboot`                                                                                                                                                              |
   | `logs.journal`    | `journalctl` for the kiosk and helper units, since a time, at most 5000 lines, JSON                                                                                             |
   | `update.install`  | Copies the package into root-only `/var/lib/skyhold-system/packages` (refusing links), re-checks signature and hash, refuses a version not newer, `apt-get install --no-remove` |
   | `update.rollback` | Reinstalls the kept previous package (ADR-026)                                                                                                                                  |
   | `update.status`   | Kept versions and the last install's outcome                                                                                                                                    |
   | `kiosk.read`      | `kiosk.env` values, GPUs and connectors from `/sys/class/drm`, the open test and the last outcome                                                                               |
   | `kiosk.try`       | Rewrites only the given keys, keeps the confirmed file aside, opens a test, restarts the kiosk                                                                                  |
   | `kiosk.report`    | The hub reports what sway shows on the configured output                                                                                                                        |
   | `kiosk.confirm`   | Keeps the change                                                                                                                                                                |
   | `kiosk.revert`    | Restores the confirmed file and restarts the kiosk                                                                                                                              |

5. **Kiosk settings.** Only `WLR_DRM_DEVICES`, `SKYHOLD_OUTPUT`, `SKYHOLD_TRANSFORM`,
   `SKYHOLD_MODE`, `SKYHOLD_SCALE`, `SKYHOLD_TOUCH_CALIBRATION`, `SKYHOLD_EXIT_KEY`,
   `SKYHOLD_SWAY_DEBUG` and `SKYHOLD_NOTICE` can be written; `SKYHOLD_COMMAND` is shown but
   never written. Values exclude quotes, `$`, backslashes and newlines. The GPU must be a
   kernel-listed `/dev/dri/cardN` with connectors; the output a connected connector of it; the mode
   one of its resolutions; the scale must leave at least 480 logical px on the short side.
6. **Test, then keep or revert.** After `kiosk.try` the hub has 90 s to start and report, then the
   administrator 120 s to confirm (time to sign in again). Otherwise, or on request, the helper
   restores the confirmed file and restarts the kiosk, recording the reason, the changes, what the
   hub saw and the last 8 journal lines. While a test is open the helper stays up and keeps
   `/var/lib/skyhold-system/kiosk-trial.open`; the kiosk unit's `ExecStartPre` starts the helper
   when it exists, so a reboot cannot leave untested settings. Changing the GPU needs re-auth.
7. **Hardening:** `NoNewPrivileges`, `ProtectHome`, `PrivateTmp`, `ProtectKernelTunables`,
   `ProtectKernelModules`, `ProtectControlGroups`, `RestrictAddressFamilies=AF_UNIX`,
   `SystemCallArchitectures=native`, and `ReadWritePaths` limited to what `apt-get` and the kiosk
   file need (`MemoryDenyWriteExecute` is off for V8).
8. **The hub's side** is the [`linux-kiosk` adapter](../../apps/shell/src/platform/linux-kiosk.ts);
   `dev-stub` answers in development.

## Consequences

### Benefits

- One small, reviewable root component with a fixed operation list, tested in CI.
- No root process runs while nothing is asked of it (except during a kiosk test).
- The administrator can change display settings remotely, and a mistake undoes itself.

### Costs

- Electron's binary runs as root for the helper: more attack surface than a small native binary.
- Any process running as the kiosk user can call the helper; that user already runs the hub.
- `apt-get` under strict sandboxing needs care that only the appliance can confirm.
- Every kiosk test restarts the kiosk and signs the administrator out.

## Alternatives Considered

### polkit rules and oneshot units

No daemon code, but spreads the privileged surface across polkit rules and unit templates, and
journal access would need `systemd-journal` (every log on the host).

### A helper in Python or shell

Python is not on every minimal install; shell is hard to make safe with arguments and JSON.

### A native helper (Go, Rust or C)

Smallest root footprint and could read peer credentials, but adds a toolchain and language.
