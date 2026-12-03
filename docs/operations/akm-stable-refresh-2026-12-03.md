# Stable AKM refresh — December 3, 2026

Scope: update AKM and finish the keep-alive simplification for 0.4.1201-beta.
The npm `latest` tags were checked directly; newer alpha packages on `next`
are excluded. Existing OpenCode 2.2.6 remains held pending the background-agent
upgrade investigation. No vendor patches or incompatible dependency overrides
are introduced.

| Input | Previous | Selected stable |
| --- | --- | --- |
| AKM CLI and Web | 0.10.261135 | 0.10.261138 |
| OpenCode, Claude and Codex AKM plugins | 0.10.261141 | 0.10.261201 |
| Native marketplace commit | bb643c425870905e450699c7099a084e838dfb6a | 25c02d08810ba5491464ab52ee8c6e2d027dd6dc |

The downloaded native marketplace archive has SHA-256
`35881c88c73511bcb7242cc6e95a3bf2019d355f7e38ded49c4262e85e2cca91`.
Both native manifests report 0.10.261201, and their published bundled CLI is
0.10.261138. The npm OpenCode plugin and Web package require that exact CLI.
The lockfile update changes only those three package resolutions.

## Upstream review

The [CLI comparison](https://github.com/itlackey/akm/compare/v0.10.261135...v0.10.261138)
includes bundle path/origin fixes, project rule selection, native Web theming,
an index-build race fix, BOM-prefixed configuration support, and classified
command/migration failure reporting. These remain native AKM capabilities;
fhold does not add wrappers or a parallel configuration layer for them.

The [plugin comparison](https://github.com/itlackey/akm-plugins/compare/v0.10.261141...v0.10.261201)
updates CLI pins and identifies the invoking harness to AKM. No changes to
fhold's hook registration or native consent are required. The OpenCode plugin
still declares SDK 2.1.4 / Effect 4.0.1 peers; fhold retains its existing
OpenCode 2.2.6 / Effect 4.1.0 integration, subject to actual native image tests.

## Verification and release scope

Frozen installation and 92 focused activity/harness tests passed after the
update. Raw audit remains visible; the reviewed gate passes with the existing
25 explicitly approved source advisory IDs. This update does not resolve those
upstream constraints or expand their exceptions. The separately approved image
exceptions and mandatory image scans remain in effect.

Keep-alive simplification already passed the full local suite, native Claude/
Codex activity and consent checks, all three AKM harnesses, and the real
OpenCode unload/replacement endurance regression before this dependency update.
Those receipts establish the refactor, not the new package qualification.
The final stamped candidate must pass canonical source, native image, browser,
AKM harness, scheduler/provider, recovery and final CLI/Admin artifact gates.
Publish those retained artifacts without rebuilding after the merge.

The last public release is 0.4.1115-beta. Runtime input comparison identifies
changes to Assistant, Guardian, Portal and the desktop extension since that
release, including the unpublished 0.4.1116 dependency/Admin candidate. Therefore
this release uses the full scope: AIO and Slim on both native architectures,
Guardian, Portal, Linux CLI/Admin and the extension. It does not deploy to any
existing instance.
