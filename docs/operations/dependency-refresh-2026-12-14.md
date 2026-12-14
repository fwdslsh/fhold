# AKM dependency refresh — December 14, 2026

## Scope and publication evidence

| Component | Previous | Updated |
| --- | --- | --- |
| AKM CLI and Web | 0.10.261204 | 0.10.261206 |
| OpenCode AKM plugin | 0.10.261209 | 0.10.261212 |
| Claude Code and Codex AKM plugins | 0.10.261209 | 0.10.261212 |

The exact versions were available on npm during preparation. The Web and
OpenCode-plugin packages both depend on `akm-cli` 0.10.261206. The native
marketplace is the published `v0.10.261212` commit
`3cc3523488d7978fc0f33834434df81e508d51b8`; its archive SHA-256 is
`7587e1d3fc22902a40f1c7b0b484f768cd5358ca4ff023362ca42450f5c6d28e`.
Both native manifests report 0.10.261212 and their bundled CLI reports
0.10.261206. The Dockerfile pins that commit and checksum.

The root lockfile was regenerated with Bun 1.4.5 and verified with
`bun install --frozen-lockfile`. Only the three AKM package resolutions changed.
OpenCode CLI/client/plugin remain exactly 2.2.6, including the fhold hook
workspace's plugin dependency. The image's Claude Code, Codex, Node, Bun and
other tools retain their existing pins. The stable release is stamped 0.4.1209
with Assistant scope: Linux CLI/Admin and AIO/Slim advance; Guardian, Portal
and the extension retain stable 0.4.1208.

## Integration decisions

AKM 0.10.261205 fixes nested configuration keys and unsafe configuration writes.
0.10.261206 fixes Git-bundle branch/sync behavior, root-file classification,
index migration and forward compatibility for future state migrations. The
plugins add literal `--` argument separation and supported runtime selection.
See the upstream
[CLI changes](https://github.com/itlackey/akm/compare/v0.10.261204...v0.10.261206)
and [plugin changes](https://github.com/itlackey/akm-plugins/compare/v0.10.261209...v0.10.261212).

Fhold already runs native `akm migrate apply` before agent/task writers. That
remains responsible for the retired `index` settings and `indexRootTypes`
repair; fhold has no `index.*` settings or schema converter to replace. Native
migration status remains the diagnostic contract. No additional converter,
state compatibility layer, scheduler or bundle synchronization loop is needed.

Keep the existing startup index refresh: AKM reads do not build the index.
Keep the redaction-default merge, which preserves explicit operator settings;
the nested-key fix does not remove that requirement. Native cleanup and backup
ownership are unchanged. The upstream additions do not fix the OpenCode
contracts tracked by #116, #122 or #146.

## Verification

Use the repository's Bun 1.4.5 and a real Node executable on `PATH`. Run the
complete local stack-quality gate before pushing, including source checks,
audit with the existing approved exceptions, CLI/extension/Admin builds,
Chromium checks, shell syntax and isolated all-profile Compose validation.

Build AIO and Slim from the changed Dockerfile and lockfile, then run the
existing runtime smokes. These exercise real native plugin discovery and
recall, the five AKM tools, native extraction, AKM Web authentication/origins,
and the workspace preload boundary. Verify provider/scheduler behavior using
the existing controlled native fixture. These are disposable local x64 checks;
they do not establish ARM64 or live-instance qualification. No live assistants,
credentials, recovery settings or operator hook consent are changed.

### Local results

- Full stack-quality gate passed: type checks, 1,463 source tests (9 skipped),
  lint, standalone CLI build, extension packaging, Admin bundle, 23 Chromium
  browser tests, shell syntax, reviewed audit and all-profile Compose validation.
- `bun install --frozen-lockfile` passed. The source audit passed with the
  existing 31 approved ignores; no exception was added or broadened.
- AIO and Slim runtime smokes passed on native Linux x64. AIO's real OpenCode,
  Claude and Codex harnesses loaded AKM CLI 0.10.261206 / plugin 0.10.261212;
  Slim's real OpenCode harness loaded the same pair. Native recall, all five
  tools, extraction and native hook-consent checks passed.
- AKM Web direct/forwarded browser, authentication, readiness, Host and Origin
  checks passed in both editions. The existing operator catalog stayed intact
  across restart, and the native API and built-in skills remained available.
- Mounted AKM cache discovery and offline restart passed without downloads or
  startup installation; existing cache bytes and the native symlink survived.
- The native provider/Guardian/scheduler acceptance test passed with the
  current compiled CLI and the updated AIO image, using a controlled local
  provider fixture.

Native ARM64 checks remain release qualification, not evidence from these local
x64 runs. Keep-alive/activity, Blob and endurance coverage exclusions are
unchanged by this dependency refresh.
