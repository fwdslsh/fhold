# Dependency refresh on December 21, 2026

| Component | Previous | Updated |
| --- | --- | --- |
| Bun and Bun types | 1.4.5 | 1.5.0 |
| Node for Assistant and Portal | 26.15.0 | 26.15.1 |
| Claude Code | 2.1.337 | 2.1.354 |
| Codex | 0.175.0 | 0.179.0 |
| MCP client and server | 2.5.0 | 2.6.0 |
| Playwright and Playwright Core | 1.65.2 | 1.66.1 |
| Electron | 45.7.0 | 45.8.2 |
| Slack Bolt | 5.2.0 | 5.2.1 |
| tar | 8.1.6 | 8.1.12 |
| Biome | 2.6.10 | 2.6.11 |
| TypeScript | 7.0.2 | 7.1.2 |
| Node types | 26.6.11 | 26.6.12 |
| Docker Engine in CI | 29.9.2 | 29.10.2 |
| Docker setup action | 5.7.0 | 5.8.0 |
| Pages artifact upload action | 5.0.0 | 5.0.1 |

Bun 1.5.0 regenerated the root lockfile with `bun install` followed by
`bun update --recursive --no-cache`. Frozen installation passed. The
transitive update also refreshed Undici on each of its existing supported
major lines. Existing dependency overrides are unchanged.

The Assistant image scan found cached Ubuntu `login` and `passwd` builds
affected by CVE-2026-150246. The existing apt upgrade installs the patched
Ubuntu packages. The Dockerfile checks the fixed version or newer for both.
[Ubuntu security notice](https://ubuntu.com/security/CVE-2026-150246)

## Compatibility holds

- Keep the OpenCode CLI, client and plugin at 2.2.6 under the existing
  OpenCode hold. Upstream publishes 2.6.6. Both plugin versions pin Effect 4.1.0,
  so keep fhold's Effect at 4.1.0 as well.
  [Cancellation issue](https://github.com/fwdslsh/fhold/issues/122)
- AKM CLI and Web 0.10.261210 and plugins 0.10.261217 are already current
  on the stable channel. fHone's current published plugin is 0.0.1-beta.1.
  Go, Supercronic, npm, Trivy, Unify and the docs template are current on their
  selected lines.
- Electron Builder 26.18.1 and Electron Updater 6.8.12 remain on their
  supported lines. The source audit reports `plist` 3.1.0 and 3.1.1, whose
  installed sources use the XML parser and lack the binary parser named in
  the advisory. The advisory range still includes them. Builder and its
  dependencies require the 3.x line, including in the published 27 prerelease.
  The temporary source-audit exception covers this advisory and is documented
  in the [release runbook](release.md#current-advisory-exceptions).
  [GitHub advisory](https://github.com/advisories/GHSA-rwwr-mcmf-whxp)

## Local verification

- Frozen install, type checks, lint, shell syntax, and isolated all-profile
  Compose validation passed with Bun 1.5.0 and Node 26.15.1.
- The source suite passed 1,516 tests with 10 opt-in tests skipped. All 23 Admin
  Chromium tests passed. The CLI and Claude extension built, Linux x64 Admin
  packaging succeeded, and the docs tests, check, and build passed.
- Local Linux x64 AIO, Slim, Guardian, and Portal builds and runtime smokes
  passed. Assistant testing covered the bundled native harnesses and AKM Web,
  offline cache reuse, controlled native provider settings, and fHone pairing
  with a single-use code.
- Trivy passed the critical and fixable high gates for all four images under
  the existing exceptions. Both rebuilt Assistant editions contain the
  patched Ubuntu `login` and `passwd` packages.
- The source audit gate passes with the documented `plist` exception. The
  raw audit continues to report the advisory.
  Native ARM64 and hosted CI remain to be verified.
