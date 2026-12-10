# Probe: Node.js permission model in utility processes

Checks whether an Electron `utilityProcess` honours `--permission`, `--allow-fs-read` and
`--allow-fs-write` ([ADR-012](../../../../docs/adr/ADR-012-plugin-hosting.md), restrictions).
Re-run it on every Electron major upgrade:

```sh
node apps/shell/probes/utility-permission/run.mjs
```

It needs a display, like the shell. Results are recorded in ADR-012.
