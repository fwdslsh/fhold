# Dependency review, December 9, 2026

Full dependency batch: AKM, native harnesses, workspace manifests, container
bases, scheduler, CI actions and the image scanner. npm `latest` tags were
checked directly; AKM's `latest` and `next` both name the selected stable
release. No vendor patches or incompatible overrides are introduced.

| Component | Previous | Selected |
| --- | --- | --- |
| AKM CLI and Web | 0.10.261138 | 0.10.261201 |
| OpenCode, Claude and Codex AKM plugins | 0.10.261201 | 0.10.261204 |
| Native marketplace commit | 25c02d08810ba5491464ab52ee8c6e2d027dd6dc | c9204d52a16f8befe56a8745efbd469e78255b63 |
| Claude Code | 2.1.332 | 2.1.337 |
| Codex | 0.172.0 | 0.175.0 |
| Playwright and playwright-core | 1.65.1 | 1.65.2 |
| MCP client/server SDK | 2.4.0 | 2.5.0 |
| Slack Bolt | 5.1.0 | 5.2.0 |
| jose | 6.2.18 | 6.3.1 |
| tar | 8.1.1 | 8.1.6 |
| Electron | 45.5.0 | 45.7.0 |
| Biome | 2.6.9 | 2.6.10 |
| Node (Assistant and Portal) | 26.13.1 | 26.15.0 |
| Go (scheduler build) | 1.27.4 | 1.27.5 |
| Supercronic | 0.2.51 | 0.2.52 |
| Trivy | 0.76.2 | 0.77.0 |
| actions/setup-node | 7.1.0 | 7.2.0 |
| docker/login-action | 4.7.0 | 4.8.0 |
| docker/setup-docker-action | 5.6.0 | 5.7.0 |
| sigstore/cosign-installer | 4.1.2 | 4.1.4 |

Claude Code follows its npm `latest` tag, as in earlier reviews; its separate
`stable` tag still names 2.1.332.

The native marketplace archive for tag v0.10.261204 has SHA-256
`a28e3d8d646b1f83eb1a512c1e7f9b940575d79043f3f870cc4f989f3fdd5690`. Both native
manifests report 0.10.261204 and their bundled CLI is 0.10.261201. The npm
OpenCode plugin and Web package require that exact CLI.

## Upstream review

- The [AKM CLI comparison](https://github.com/itlackey/akm/compare/v0.10.261138...v0.10.261201)
  moves the migrator into core and **removes the separate `akm-migrate`
  binary**. The image no longer links it. fhold already uses
  `akm migrate status|apply`, which remain; they were run against 0.10.261201.
  The release also reworks bundle sync and git bundle layout
  (`$DATA/bundles/<name>`), which `akm migrate` reports and applies. These are
  native AKM behaviour; fhold adds no wrapper.
- `akm migrate` now **skips** a version 4 task in a read-only bundle
  (`read-only-source`) instead of reporting it as a blocker. Startup migration
  therefore succeeds and the instance is no longer marked degraded with "AKM
  migration needs attention" for that case; the file itself is left unchanged.
  The image upgrade smoke asserts the new report. fhold's degraded path for a
  failed migration keeps its source test.
- The [plugin comparison](https://github.com/itlackey/akm-plugins/compare/v0.10.261201...v0.10.261204)
  only pins the new CLI. The OpenCode plugin still declares SDK 2.1.4 /
  Effect 4.0.1 peers.
- Codex 0.175.0 restricts `-c/--config` to legacy keys and removes
  `codex cloud`/`codex apply`. fhold's remote setup runs
  `codex -c sandbox_mode="…" sandbox /usr/bin/true`; this was run on 0.175.0
  and still accepts valid modes and rejects invalid ones.
- MCP SDK 2.5.0 adds a text block to tool results that carry
  `structuredContent` without `content`. Guardian already returns both, so its
  results are unchanged. The SDK's new `@opentelemetry/api` dependency stays off.
- jose 6.3 adds key import formats; Electron 45.6/45.7 update Chromium with
  upstream security backports. Slack Bolt 5.2.0 refreshes its Web API
  dependency to 8.7.0.

## Operating-system packages

PR CI's image scan rejected a newly fixable high glibc advisory
(CVE-2026-136270) in the Ubuntu 24.04 Assistant base: a cached layer still had
`libc6` 2.39-0ubuntu8.12. The runtime base now requires 2.39-0ubuntu8.13 or
later, as Guardian already requires its fixed Debian packages. The check also
rebuilds the stale cached layer.

## Holds and deferred updates

- **OpenCode CLI/client/plugin remain at 2.2.6** (npm `latest` is 2.5.0) by the
  existing owner hold pending the async/cancellation work (#122). Effect stays
  at 4.1.0, aligned with that SDK (4.2.1 is available).
- Bun 1.4.5, npm 12.2.3, MCPB 2.1.2, Discord.js, TypeScript, Azure SDKs, Node
  types, Unify and the remaining GitHub Actions are already current.
  electron-builder 26.18.1 and electron-updater 6.8.12 remain ahead of their
  npm `latest` tags.
- `bun update --recursive` was tried and rejected: to satisfy
  electron-builder's `~7.7.3` range it collapsed every `semver` consumer from
  7.8.5 to 7.7.4, and npm tooling's `glob` from 13.0.6 to 13.0.5. The lockfile
  therefore resolves only the changed manifests.
- The approved Zod/glob/minimatch/tar audit exceptions are unchanged; no new
  advisory appears.

## Verification and release scope

This changes Assistant AIO/Slim, Guardian, Portal, Admin, the desktop extension
and CI inputs, so final qualification needs all eight native image jobs. No
release version or live deployment is changed here.

### Local development evidence (Linux amd64)

- Bun 1.4.5 regenerated the lockfile and frozen installation passed. OpenCode
  and Effect records are unchanged; the only other movement is undici hoisting
  at identical versions.
- Type checks, lint (existing warnings), CLI build, Electron bundle and the
  documentation test/check passed. The reviewed audit passed; the raw audit
  lists only the 31 already-approved advisories.
- Full source suite with socket fixtures: no failures caused by the update.
  Five tests fail when `node` on PATH is a Bun shim; with native Node they pass,
  on this branch and on `main` alike.
- Built AIO, Slim, Guardian and Portal. Assistant smokes passed on AIO and Slim,
  including native AKM recall in OpenCode, Claude Code and Codex, AKM Web
  browser/auth checks, the populated upgrade with AKM's new migration report,
  the native scheduler and keyring. Guardian and Portal smokes passed.
- `codex -c sandbox_mode="…" sandbox /usr/bin/true` behaves as before on 0.175.0.

Native ARM64, image scans, keep-alive suites and the remaining release gates
come from PR CI.
