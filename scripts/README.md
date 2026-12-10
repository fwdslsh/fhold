# Scripts

Only a small script surface remains active.

| Script | Purpose |
|---|---|
| `dev-setup.sh` | Materialize an isolated `.dev` home for the stack |
| `release-version.mjs` | Validate `X.Y.MMNN` release versions and precedence |
| `set-version.mjs` | Stamp package/Compose versions using the shared release contract |
| `bump-release.mjs` | Stamp the complete product release |
| `smoke-image.sh` | Assert image startup and runtime security boundaries |
| `smoke-environment-upgrade.mjs` | Image-internal populated-home migration, native plugin refresh and scheduled-command regression; invoked by `smoke-image.sh` |
| `smoke-akm-harnesses.mjs` | Image-internal real-harness AKM hook and recall checks, without vendor credentials |
| `smoke-model-picker.mjs` | Real OpenCode browser checks for configured unknown-date models, explicit hide/show persistence and fresh-profile defaults; invoked by `smoke-image.sh` |
| `smoke-client-mcp-origin.mjs` | Real OpenCode client-MCP connections from a browser origin set with `FH_OPENCODE_CORS`: the configured origin completes the MCP tools exchange; an unlisted origin and invalid or reused tickets are refused; invoked by `smoke-image.sh` |
| `smoke-native-akm-policy.mjs` | Native custom/default/subagent context, Guardian confidentiality and native proposal extraction against a controlled model |
| `smoke-managed-policy.mjs` | Fresh image with supplied task policies; native Codex/Claude/OpenCode configuration and precedence checks |
| `smoke-recovery.mjs` | Real-image directory checkpoints, required/excluded mounts, cold replacement and offline restore; without an upgrade source or surviving home it also runs the AKM index-cache check (over Blob too), and in the directory lane the AKM harness check |
| `smoke-blob-recovery.mjs` | Standard Blob transport conformance and native recovery against Azurite or an explicitly scoped live destination |
| `smoke-admin-artifact.mjs` | Extract a freshly packaged Admin on its build runner and drive its startup journey through Playwright's Electron support |
| `test-isolate-fh-home.ts` | Force every Bun test into a throwaway `FH_HOME` |
| `cli-build.ts` | Build the shipping CLI once for the compiled-CLI tests, reusing it while the repository and Bun are unchanged |
| `validate-release-assets.mjs` | Verify the complete checksummed release set |
| `validate-admin-update-feeds.mjs` | Verify both generated Electron feeds match their exact AppImage version, architecture, size and SHA-512 |
| `provider-settings-native.test.ts` | Opt-in shipped-image native provider settings, live file watching and controlled compatible-transport regression |
| `smoke-opencode-v2-live.mjs` | Image-internal native settings and plugin hot-update checks, including atomic saves and existing-session permission changes |

## Local development

```bash
./scripts/dev-setup.sh
./scripts/dev-setup.sh --enable-addon gateway
./scripts/dev-setup.sh --enable-addon discord
bun run dev:build
```

The adjacent test files cover release stamping, asset completeness, and
deterministic control-plane wiring. Provider and AKM boundaries in
`acceptance.test.ts` are fixtures; they do not prove real-model memory or timer
execution.

## Native provider-settings regression

Build the standalone CLI from this checkout and supply an explicit locked Assistant
image already available to Docker. This opt-in test uses the current embedded
managed Compose without mount, permission, environment-path or image repairs:

```bash
bun run --cwd packages/cli build
FH_NATIVE_PROVIDER_TESTS=1 \
FH_NATIVE_PROVIDER_CLI=/absolute/path/to/packages/cli/dist/fhold-cli \
FH_NATIVE_PROVIDER_IMAGE=namespace/fhold-assistant:locked-tag \
  bun test scripts/provider-settings-native.test.ts
```

It creates a disposable home and a non-root controlled HTTP fixture container on
the normal isolated Assistant network. It checks endpoint add/edit, Assistant-network
model discovery, exact no-tool responses, explicit default selection, native file
watching without reload or container/process restart, no pending restart, normal
restart persistence, non-destructive disabling and exact credential removal.
For the OpenCode 2 candidate it also checks provider/model changes in global and
workspace scopes, shell/agent/command edits, native permission evaluation on an
existing session, and plugin addition/source replacement/options/removal with
cleanup.
File replacements use ordinary atomic saves; no test-only mount repair occurs.
Managed policy and unrelated credentials must remain intact. It stops the generated
stack normally and removes only its own HTTP fixture container; generated homes
and evidence remain under the printed temporary path. This qualifies the shipped
native API/SDK and compatible HTTP transport, not vendor entitlement or actual
Ollama, LM Studio or llama.cpp engines. It is disabled in the ordinary source suite.

## Assistant CI lanes

`node scripts/smoke-keyring.mjs IMAGE` verifies the native encrypted OS keyring
through non-root clients and an OpenCode tool, restart/replacement, wrong/missing
unlock secrets and an arbitrary runtime UID. It uses disposable volumes and
synthetic credentials, cleans them up, and also runs in the image lifecycle lane.

`node scripts/smoke-assistant-ci.mjs fhold/assistant:<candidate>` runs the essential
native release suites in three bounded lanes after preparing the CLI and local image alias.
Each suite owns separate disposable fixtures; no native observation window is
shortened. `FH_CI_LOG_DIR` selects the private log/timing directory. A lane failure
stops that lane, waits for the others, and fails the run. Only a complete passing
inventory produces a passing timing report. GitHub uploads logs even on failure.
Cancellation terminates every lane's process group; use a disposable Docker host because
forced cancellation can interrupt a suite's normal container cleanup.

Add `--endurance` for extended idle/unload and historical import cases in two lanes. The
weekly/manual `assistant-endurance.yml` runs this profile against published images
on native x64/ARM64 without rebuilding them. Run affected endurance cases when
changing that behavior; unrelated releases do not wait for the weekly workflow.
For keep-alive alone, `node scripts/smoke-keepalive.mjs IMAGE` exercises core native
activity and real cron ticks; add `--endurance` for extended unload/disable cases.

Release stamping accepts `SCOPE=full`, `tools`, or comma-separated image names
(`assistant`, `guardian`, `portal`). For example, an AKM-only release uses
`SCOPE=assistant VERSION=<new-version> STAMP=true bun scripts/bump-release.mjs`,
then `bun install --lockfile-only`. Unselected package versions and Compose defaults
remain pinned to their last published releases. `ci-scope.mjs` proves their source
and resolved dependencies have not changed since those tags before qualification
or publication; it fails instead of silently omitting a changed component.

## Real-provider acceptance

Build runtime images with the version from the root `package.json`, then run
`bun run admin:e2e` with provider authentication and
`FH_ADMIN_E2E_KEEP_RUNNING=true`. Pass its exact retained private home to
`FH_LIVE_TEST_HOME` and an optional private output path to
`FH_LIVE_TEST_REPORT`, then execute:

```bash
FH_LIVE_TEST_HOME=/absolute/path/to/disposable-e2e/home \
FH_LIVE_TEST_REPORT=/absolute/path/to/private/live-report.json \
  bun run packages/guardian/scripts/live-acceptance.ts
```

The runner lives beside Guardian's private MCP client dependency. It verifies native Guardian interactions and natural-language task
creation and real timer history/output, recall after update/restart, MCP policy
boundaries, resumable job and identity isolation, explicit permission approval
with cross-identity rejection, and credential rotation.
Guarded remote and scheduled sessions are excluded from automatic capture.
It refuses normal operator projects and non-loopback fixtures.

The runner retains the test home and report, closes MCP clients, and attempts
to pause its generated task. It does not stop the stack or erase secrets.
`directModelRequests` excludes background memory and scheduled requests, so
allow budget headroom and stop the exact test stack after review. See the
[testing workflow](../docs/technical/testing-workflow.md) for version-matching
build commands, private-home setup, cleanup, and verification limits.
