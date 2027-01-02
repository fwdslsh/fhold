# Changelog

## Unreleased

## 0.5.0-beta.4 — Assistant management in Admin

- Admin lists assistants across connected hosts. See observed health, which
  service needs attention, current image and update target. Pin assistants
  and open OpenCode, view logs, start, or update from the list where supported.
- Switch models from connected providers on Overview. Manage providers and
  custom models in System.
- Set up tasks and decide whether the assistant may run the exact script from
  the task editor. Manage and rotate credentials separately.
- Simplify remote pairing, app setup, deployment controls and backup recovery.
  Codex pairing shows the pairing code and a locally rendered QR.
- Assistant includes AKM CLI and Web 0.10.270102 and OpenCode plugin 0.10.270104.
  AIO includes the matching Claude Code and Codex plugins. Codex may ask you
  to review the new project-rule hooks before recall resumes. Updated Claude Code,
  Codex, Discord.js, Electron and tar. OpenCode remains at 2.2.6.
  [AKM release](https://github.com/itlackey/akm/releases/tag/v0.10.270102) ·
  [Plugin release](https://github.com/itlackey/akm-plugins/releases/tag/v0.10.270104)

Includes Assistant AIO, Assistant Slim, Guardian and Portal images for Linux
amd64 and arm64, plus Linux CLI and Admin downloads and the Claude Desktop
extension.

## 0.5.0-beta.3 — Assistant health and keep-alive ownership

- AKM Web RPC health belongs to the managed OpenCode server. Standalone
  OpenCode commands can no longer create or clear its warning.
- Knowledge warnings follow the managed workspace that reported them.
- The managed server owns keep-alive coverage. Standalone OpenCode
  commands still report their own active work.

Includes Assistant AIO and Slim images for Linux amd64 and arm64, plus
Linux x64 and arm64 Admin and CLI downloads. Guardian, Portal and the Claude
Desktop extension retain `0.5.0-beta.1`.

## 0.5.0-beta.2 — Simpler Admin updates and installation

- Admin shows **Download update** and **Install update** notices while you
  use the app. Turning off automatic downloads still lets you see available
  updates and choose when to download them.
- Linux AppImage previews built with this updater can install a newer
  official release on the configured channel. The preview waits for
  **Install and restart** before replacing itself.
- **Admin settings → Updates** shows the running version, status and next
  action. Release channel and download preferences save as you change them.
  **Installation** shows the application menu status and offers a menu action
  when needed.

Includes Linux x64 and arm64 Admin and CLI downloads. Assistant AIO, Assistant
Slim, Guardian, Portal and the Claude Desktop extension retain `0.5.0-beta.1`.

## 0.5.0-beta.1 — fHone setup and Assistant reliability

- Enable fHone and pair a device from **Apps → fhone** in Admin. Admin
  selects a free loopback port for new setups, preserves existing port settings
  and asks before restarting. The bundled fHone includes optional built-in speech.
- The default OpenCode policies for Assistant and Guardian deny file reads of
  files ending in `.env` and files inside directories named `env` or `secrets`.
- `fhold-assistant --help` and `-h` print help without triggering startup.
- The host `fhold task` commands remain available. Scripts that called
  `fhold-task` inside the Assistant should use the [documented AKM replacements](https://github.com/fwdslsh/fhold/blob/0.5.0-beta.1/docs/technical/opencode-configuration.md#scheduled-work).
- Guardian waits for background subagents to report back, relays their questions
  and permission requests, and stops them when the run is cancelled. The session
  accepts a new message once they finish. Assistant and Guardian retain OpenCode 2.2.6.
- Updated compatible dependencies and Debian's password utilities in Guardian
  and Portal. The release runbook tracks the temporary `glob` exceptions.
- fhold uses standard version numbers starting with 0.5. Subsequent betas of
  0.5.0 use `0.5.0-beta.2`, `0.5.0-beta.3` and so on.

Includes Assistant AIO, Assistant Slim, Guardian and Portal images for Linux
amd64 and arm64, plus Linux CLI and Admin downloads and the Claude Desktop
extension.

## 0.4.1213 — Voice conversations with fhone

- Both Assistant editions include stable AKM CLI and Web 0.10.261210 and
  the OpenCode plugin 0.10.261217. AIO includes matching Claude Code and Codex
  plugins. This AKM release improves task template and schedule handling and
  migrates retired learning settings while preserving their effective behavior.
  Hosted Web users should update their website to `akm-web@0.10.261210`.
  [AKM release](https://github.com/itlackey/akm/releases/tag/v0.10.261210)
- Docker and SSH-Docker Assistants can host the fhone voice gateway inside
  OpenCode. Enable it in fhold Admin under **System → Remote workers**, or
  select the local Assistant during fhone desktop setup and confirm its restart.
  The gateway binds to the Docker host's loopback address and uses one-time
  device pairing. It is off by default. Configure speech services in fhone to
  start talking. [Setup guide](https://github.com/fwdslsh/fhold/blob/0.4.1213/docs/managing-fhold.md#enable-the-fhone-voice-gateway)
- The bundled fhone 0.0.1-beta.1 supports hands-free profile switching by name
  and queues replies across OpenCode conversations. Playback waits when you
  speak during the pause. The web client also has redesigned profile, audio,
  OpenCode and device settings.
  [fhone beta release](https://github.com/fwdslsh/fhone/releases/tag/v0.0.1-beta.1)
- OpenCode's private LAN pairing instructions now cover browsers and phones,
  including DNS troubleshooting. Updates refresh the managed instructions and
  preserve operator instructions and pairing helpers.
  [Installation guide](https://github.com/fwdslsh/fhold/blob/0.4.1213/docs/installation.md)
- Update compatible `semver` dependencies, including the version used by
  Portal's Slack authentication dependencies. Two Electron dependencies still
  constrain `semver` to the 7.7 series and retain the documented audit exception.

Includes Assistant AIO, Assistant Slim and Portal images plus Linux x64 and arm64
CLI and Admin downloads. Guardian remains at 0.4.1210 and the Claude Desktop
extension remains at 0.4.1208.

## 0.4.1212 — Stable AKM Web and plugin update

- Both Assistant editions include AKM CLI and Web 0.10.261208 and the
  OpenCode plugin 0.10.261215. AIO also includes the matching Claude Code
  and Codex plugins. OpenCode stays at 2.2.6.
- Websites can embed the full AKM Web application through an existing
  private OpenCode connection. [Web RPC](https://github.com/fwdslsh/fhold/blob/0.4.1212/docs/akm-web.md#experimental-embedding-through-opencode-rpc)
  remains experimental and off by default. Hosts upgrading from the beta
  should also update their website to `akm-web@0.10.261208`. Admin and
  direct Web access require no configuration changes.

Includes Linux x64 and arm64 CLI and Admin downloads plus AIO and Slim
Assistant images. Guardian remains at 0.4.1210. Portal and the Claude
Desktop extension remain at 0.4.1208.

## 0.4.1211-beta — Hosted AKM Web

- A host website can embed the full AKM Web UI in a same-origin iframe.
  Its backend uses the existing private OpenCode connection. The browser
  needs access only to the website. Drafts are isolated by mount path.
- [Experimental Web RPC](https://github.com/fwdslsh/fhold/blob/0.4.1211-beta/docs/akm-web.md#experimental-embedding-through-opencode-rpc)
  is off by default. Enabling it grants Web owner operations to callers
  with both credentials. Authorize each call on the host and keep the Web
  secret separate from the OpenCode password. Admin and direct Web access
  continue to work independently.
- Pin AKM CLI and Web to 0.10.261208-beta.1, and the OpenCode, Claude Code
  and Codex plugins to 0.10.261214-beta. OpenCode stays at 2.2.6.

Includes Linux x64 and arm64 CLI and Admin downloads and both Assistant
editions. Guardian stays at 0.4.1210. Portal and the Claude Desktop extension
stay at 0.4.1208.

## 0.4.1210 — Assistant recovery and experimental A2A

- [Experimental A2A](https://github.com/fwdslsh/fhold/blob/0.4.1210/docs/a2a.md)
  adds guarded tasks, streaming and optional HTTPS callbacks to Guardian.
  Assistants can also connect to configured peers. Both directions are
  disabled by default.

- Operators can set `FH_PRE_START_HOOK` to prepare files after recovery and
  before native services start. The hook is off by default. On failure or
  timeout, startup stops and the accepted checkpoint is preserved. Local
  edits may remain, so make the hook safe to run again.
- For directory backups, `fhold-recovery inspect --ownership` reports ownership
  records. Use [offline repair](https://github.com/fwdslsh/fhold/blob/0.4.1210/docs/assistant-recovery.md#inspect-and-repair-directory-ownership)
  only after preventing new starts and confirming that all writers have stopped.
- Update AKM CLI and Web to 0.10.261207 and the OpenCode, Claude Code and
  Codex plugins to 0.10.261213. OpenCode stays at 2.2.6.
- **Git bundle migration** — `akm bundle update` now refreshes without pushing.
  Jobs that relied on it to publish commits should explicitly run
  `akm bundle push <name>`.

This release includes Linux x64 and arm64 CLI and Admin downloads, both
Assistant editions and Guardian. Portal and the Claude Desktop extension
remain at 0.4.1208.

## 0.4.1209 — AKM refresh

Update AKM CLI/Web to 0.10.261206 and the OpenCode, Claude Code and Codex
plugins to 0.10.261212. This brings safer configuration writes, reliable Git
bundle synchronization, root-file indexing repairs and additive future state
migrations. Keep OpenCode pinned at 2.2.6. AKM's existing startup migration
handles retired index settings and affected indexes; no fhold converter is added.

Publish Linux x64/arm64 CLI and Admin, plus AIO and Slim Assistant images.
Guardian, Portal and the Claude Desktop extension retain their stable 0.4.1208
versions. Existing approved dependency exceptions remain in effect.

## 0.4.1208 — second stable release

Stable release of every component: Linux CLI and Admin, AIO and Slim Assistant,
Guardian, Portal and the Claude Desktop extension. It collects everything since
the last stable releases, 0.4.1001 and 0.4.1002. Publishing it does not upgrade
an existing instance.

### Before you upgrade from 0.4.1001 or 0.4.1002

Back up the instance first. Then check these, in this order:

- **Automatic memory turns back on if you had turned it off.**
  `assistant.automaticMemory` in `stack.json` is now ignored. Run
  `akm setup --learning off` in the Assistant to keep it off.
- **Keep-alive is now off by default,** even with `FH_KEEPALIVE_URL` set. Choose a
  mode in **System → Keep-alive** or set `FH_KEEPALIVE_MODE`; `aggressive` matches
  the old behavior. Without it, a host that scales to zero, such as Azure
  Container Apps, can stop the Assistant in the middle of a task.
- **Scheduled scripts may need changes.** The first start converts AKM version 4
  task files to version 5, where a command:
  - no longer gets `AKM_BUNDLE_DIR`, nor most other environment variables. Use
    `/stash` for the main bundle, and list any other variable the script needs
    under `inherit:` in its task file;
  - runs in `sh` even if the task said `shell: bash`. Wrap it in `bash -c '…'`.

  The Assistant's health warnings name the converted tasks until its next start.
  AKM also runs every schedule from one `akm task dispatch` row, so a script that
  lists tasks with `akm task sync --dry-run` now sees only `dispatch`; use
  `akm config get scheduler.enabled`.
- **Some homes need provider sign-in again:** those without an OpenCode database.
  The old `knowledge/secrets/auth.json` is no longer read.

Redaction of personal data and high-entropy tokens in AKM's plugin logs and memory
stays on: startup turns on `plugins.redact.pii` and `plugins.redact.highEntropy`
in AKM's config unless you have set them.

### Other breaking changes

- **CLI output:** local `status`, `logs`, `connect`, `provider`, `backup`,
  `restore` and `recovery export|preview|import` print JSON.
- **CLI options:** `backup --to` needs `--portable` or `--full`.
  `restore --from <checkpoint>` is now `recovery preview` and `recovery import`.
  `task history` needs a task id. `remote pair` is for Codex only; Claude's link
  is in `remote logs claude`. `--password-file` and `config assistant --memory`
  are gone.
- **Settings:** `FH_OPENCODE_ENV_MAP` is removed. A recovery include file must
  declare `"version": 1`.
- **Guardian:** the `fhold.catalog.get` tool, canned prompts and duplicate
  resources are removed. Usernames `constructor` and `prototype` are rejected.

### New

- **Admin:** a searchable library of assistants across local, SSH and Azure hosts,
  which connects to each one by itself; task pages with breadcrumbs; consistent
  editors; and AKM's own web interface embedded under Knowledge.
- **Slim Assistant:** an edition without Claude Code and Codex, beside AIO.
- **Backup and recovery:** checkpoint packages to export and import, and
  checkpoints staged locally before copying, which allows Azure Files. New Azure
  installs use a backup share; Blob recovery still works but is deprecated.
- **Keep-alive modes:** `off`, `confirmed`, `aggressive` and `always`.
- **AKM Web hosting:** optional, with `fhold config web`.
- **Credential keyring:** an encrypted OS keyring in the Assistant.
- **Private task credentials:** experimental and off by default; see
  [credential custody](docs/credential-custody.md).
- **Browser origins:** `FH_OPENCODE_CORS` lets a web UI on another origin use the
  Assistant's OpenCode API.
- **Doctor:** `fhold doctor` reports AKM's health, scheduled tasks and migrations.

### Fixed

- Task, provider, sign-in and pairing commands no longer recreate containers or
  apply pending settings.
- Keep-alive no longer loses track of running work after a workspace starts.
- Guardian's limit on concurrent requests covers whole streamed runs, and two runs
  can no longer start on one session.
- Portal: one Discord or Slack user's failed request no longer interrupts others.
- Two stack operations can no longer run at once.
- Startup gives AKM's migration 10 minutes instead of one and shows its notes on
  converted tasks, and a missing system file no longer stops startup.
- Admin no longer reports saved settings as waiting to be applied when none are.
- fhold says why it cannot open an install, such as a CLI older than the install, instead
  of always suggesting an empty folder.
- A fresh or restored instance is searchable without running `akm index` by hand.

### Versions

AKM 0.10.261204 with plugins 0.10.261209, OpenCode 2.2.6, Claude Code 2.1.337,
Codex 0.175.0 and Node 26.15.0. Reviewed security exceptions are listed in the
[release runbook](docs/operations/release.md#current-advisory-exceptions).

## 0.4.1207-beta — assistants connect by themselves, and a simpler release build

Publish every component: Linux CLI and Admin, AIO/Slim Assistant, Guardian,
Portal and the Claude Desktop extension.

Admin and the CLI connect to every assistant by themselves; the Connect step is
gone. Opening AI model loads the model, which can wake an idle Azure assistant.
Azure assistants read their OpenCode password from the secret the app itself is
set up to use, and report their OpenCode address as local and SSH assistants do.

Breaking: the CLI no longer accepts `--password-file`.

Fix Admin saying saved service settings are waiting to be applied when nothing
is pending. Saving a startup setting records that a restart is needed, and a
successful start, restart or update clears it.

Admin: remove the OpenCode username and password fields, since Open OpenCode
signs in by itself, and the redundant header on the Knowledge page. For local
and SSH assistants, `fhold connect opencode --show-password` still shows the
password.

Releases: one run builds, tests and publishes. Pull requests no longer hold a
runner while waiting for other checks.

## 0.4.1206-beta — release hygiene, Admin design fixes and stable AKM 0.10.261204

Publish every component: Linux CLI and Admin, AIO/Slim Assistant, Guardian,
Portal and the Claude Desktop extension. Removing the root `css-what` override
changes all of them.

Give the Assistant's startup AKM migration 10 minutes instead of 60 seconds
(#152). Moving a large git bundle between the cache and data mounts took longer
than a minute, so the migration was stopped before its scheduler step and
reported "AKM migration needs attention". A migration that hits the limit now
says so, and the next start resumes it. The Assistant's health check allows for
this: it waits up to 11 minutes for the first healthy start.

Install AKM's single `akm task dispatch` scheduler row on every Assistant start
(#153). The crontab is rebuilt at each boot, and startup wrote AKM's deprecated
per-task rows again, undoing `akm migrate apply`'s switch. Per-task rows are
removed in AKM 0.11.

Seed native plugin caches with `cp --update=none`, removing the `cp -n`
portability warning from every Assistant start (#154).

Breaking: `stack.json` no longer accepts the retired `assistant.automaticMemory`
key; remove it, or the CLI and Admin refuse the file. Recovery include files
must declare `"version": 1`, and checkpoints from releases before alpha.5 are
refused. Install, backup, restore and provider transfer no longer create, mount
or carry `knowledge/secrets/auth.json`; OpenCode keeps sign-ins in its database,
and an old file stays on disk untouched. Updates retire the empty managed files
`system/assistant/opencode.json(c)`, `system/codex/requirements.toml` and
`system/claude/managed-settings.json`: unchanged copies move to
`state/retired-managed`, and an edited copy is kept with a warning.

Scheduled tasks: `fhold task create` writes task source version 5
(`5-beta.1`) and runs scheduler sync without the `--bundle` flag AKM 0.11
removes (#156, #157). AKM now checks a task's harness when the task runs, so an
unconfigured `--harness` shows up in the first run's log. `fhold task history`
needs a task id (#158). `fhold task remove` finds tasks in AKM's configured
write bundle, new tasks no longer create an empty `knowledge/inbox/<id>`
folder, and crontab updates are written atomically.

Guardian: the limit of 32 concurrent requests covers the whole of a streamed
agent run, and audit entries record its real duration and status. Two
simultaneous runs on one session can no longer both start. Workspace text
search tolerates unreadable files and very large result sets. When Guardian
cannot check an accepted job, it reports the job as still running instead of
failed. Identity maps are sorted, and the usernames `constructor` and
`prototype` are rejected, as in the CLI. The `opencode/big-pickle` moderator
setting is no longer treated as unset. The Guardian image no longer makes its
whole home directory world-writable.

Portal: one Discord or Slack user's failed request no longer interrupts other
users of the same credential, and Discord keeps a partial answer above a
failure message, as Slack does.

Assistant: startup seeds only operator config and knowledge files, so a missing
release-owned system file no longer stops it. The stop grace covers the writer
stop and final recovery checkpoint plus a margin: 300 seconds with recovery on,
310 with AKM index capture. `keepalive.json` stores credential file paths, not
Authorization values, and each heartbeat rereads the file, so a replaced
credential is used without a restart. Codex no longer starts an extra Node
process after every tool call.

CLI and Admin: the stack lock can no longer be taken over by two processes at
once, and every lock holder reports "Another stack operation is running." The
installation receipt is validated the same way everywhere and written with mode
0600; instance export and import reject an invalid one. Native history and
credential transfers share one snapshot path with a SQLite integrity check and
a 20 GiB cap. Native preference saves refuse to overwrite a concurrent change.
Azure provisioning reports sign-in, permission and validation failures with a
redacted cause. Admin allows one window per profile, runs an install chosen
during the startup refresh once the refresh finishes, and builds its Linux
updater for AppImage only.

AKM: update to stable AKM CLI/Web 0.10.261204 and AKM plugins
0.10.261209. `akm curate` now returns each result's description, path and
score without `--detail agent`, and the plugins stop passing `--detail` to
`akm show`. AKM no longer depends on `node-html-parser`, so the root `css-what`
override added in 0.4.1205-beta is removed; nothing in the workspace installs
`css-what` any more.

Admin interface: fixes from a design review of every screen. Dialogs keep
their header and buttons in view and scroll only their body, at every window
size. Pages two or more levels deep show a breadcrumb; the Claude page is gone,
and Claude Desktop and Claude Code are rows on Apps. Narrow windows keep an
icon sidebar instead of a bottom tab bar. Editors share one footer, Cancel and
"Save changes", with Save disabled until something changes. Errors, loading and
unavailable settings look the same everywhere, each read error has "Try again",
and a form that cannot be saved is replaced by the reason. Stopped and
unhealthy services are marked as problems on Overview, Apps and System. Setup
step 2 leads with "Choose model". The library shows when hosts are being
checked. Scheduling validates the timezone against a list. Wording: "assistant"
instead of "instance", "host" for where an assistant runs, "provider
connection" for AI providers and "app connection" for apps and bots; docs match.

Security exceptions: the owner renewed every image advisory exception for 30
days past its previous expiry (to February 2 and 6, 2027); see
[current advisory exceptions](docs/operations/release.md#current-advisory-exceptions).

Repository: GitHub Actions are pinned to commit SHAs, Dependabot watches them,
and CI runs the Assistant image checks for credential-custody doc changes and
the Admin renderer suite for Admin changes. Docs use the current Admin labels.
Stale handoffs, proposals and unlinked reports were removed, as were duplicate
image smoke checks and tests that only matched source text.

## 0.4.1205-beta — stable AKM 0.10.261203

Publish every component: Linux CLI and Admin, AIO/Slim Assistant, Guardian,
Portal and the Claude Desktop extension. The `css-what` override below is a
root workspace override, so it changes all of them.

Update to stable AKM CLI/Web 0.10.261203 and AKM plugins 0.10.261206. AKM's
startup migration now moves a git bundle checkout into AKM's data directory
when the cache and data directories are on different mounts, as in the
Assistant; 0.10.261201 stopped with `EXDEV` and reported "AKM migration needs
attention" (itlackey/akm#1919, #150). Under Node, AKM no longer prints the
`module.register()` deprecation warning on every start of AKM Web
(itlackey/akm#1923).

Override `css-what` to 8.1.0, which fixes three moderate advisories
(GHSA-4x64-245j-54h4, GHSA-2xp8-p559-r942, GHSA-9j36-46c5-8qff) in the copy AKM
reaches through `node-html-parser` and `css-select` 5; no release in that range
accepts a fixed `css-what` yet.

Fix the Claude and Codex sign-in skills occasionally reading an empty exit code
and reporting a finished sign-in as failed or expired: the exit code is now
written whole.

## 0.4.1204-beta — keep-alive coverage fix and stable AKM 0.10.261201

Publish every component: Linux CLI and Admin, AIO/Slim Assistant, Guardian,
Portal and the Claude Desktop extension. Shared dependency and toolchain
updates change all of them. The Assistant requires Ubuntu glibc
2.39-0ubuntu8.13, which fixes CVE-2026-136270.

Fix keep-alive permanently reporting `unknown / opencode-coverage-lost` after an
ordinary OpenCode location start (#126). A starting location is listed before
its plugins are published, and its empty plugin inventory was mistaken for a
removed activity observer. It is now a one-tick `opencode-location-starting`
observation that never latches; a published inventory without the observer
still does. Confirmed mode no longer loses heartbeats for real work, and
aggressive mode no longer stays awake, because a workspace started or restarted
between two checks. See the
[investigation](docs/operations/keepalive-coverage-loss-2026-12-08.md).

Change keep-alive precedence after a real OpenCode coverage gap (#126). Work
that OpenCode's own shell and session inventories report as running is now
`busy` with degraded status under both `confirmed` and `aggressive`, instead of
`unknown`. Once it finishes the activity is `unknown` again, never idle, and the
selected policy decides. Confirmed mode therefore keeps natively visible work
alive after a gap and stops as soon as none is visible. The gap itself still
clears only on a fresh container runtime.

Update to stable AKM CLI/Web 0.10.261201 and AKM plugins 0.10.261204, Claude
Code 2.1.337, Codex 0.175.0, Node 26.15.0, MCP SDK 2.5.0, Electron 45.7.0 and
other current releases. AKM no longer ships a separate `akm-migrate` command;
use `akm migrate status|apply`. A version 4 task in a read-only bundle is now
skipped by AKM's migration rather than blocking it, so it no longer marks the
Assistant degraded. OpenCode remains held at 2.2.6 (#122). See the
[dependency review](docs/operations/dependency-refresh-2026-12-09.md).

## 0.4.1203-beta — Admin overhaul and safe management commands

Publish Linux CLI and Admin, AIO/Slim Assistant and Guardian. Portal and the
Claude Desktop extension retain their previously published versions. Guardian
requires Debian's fixed OpenSSL 3.5.10 packages. Include the reviewed temporary
upstream dependency exceptions documented in the December 8 merge audit.

Scoped dependency review on December 8 confirms the existing AKM CLI/Web
0.10.261138 and plugins 0.10.261201 are still the latest stable versions.
Newer AKM prereleases are deferred to a dependency update; OpenCode remains
held at 2.2.6 pending the upstream async/cancellation work (#122).

Full-instance backups return a concise summary with destination, manifest path,
entry count, bytes and warnings in CLI JSON and Admin. The complete inventory
remains in `fhold-backup.json`; SSH exports report paths on the receiving computer.

Admin opens a searchable card library of assistants across all saved local, SSH
and Azure connections. Cards identify their host; discovery failures remain
scoped to that host. Returning to the library preserves the open assistant's drafts.

Configure Off, Confirmed, Aggressive or Always keep-alive in **System → Keep-alive**,
with heartbeat URL, saved authentication and cost guidance. Changes use
the existing explicit save/apply flow and preserve unrelated deployment settings.
Keep-alive and Deployment have separate editors. Refresh and navigation preserve
unsaved input; reverting an editor's pending choices keeps other pending changes.
Apply refreshes saved preferences without claiming that saved settings prove
runtime activity. Failed host discovery has a scoped retry and an incomplete-list explanation.

Fix task commands unexpectedly reconciling the entire stack and recreating
containers. All task operations now use the existing Assistant runtime without
starting services or applying pending configuration; unavailable runtimes report
an error.

Remove the same implicit startup from provider commands, native remote sign-in,
pairing and interactive Codex hook review. Failed or cancelled guided Codex
enablement no longer applies pending stack changes before native setup completes.

Unify CLI and Admin remote disable as a save-only operation with explicit apply.
Inspect existing workers despite pending startup changes, and check the running
worker configuration before manual sign-in. Enforce existing project ownership
checks before native setup, connection and Codex hook operations.

## 0.4.1202-beta — Explicit keep-alive policies, off by default

Keep-alive now defaults to `off`, including when a URL remains configured.
Choose `confirmed` to send only for confirmed work, `aggressive` to also send when
observation is uncertain, or `always` to send regardless of activity. Both
activity-based modes retain degraded diagnostics when observation fails.
Replace the earlier beta's explicit `FH_KEEPALIVE_MODE=activity` with
`aggressive` to retain its behavior; a URL alone no longer enables heartbeats.

Include the separately approved temporary GHSA-m6qr-m48x-3xhh / CVE-2026-137198
exception for upstream-pinned cross-spawn 7.0.6, without changing upstream
constraints. AKM CLI/Web 0.10.261138 and plugins 0.10.261201 remain the current
stable releases checked during preparation. Other noncritical dependency updates
are deferred to a dependency batch; OpenCode remains held at 2.2.6.
Publish AIO/Slim Assistant, CLI and Admin; retain unchanged Guardian/Portal and
extension versions.

## 0.4.1201-beta — Stable AKM, reliable heartbeats and clearer Admin navigation

Add `FH_KEEPALIVE_MODE=always` for continuous HTTP heartbeats, preserving
activity-based behavior by default. Unknown activity now reports degraded status
even when heartbeats succeed; status reads the last scheduler receipt and detects
missing/stale ticks. Isolate OpenCode observer coverage by location/generation,
preserve overlapping shell work across turn completion, retain native Codex busy
observations, and avoid inventing background work from absent Claude subagent
metadata. Session-scoped hook faults clear on that session's end. Simplify
duplicate readiness state and diagnostic reads while retaining conservative
handling of detected OpenCode coverage loss across native unloads.

Replace Admin's nested management accordions with task cards and dedicated
pages with Back navigation. Browse assistants by location, keep unsaved edits
when returning from browsing, and use full-width screens with left-aligned
headers. Knowledge continues to open AKM Web automatically in its embedded view.

Update AKM CLI/Web to stable **0.10.261138** and harness plugins to stable
**0.10.261201**, including the matching bundled CLI in both native plugins.
See the [stable AKM review](docs/operations/akm-stable-refresh-2026-12-03.md).
Refresh Node, Bun, npm, Claude Code, Codex, Playwright, Electron and supported
Slack dependencies. Fix native plugin startup and Knowledge initialization.
See the [dependency review](docs/operations/dependency-refresh-2026-11-28.md)
for exact pins, verification and upstream holds.

OpenCode remains **2.2.6** pending investigation of the reported background-agent
issue. Existing approved source-audit exceptions remain until supported parent
packages provide fixes; no incompatible transitive overrides are added.

Include the previously unpublished 0.4.1116 candidate changes in this full beta:
AIO/Slim Assistant, Guardian, Portal, Linux
x64/arm64 CLI and Admin, and the optional desktop extension. Existing instances
are not upgraded automatically.

## 0.4.1115-beta — Hosted AKM Web and safer private task access

Update Assistant to stable AKM CLI/web **0.10.261133** and all three harness
plugins to **0.10.261139**, with the matching native marketplace revision and
checksum. Use AKM's native bundle configuration, migration, task validation and
health reporting; preserve optional index-cache recovery across configuration
migration by rebuilding incompatible caches.

Add optional persistent AKM Web hosting through `fhold config web`. AKM owns
login, sessions, Host/Origin validation, iframe policy and shutdown; fhold supplies
the dedicated secret mount, optional host port and lifecycle integration. Admin
uses private bearer authentication in its isolated embedded view and retains
on-demand access when persistent hosting is disabled. See [AKM Web access](docs/akm-web.md).

Keep delegated credentials in the explicitly selected private bundle, reject
unsafe setup paths, and validate the exact approved native task before granting
access. The ordinary Assistant cannot read delegate-owned secret files or process
state. This is permission-based isolation, not encrypted private storage;
existing provider credentials and trusted task scripts retain their documented
limits. See [credential custody](docs/credential-custody.md).

Fix Admin credential/portal controls, local Docker import and folder selection,
instance-discovery races, Knowledge layout at high zoom, and false restart
notices when AKM only reformats its configuration. Full native Admin verification
covered checkpoint recovery, whole-instance export/import and reopening.

Publish new AIO/Slim Assistant images and Linux x64/arm64 CLI and Admin downloads.
Guardian, Portal and the desktop extension retain **0.4.1114-beta** because their
inputs are unchanged. Existing instances are not upgraded automatically.

## 0.4.1114-beta — Assistant editions and private task access

Publish Slim and AIO Assistant editions side by side. Slim includes OpenCode,
AKM/web, browser utilities and SSH clients; AIO additionally includes Claude Code
and Codex. Harness-specific keep-alive and native consent remain edition-aware.
Claude-only and Codex-only builds remain available as manual targets.

Update AKM CLI/web to **0.10.261130** and all three harness plugins to
**0.10.261136**, with the native marketplace pinned by revision and checksum.
Add native encrypted Assistant OS keyrings, using an independent mounted unlock
secret in managed deployments. An unlocked Assistant keyring is accessible to
the Assistant account; it is not the private task credential store.

Add experimental, default-off credential custody using a separate Linux account
and exact native sudo task grants. Admin can enter or rotate a private credential,
review and approve a task, and revoke future invocations. These private AKM files
remain plaintext with restrictive permissions and are excluded from fhold
recovery/export. Existing provider credentials are not migrated or isolated by
this feature. See [the limits and setup](docs/credential-custody.md).

This release includes CLI/Admin, both published Assistant editions, Guardian,
Portal and the desktop extension. Existing instances are not upgraded
automatically.

## 0.4.1113-beta — Extra browser origins for OpenCode

`FH_OPENCODE_CORS` lets a web UI on another origin use the Assistant's OpenCode
API, such as attaching native client-MCP tools. It takes a comma-separated list
of exact `http(s)` origins, each passed to `opencode serve` as `--cors`. Without
it, OpenCode refuses browser connections from other origins with 403. An invalid
list is ignored and reported as an invalid runtime setting. A listed origin can
call the whole authenticated OpenCode API from a browser, so list only trusted
origins.

## 0.4.1112-beta — Keep-alive restored

Restore conditional HTTP keep-alive, removed in 0.4.1110-beta. With
`FH_KEEPALIVE_URL` set, the Assistant again requests that URL every 20 seconds
while OpenCode, Claude Code or Codex work is active or unknown, so a host that
scales to zero on idle HTTP traffic, such as Azure Container Apps, keeps
detached work running. Without it, 0.4.1110-beta and 0.4.1111-beta let Azure
Container Apps scale an Assistant to zero mid-task, and the interrupted work
did not resume. The fhold OpenCode plugin and Claude/Codex activity hooks, the
`fhold-keepalive` command, its health checks and the keep-alive smoke lanes are
back as they were in 0.4.1109-beta. Settings are unchanged: `FH_KEEPALIVE_URL`,
`FH_KEEPALIVE_AUTH` and `FH_KEEPALIVE_AUTHORIZATION_FILE`.

## 0.4.1111-beta — AKM 0.10.261125 and no AKM settings writes at startup

Update Assistant to AKM CLI/web **0.10.261125**, the OpenCode plugin
`akm-opencode-v2` **0.10.261126** and the Claude Code/Codex AKM plugins
**0.10.261126** (marketplace tag `v0.10.261126`, commit `86ac347`), which
require that CLI exactly. AKM now reclaims a lock left by a killed process even
when its PID is alive again, as PID 1 is in a container; before, a boot
`akm index --skip-if-locked` could skip forever and reads reported a build in
progress. `akm index` rebuilds a damaged or half-created `index.db`, and reads
report it instead of exiting 70. A closed pipe no longer fails a command, and a
library reached through a symlink is the same library to the index.

Startup no longer writes AKM settings. It no longer fills missing
`plugins.redact.pii`/`highEntropy` keys, and no longer runs
`akm setup --learning off` on every boot for `assistant.automaticMemory=false`.
New homes are seeded with redaction on, and AKM keeps a saved learning-off
choice across restarts. `fhold config assistant --memory`, the
`assistant.automaticMemory` setting and `FH_AUTOMATIC_MEMORY` are removed; use
`akm setup --learning off|on`. Existing stack configs with the old key still
load. A home that last started before 0.4.1107-beta should set both redaction
keys explicitly, and one that wanted learning off and last started before
0.4.1106-beta should run `akm setup --learning off` once.

The OpenCode model-picker image check no longer fails intermittently. A fresh
OpenCode server lists no project until its directory is registered, and the web
UI ignores "New session" until then; the check now registers the project first
and repeats the click if the UI was not ready.

## 0.4.1110-beta — AKM 0.10.261123, Guardian model fallback and simplification

Update Assistant to AKM CLI/web **0.10.261123**, the OpenCode plugin
`akm-opencode-v2` **0.10.261124** and the Claude Code/Codex AKM plugins
**0.10.261124** (marketplace commit `25ccbfc`), which require that CLI exactly.
The plugins no longer inject active workflows, which AKM deprecates for 0.11.
`fhold doctor` and the administration skill inspect migrations with
`akm migrate status --read-only` instead of the deprecated standalone
`akm-migrate status`.

Since AKM 0.10.261122, reads (`search`, `curate`) no longer build a missing
index and return no hits with a warning instead.
After restore and migration, startup runs one `akm index --skip-if-locked`
beside the agent, so a fresh or restored instance becomes searchable without a
manual `akm index`. A failed build is reported as degraded; the agent stays
available. This replaces the previous reliance on the first search building the
index.

The experimental AKM index cache identifies the primary bundle from the
configured `defaultBundle`, as AKM does, instead of `AKM_BUNDLE_DIR`, which
AKM deprecates for removal in 0.11. Setting that variable now declines the
optional cache. The managed-harness guide no longer suggests the deprecated
`akm migrate apply --dry-run`; use `akm migrate status`.

Guardian moderates suspicious requests with the Assistant's model unless
`config/guardian/opencode.json` sets an optional `model`, and falls back to the
Assistant's model when that model is unavailable. Setup no longer edits that
operator-owned file; new homes are seeded without a model.

Local CLI `status`, `logs`, `connect`, `provider`, `backup`, `restore` and
`recovery export|preview|import` use the same management session as Admin and
hosted connections, so their output is JSON. `provider login` uses OpenCode's
browser sign-in (`--method` takes an index or label); `setup --provider <id>`
signs in when needed and uses the verified model. `backup --to` requires
`--portable` or `--full`; Assistant checkpoints use `recovery export`, and
`restore --from <checkpoint>` is replaced by `recovery preview`/`import`.
`remote pair` is Codex-only; Claude's connection link is in `remote logs claude`.

Removed: keep-alive (`FH_KEEPALIVE_*`, the activity hooks and the Codex activity
monitor), `FH_OPENCODE_ENV_MAP`, the 60-second task reconciliation loop (boot
sync retries each minute until schedules are installed), Guardian's
`fhold.catalog.get` tool, its canned prompts and duplicate resources, parsing of
pre-0.4 release versions, the old `knowledge/secrets/auth.json` converter
(homes and portable backups without an OpenCode database need provider sign-in
again), the test-before-use requirement for selecting a model in Admin, and
capability negotiation with the same-build SSH helper. `fhold doctor`'s Compose
check now reports only the shipped security defaults instead of comparing a
hand-copied Compose file. Admin uses one allowlisted operation channel, and its
release smoke test drives the packaged app externally.

## 0.4.1109-beta — Updated AKM and native scheduler diagnostics

Update Assistant to AKM CLI/web **0.10.261120** and all three AKM plugins
**0.10.261122**, which require that CLI exactly. AKM's native migrator applies
its one new state index at startup.

`fhold doctor` now reports task bindings from the `scheduler` field of the same
read-only `akm doctor --read-only --no-probe` report, replacing the previous
`NOT CHECKED` hold. Task synchronization uses native `akm doctor scheduler sync`
instead of the deprecated `akm task sync`.

Move off AKM surfaces deprecated for 0.11 where a native replacement exists:
`fhold task create` imports a native task file and enables it instead of
calling `akm task add`; `fhold task history <id>` reads `akm doctor log --task`.
Task creation enables the imported bundle-qualified ref, retains explicit native
scheduler rebinding, and reports scheduling failures while preserving the source
for repair.
The Assistant no longer sets `AKM_BUNDLE_DIR`; the seeded AKM configuration
already registers `/stash` as the default bundle. Listing every task's history
and passive migration inspection (`akm-migrate status`) keep their deprecated
forms until AKM offers an all-task run list and a read-only `akm migrate status`.

Release scope now compares individual Compose services, so Assistant-only settings
changes can retain unchanged Guardian, Portal and extension releases. Shared or
unknown Compose changes still require all affected components.

## 0.4.1108-beta — Native AKM tasks and updated knowledge UI

Update Assistant to AKM CLI/web **0.10.261119** and all three AKM plugins
**0.10.261121**, with the exact matching CLI retained in the native marketplace.
The embedded knowledge UI gains upstream library maps, activity replay and
workflow traces. Project include selectors and context budgets remain owned
by AKM and its plugins.

Use native `akm import --type task` for reviewed task adoption and `akm run`
for execution. Remove fhold's prompt-only YAML policy and custom publication
sequence. Native imports validate the full task grammar, refuse overwrites and
keep new tasks disabled; staged sources and explicit review remain intact.

Keep passive diagnostics read-only with native `akm doctor --read-only --no-probe`
and `akm-migrate status`. Task-binding inspection reports `NOT CHECKED` until
upstream offers a read-only interface; ordinary native task commands remain
available and retain the operator's usage-recording preference.

Optional vector recovery honors native alternate config-file selection without
copying credentials. Resolve explicit overrides once per attempt and re-read
their policy without repeated CLI launches; keep the five-second budget unchanged.

This release updates Assistant and CLI/Admin. Guardian, Portal and the Claude
Desktop extension retain their published **0.4.1107-beta** artifacts.

## 0.4.1107-beta — Local checkpoints, mounted backups and unified Admin recovery

Update Assistant to AKM CLI/web **0.10.261118** and all three native AKM plugins
**0.10.261120**, including their matching bundled CLI. This includes upstream
health diagnostics, migration-scope, bundle-update and plugin-settings fixes.

Use native read-only AKM health CLI diagnostics instead of importing its workspace
API. Preserve warning/failure reports and keep passive inspection free of writes
and probes. Store plugin redaction defaults in native AKM configuration, retire
the image/Compose environment switches, preserve explicit operator values and
include native redaction settings in the optional vector-cache fingerprint.

Use Assistant checkpoints for manual backup packages as well as automatic
recovery. Export an accepted generation without claiming source ownership, or
capture once through the same native pipeline when repeating backups are off.
CLI/Admin can validate packages and restore the same Assistant into an empty
home with a new independent backup directory before normal seeding. Imports
retain private native state and task intent and leave containers stopped.
Existing whole-home and reviewed-content archives remain supported explicitly;
ACA host-folder package transfer is not yet implemented.

Stage complete recovery checkpoints on local disk before copying their files to
the backup destination. Reuse unchanged content and publish the accepted generation
only after all required copies succeed. Directory publication no longer requires
hard links, allowing Azure Files SMB backup mounts while live SQLite stays local.

New ACA installs default to a dedicated Azure Files backup share shared by the
initialization Job and Assistant. Azure Blob recovery remains supported but is
deprecated and superseded by local checkpoint staging with mounted-directory copy.
Existing deployments and recovery destinations are not migrated automatically.

Admin groups automatic backups and manual import/export under one Backup and
recovery section. Local, SSH and cloud instances share destination, cadence and
coverage settings without an ephemeral-container mode. Shared ACA observations
now enable inspection and saved-setting actions without a Docker configuration;
mounted paths, storage authentication and unavailable offline actions are shown
accurately. Saving remains separate from applying deployment changes.

## 0.4.1106-beta — Native AKM recovery, health and embedded Admin UI

Update Assistant to stable **akm-cli/akm-web 0.10.261117** and AKM plugins
**0.10.261119**. Retain the published native plugins' bundled CLI for offline
Claude/Codex hooks. Native verification uses AKM's current configuration settings
for learning instead of retired plugin environment switches.

Preserve fhold's explicit learning-off setting with native `akm setup --learning
off` after restore and before agents start. Default/on preserves native choices.
Update Admin's real Knowledge click-through test to exercise `akm-web` bootstrap
and HttpOnly cookie authentication, including an authenticated page reload.

Embed native AKM web directly in Admin's Knowledge view. Put Open AKM UI in the
page header and give AKM the remaining content area. Preserve native cookie
authentication and SSH forwarding, and close the embedded session when changing
instances. Prevent status polling from reopening a connection during teardown.

Use AKM's native read-only health API in `fhold doctor`, preserving its statuses
and keeping optional diagnostics separate from agent readiness. Keep private
native evidence in AKM's own Health view.

Replace experimental whole-index recovery snapshots with native vector
export/import. AKM rebuilds from current sources and reuses matching embeddings;
fhold retains recovery integrity, ownership and optional-work bounds. Lexical-only
indexes create no cache artifact. Network source scans can exceed the unchanged
five-second budget and safely fall back to ordinary native indexing.
Vector recovery remains experimental and opt-in; its switches may change or be
removed as native AKM recovery evolves.

Update compatible transitive dependencies to **fast-xml-parser 5.12.0** and
**node-forge 1.4.3**, clearing five newly reported source findings without overrides
or new exceptions. Keep the page's active layout state separate from navigation
targets so the Knowledge layout does not interfere with other views.

Publish all three images, Linux CLI/Admin and the Claude Desktop extension,
including the embedded Knowledge UI and the updated MCPB packer dependency.
Stable channels and existing instances remain unchanged. The three approved
source audit exceptions tracked in #63 remain pending compatible upstream fixes.

## 0.4.1105-beta — Admin app icons

Use the supplied transparent green f/h artwork for Admin's Linux, Windows and
macOS desktop icons, without redrawing the mark or adding a background. Retain
native icon formats and stable desktop identities. Remove the obsolete generator
that recreated the old logo on each build. Existing Linux menu installations can
refresh the cached icon through **Settings → Refresh menu entry**.

Publish Linux CLI/Admin only. Assistant retains **0.4.1104-beta**; Guardian, Portal
and the Claude Desktop extension retain **0.4.1103-beta**. No container images or
channel tags are published or moved. Stable downloads and live instances remain
unchanged. Windows/macOS icons are included in their native preview packages;
their public distribution remains unqualified.

Reuse trusted registry build caches across release branches. Stage qualified native
images by digest and retain small receipts instead of transferring OCI archives
through GitHub artifacts; publication composes the tested registry manifests.
Run source checks alongside image/binary builds, retaining every publication gate.
Split startup/cache/activity/lifecycle smoke fixtures across three bounded lanes
without removing security, recovery or native-harness coverage.

Correct Guardian documentation: it uses Assistant's tool-free OpenCode generation
API for moderation and no longer runs a separate OpenCode or AKM installation.

## 0.4.1104-beta — AKM session context and scoped releases

Update Assistant to **akm-cli/akm-web 0.10.261114-beta** and all three AKM
plugins to **0.10.261113-beta**, with the matching immutable native marketplace.
Use upstream project rules and most-used asset context at session start/compaction,
configured-source-aware recall and informational workflow/proposal notices.
AKM owns this behavior; fhold adds no duplicate session machinery or restrictions.
Retain the existing native web launcher and its authentication/Host/Origin checks.

Publish Assistant and Linux CLI/Admin. Guardian, Portal and the Claude Desktop
extension retain **0.4.1103-beta**. Stable channels and live instances are unchanged.

Reduce release work by qualifying only selected images and retaining the published
versions of unchanged components. Validate retained source/dependency inputs before
publication, and use each image's own pin for installs and managed updates. Draft
PRs defer image and desktop builds; ready PRs can reuse the same canonical release
candidate even when their branch is not named `release/*`. Isolate Chromium's build
cache from unrelated tool upgrades. Keep essential native release checks and move
extended idle/unload and historical import checks to a weekly/manual workflow that
uses published images without rebuilding them.

## 0.4.1103-beta — native AKM web and OpenCode fixes

Full beta for Assistant, Guardian, Portal, Linux CLI/Admin and the Claude Desktop
extension. Stable channels remain unchanged. Publishing does not upgrade live
instances or change recovery settings.

Update OpenCode to **2.2.6** and fhold's plugin Effect dependency to **4.1.0**.
Configured models without a release date now appear in fresh browser model
pickers through the upstream fix, while explicit hide/show choices are preserved.
Preserved native AKM harness invocations also work without the previous manual
argument repair; upgrade tests now require success and unchanged operator settings.
Add a real-browser image regression for this behavior. Avoid repeating native
desktop qualification when an unchanged draft PR is marked ready, and clarify
release merge planning and native AKM indexing behavior. Include the published
**akm-web 0.10.261113-beta** in Assistant and reconnect Admin's Knowledge action
to its native browser UI, preserving session lifetime and native cookie, Host
and Origin checks for local Linux Docker and SSH access.

Refresh compatible stable Claude Code, Codex, Playwright/Chromium, Electron,
builder/updater, jose, discord.js and Biome releases. Record the available glob
13.0.7 cancellation backport and its unresolved parent/resolution constraints. Keep upstream-required
Effect, Zod and remaining glob/minimatch versions pending compatible parent
updates; document those holds without forcing dependency overrides.

## 0.4.1102-beta — patched AKM and native controls

Full beta for Assistant, Guardian, Portal, Linux CLI/Admin and the Claude Desktop
extension. Update AKM CLI to **0.10.261113-beta** and all three AKM plugins to
**0.10.261112-beta**, including the matching immutable native marketplace.
The upstream CLI fixes locking on filesystems without hard links and cleanup of
orphaned usage events. It also improves bundle sync and removes curate reranking
and the index freshness walker. Native first-use indexing remains; an existing
usable index no longer triggers a freshness walk on reads. Actual SMB/Azure deployment verification remains
separate from upstream simulated-filesystem tests and container qualification.

Let native plugin settings control automatic memory and learning when fhold's
memory hooks are enabled. Explicit fhold off intent supplies defaults for
entrypoint-managed writers while preserving native environment overrides.
Delegate ordinary task references, including bundle-qualified refs, to AKM;
retain reviewed adoption and preserved removal of local task files.

Workspace API changes are excluded. Existing source-audit exceptions remain
tracked in issue #63. Stable release channels remain unchanged. Publishing does
not upgrade live instances or change recovery settings.

## 0.4.1101-beta — current AKM and patched npm

Full beta for Assistant, Guardian, Portal, Linux CLI/Admin and the Claude Desktop
extension. All components share **0.4.1101-beta**. Stable downloads and `latest`
images remain on their existing stable releases; this beta uses the beta channel.

Update AKM CLI to **0.10.261112-beta** and all three AKM plugins to
**0.10.261111-beta**, retaining exact image-baked versions and the plugin's
required CLI pair. Native project selection follows each agent session's working
directory; no fhold scope registry or policy layer is added. The new CLI removes
`akm ui` in favor of AKM Desktop. Admin reports the unsupported browser route
promptly and keeps the selected Assistant's knowledge separate from host-local
libraries.

Update npm to **12.2.2**, which bundles patched Undici **6.29.1**, and remove
the three expired runtime image exceptions. Update the image scanner to the
Trivy **0.76.2** security patch. Independent source-audit findings
remain tracked in issue #63. Includes the experimental Azure management changes
from tooling 0.4.1002. Publishing or updating CLI/Admin does not upgrade existing
instances or change their recovery settings.

## 0.4.1002 — experimental Azure instance management

Tooling-only release for Linux Admin and the companion CLI. Assistant, Guardian,
Portal and the Claude Desktop extension remain at **0.4.1001**. No container
update is required, and publishing or updating the tools does not upgrade an
existing instance.

Expand the experimental Azure Container Apps provider with instance installation,
environment and storage selection, managed-identity recovery, optional Azure Files
mounts, and deferred deployment settings in the shared CLI/Admin workflow.
Improve deployment progress, retry/resume handling, native terminal input and
case-insensitive Azure resource matching.

Manual Azure verification covered new and reused infrastructure, stopped-instance
updates, settings application, Blob recovery and natural scale-to-zero/wake with
files and OpenCode sessions preserved. Vendor sign-in/pairing, private networks
and private registries remain unverified; Azure support stays **experimental**.
See the [verification record](docs/operations/azure-management-verification.md)
for the tested scope and remaining limitations.

## 0.4.1001 — first stable release

First stable Linux release for Assistant, Guardian, Portal, CLI/Admin and the
Claude Desktop extension. All components now share **0.4.1001**. Stable downloads
are available through GitHub's latest release and images through `latest`;
the temporary beta recommendation is retired. Explicit updater channel choices
and native consent remain unchanged.

Update AKM CLI to 0.10.261022 and all three AKM plugins to 0.10.261020.

Use yearless `X.Y.MMNN[-alpha|-beta|-rc]` versioning from 0.4 onward, with
monthly counters 01–99. Examples: `0.4.1001`, `0.4.1002`, `0.4.1101`; January
uses canonical SemVer `0.4.101`. Year rollover requires a new minor line.
Historical published versions retain their original format and bytes.

Add the owner's exact source-audit exceptions for the inherited glob cancellation
and minimatch amplification findings. They remain visible in raw audits;
mandatory audit gating and image scanner rules remain enabled.

Includes Admin's **Knowledge → Open AKM UI** action from the preceding tooling
beta, alongside the native migration, worker, diagnostics and recovery fixes
already shipped in the 0.3 beta line. Linux x64 and ARM64 remain the supported
public platforms; Windows/macOS distribution and the existing experimental
features retain their documented limits. Publishing or updating Admin/CLI does
not upgrade an existing instance.

## 0.3.261013-beta — open your assistant’s AKM UI

Admin now includes **Knowledge → Open AKM UI**. Open AKM’s native browser
interface with the selected Assistant’s own bundles, configuration and index.
Local Linux Docker and SSH connections use a private, on-demand connection;
closing Admin or switching instances ends the UI session. Native authentication
and browser protections remain in place.

This tooling-only beta publishes Linux Admin and its companion CLI. Assistant,
Guardian, Portal and the Claude Desktop extension remain at **0.3.261012-beta**;
no container update is required. Docker Desktop, host networking, ACA/direct
HTTPS and Windows-hosted SSH forwarding are not supported by this UI route.
Keep Admin open with the instance selected while using its knowledge interface.

## 0.3.261012-beta — stable AKM fixes and native diagnostics

Full beta for Assistant, Guardian, Portal, Linux CLI/Admin and the Claude Desktop
extension. Update AKM CLI to **0.10.261021 stable** and the OpenCode, Claude and
Codex plugins to **0.10.261019 stable**. This fixes stale-cache plugin health
warnings and includes upstream transport, bundle, path-redaction and metrics
corrections. Native environment upgrades retain operator settings and consent.

`fhold doctor` now inspects native AKM configuration, harnesses, migrations
and task bindings alongside OpenCode's live provider API. Stopped or unavailable
checks are reported honestly; passive diagnostics do not run agents or mutate
the environment. Read-only proposal persistence readiness remains unavailable.

Azure Identity **4.14.1** resolves patched MSAL Node **7.1.2** through its supported
dependency range. Remove the obsolete MSAL source/image exception; approved
MCPB Zod and npm Undici exceptions retain their existing scopes and November 6
deadline. See the [dependency review](docs/operations/dependency-refresh-2026-10-30.md).

The AKM browser UI investigation is recorded separately; this release adds no
Knowledge tab or exposed UI port. Publishing or updating Admin/CLI does not
upgrade an existing instance.

## 0.3.261011-beta — native environment upgrades

Full beta for Assistant, Guardian, Portal, Linux CLI/Admin and the Claude Desktop
extension. Assistant startup now runs AKM's native, backed-up migrations after
recovery and before agent/task writers. A blocked or stalled optional migration
reports degraded status while the core remains available.

Refresh selected built-in Claude and Codex plugins from the pinned local image
marketplaces through their native managers. Preserve custom plugins/marketplaces,
settings, explicit disabled choices, account state and hook consent. Install the
existing cron adapter on the ordinary executable path so native agents can inspect
and synchronize their scheduled tasks. The administration skill reports current
migration status and native selected plugin versions, with focused guidance for
read-only sources, obsolete custom launchers and failed task history.

Dependencies remain at the reviewed 0.3.261010-beta versions. AKM's known
[cached-plugin health advisory defect](https://github.com/itlackey/akm/issues/1286)
does not block these upgrades; the diagnostic correction will follow upstream.
Release publication now promotes the exact verified candidate images/downloads,
and merging a PR no longer starts a duplicate container matrix.

Publishing or updating Admin/CLI does not upgrade an existing instance.

## 0.3.261010-beta — reliable native idle and recovery, stable AKM

Full beta for Assistant, Guardian, Portal, Linux CLI/Admin and the Claude Desktop
extension. Native workers now establish and recover idle observation, allowing an
unused worker to stop keepalive while protecting foreground work and pending
questions or permissions. Observation failures remain conservative.

Recovery excludes Claude's temporary launch files and rotating configuration
backups while retaining durable native history. Optional AKM cache capture no
longer ties ownership renewal to the checkpoint deadline. Unresponsive Blob
renewal attempts are bounded and retried within the existing ownership window;
sustained failures still fence writers safely. AKM cache recovery remains
experimental, with capture and restore independently off by default.

Update AKM CLI to **0.10.261019 stable**, all three AKM plugins to **0.10.261017
stable**, OpenCode to **2.2.1**, Codex to **0.165.0**, Claude Code to **2.1.312**,
and Assistant/Portal Node to **26.13.0 LTS**. Admin now uses **Electron 45.1.0**,
with native packaged renderer/bridge and sandboxed startup checks. Include the
available node-forge and Debian Brotli security fixes. Remaining approved MSAL,
MCPB Zod and npm-bundled Undici exceptions retain their existing scopes and
November 6 review/expiry; no exception is added or widened.

CI selects affected components and runs independent Assistant suites in two
lanes. Full release qualification and final artifact checks remain required.
See the [dependency review](docs/operations/dependency-refresh-2026-10-29.md)
and [CI measurements](https://github.com/fwdslsh/fhold/pull/81).
Publishing or updating Admin/CLI does not upgrade an existing instance.

## 0.3.261009-beta — AKM refresh and Admin browser sign-in

Full beta for Assistant, Guardian, Portal, Linux CLI/Admin and the Claude Desktop
extension. Upgrade AKM CLI to **0.10.261016-beta** and all three native plugins
to **0.10.261014-beta**, retaining their supported OpenCode **2.1.4** and Effect
**4.0.1** peer pair. The CLI now resolves patched Zod **4.6.7**, removing its
image exception. MCPB's independent Zod chain and the existing MSAL, npm-bundled
Undici and Debian Brotli exceptions remain tracked with unchanged expiry.

Admin's **Open OpenCode** action now signs the default browser in through
OpenCode's own authenticated, single-use pairing link. Overview, Apps and
System reuse the selected instance's native credentials and owned SSH route.
The password and temporary link stay out of renderer state and snapshots.
No auth proxy, extra service or container permission restriction is introduced.

See the [dependency review](docs/operations/dependency-refresh-beta09.md).
Publishing or updating Admin/CLI does not upgrade an existing instance.

## 0.3.261008-beta — native agents and resilient Blob renewal

Full beta for Assistant, Guardian, Portal, Linux CLI/Admin and the Claude Desktop
extension. Includes issues #65, #66, #57 and #64. Publishing or updating the tools
does not upgrade an existing instance.

Remove fhold's extra internal agent/tool restrictions and duplicate memory/hook
machinery. AKM and the native harnesses own discovery, memory and consent;
operator settings and Guardian's external credential boundaries remain intact.
Retire only known unchanged managed assets and preserve operator edits.

Upgrade AKM CLI to **0.10.261015-beta**, all three plugins to
**0.10.261013-beta**, and OpenCode CLI/client/plugin SDK to **2.1.4**. Bake AKM's
native runtime assets, seed only missing files atomically into the real mounted
cache, and verify offline startup. Native compaction-continuation tests cover
published 2.0 history and the current engine. Local embeddings are available on
upstream-supported Linux x64; ARM64 retains native keyword/remote options.

Recover from transient Azure Blob lease-renewal failures using the Azure SDK's
own retry policy, bounded by the original ownership safety deadline. Confirmed
same-owner renewal permits normal release/restart. Sustained outages and lease
conflicts still stop writers and retain the persistent owner fence; there is no
automatic takeover. Add real SDK/Azurite faults and full Blob Stop/restore smoke
to both native architecture gates.

Retain the owner's approved, narrowly scoped MSAL, Zod, npm-bundled Undici and
Debian Brotli advisory exceptions pending supported upstream fixes; these are
**not fixed** by this release. Their November 6 review/expiry is unchanged.
See the [dependency review](docs/operations/dependency-refresh-2026-10-27.md)
and [release inventory](docs/operations/dependency-refresh-0.3.md#full-03261008-beta-review).

## 0.3.261007-beta — reliable Admin updates and desktop integration

Tooling-only Linux Admin and CLI release (#62). Assistant, Guardian, Portal and
the Claude Desktop extension remain at **0.3.261006-beta**. Publishing or
installing these tools does not update existing instances.

Fix Admin updates selecting stale Skeleton/helper files from a previous
AppImage's inherited environment. The running distribution now selects its own
packaged resources, including the managed Codex configuration. No instance-file
repair or environment workaround is required.

Add opt-in **Install in application menu** in Admin Settings. On Linux this
installs a stable per-user AppImage and standard desktop/icon identity, verified
on KDE. Replacing an existing menu copy requires explicit confirmation and warns
when it may replace a newer download; native self-updates keep that stable target.
GNOME and display-server-specific grouping still need manual qualification.
Windows/macOS desktop integration is native-preview tested, but public downloads,
signing and update feeds for those platforms are not part of this release.

Update **electron-updater to 6.8.11** for upstream cache/differential-download
fixes. Improve packaged startup diagnostics and separate native-readiness and
helper-build test budgets without weakening behavior assertions.

Disclose the owner-approved temporary MSAL Node **GHSA-xcx6-jx8p-x3h5** and
transitive Zod 3 **GHSA-mrhx-c7xc-m3w5** audit exceptions pending supported upstream
fixes. Direct fhold Zod is already patched; the AKM/MCPB and Azure dependency
chains are not. See the [scope and removal conditions](docs/operations/release.md#current-advisory-exceptions)
and [dependency review](docs/operations/dependency-refresh-0.3.md#tooling-only-03261007-beta-review).
The retained runtime's previously disclosed Brotli exception is unchanged.

## 0.3.261006-beta — managed configuration and automatic SSH management

Full release of Linux CLI/Admin, Assistant/Guardian/Portal images and the Claude
Desktop extension. New installs and ordinary updates use this runtime cohort;
publishing or installing the tools does not upgrade existing instances.

Place fhold-managed OpenCode policy, Codex defaults/requirements and Claude
settings under the release-owned `system/` tree. Updates replace these files
instead of preserving stale policy in user-editable configuration. Standalone
images use the same sources. Preserve user preferences, credentials, knowledge,
tasks and custom deployment overrides. Old policy files remain untouched and
are not mounted by the default stack; no migration or configuration merger is
introduced.

SSH management no longer requires installing or updating fhold on the host.
CLI and Admin carry matching Linux x64/arm64 management helpers and prepare them
automatically in the remote account's private cache. They do not overwrite an
existing CLI, require sudo, download a different release, or replay failed
mutations. Remove the manual remote-CLI repair controls and update the guides.

Update AKM CLI to **0.10.261013-beta**, all three AKM plugins to
**0.10.261012-beta**, Codex to **0.164.0**, and MCP client/server SDKs to **2.4.0**.
See the [dependency review](docs/operations/dependency-refresh-0.3.md#full-03261006-beta-review)
for immutable plugin provenance and the existing OpenCode 2.1, Effect and
Electron-major compatibility holds.

Disclose the approved temporary exception for **CVE-2026-111497** in Debian
`libbrotli1` **1.1.0-2+b7** in Guardian/Portal. Malicious Brotli data can cause
memory corruption; Debian has no patched package at this review. The exception
expires **November 6, 2026**, retains the raw scan report, and does not waive
other critical or fixable-high findings. See the
[scope and follow-up](docs/operations/dependency-refresh-0.3.md#full-03261006-beta-review).

## 0.3.261005-beta — remove the Compose policy veto

Tooling-only Linux Admin and CLI release. Start, restart, update and offline
recovery no longer run the opinionated Compose policy audit as a mandatory gate.
Operators control their own Docker configurations. Shipped defaults and release
tests stay unchanged; `fhold doctor` reports deviations as advisory warnings,
without making an otherwise healthy diagnostic result fail.

Fix the diagnostic's handling of older Compose files: absent default-off AKM
cache flags are valid, and inactive recovery settings are not compared. Regression
tests cover older installed templates, operator overlays, restart/update and
advisory doctor results. No local configuration workaround or container upgrade
is required. SSH management needs the updated CLI on the Docker host as well.

Native Compose errors, instance targeting, lifecycle locks, image compatibility,
and native recovery identity/integrity/ownership protections remain. Assistant,
Guardian, Portal and the Claude Desktop extension stay at `0.3.261003-beta`;
existing instances are not upgraded by installing the tools. Refresh the compatible
Docker login Action to 4.7.0; container publication remains outside this release.

## 0.3.261004-beta — unified hosting and agent management

Tooling-only Linux Admin and CLI release (#55). Assistant, Guardian, Portal and
the Claude Desktop extension retain their published `0.3.261003-beta` versions.

Use the same management pages and operations for local Docker, SSH and Azure
Container Apps. Host lifecycle, agent settings, app permissions and data operations
have separate shared interfaces, with clear explanations for unavailable features.
Status checks remain passive; native connections are acquired only when requested.

Improve SSH capability discovery, app-permission editing, connection cleanup,
guided sign-in and instance switching. Preserve compatibility with older host
CLIs while explaining which operations need a CLI update. Lifecycle actions
recheck the current host rather than relying on an earlier status result.

Restore consistent fresh-instance hostname validation in CLI, Admin and SSH
installation paths. Keep observed lifecycle eligibility separate from supported
operations, and retain the same disabled controls across hosting providers.

Publish the architecture checks with the tooling test gates so management-only
changes do not trigger container publication. Container updates and remote CLI
updates remain separate, explicit actions.

## 0.3.261003-beta — updated AKM and container tools

Full runtime release. Assistant, Guardian, Portal images, the Claude Desktop
extension, CLI and Admin all advance to this version. Publication does not upgrade
existing instances; they change only through the normal explicit update path.

Update AKM CLI to 0.10.261012-beta and all three AKM plugins to 0.10.261011-beta,
including the immutable Claude/Codex marketplace (#56). Update Claude Code to
2.1.309, npm to 12.2.1 and Bun to 1.4.4, and refresh compatible transitive
dependencies. npm 12.2.1 fixes the three previously approved npm-bundle image
advisories, so the runtime image scan no longer uses any exceptions. See the
[0.3 dependency review](docs/operations/dependency-refresh-0.3.md) for provenance.

Native history restore now passes OpenCode's session and message records through
unchanged, apart from the required workspace mapping. It no longer strips session
metadata or permissions, or message metadata. Guardian ownership proofs are keyed
to each instance's secret, so they only verify in the instance that created them.

OpenCode remains on 2.0.32 (#57); Effect 4.0.1 and Electron 44 holds also remain.

## 0.3.261002-beta — Admin refinement and automatic updates

Tooling-only Linux Admin and CLI release. Container images and the Claude Desktop
extension retain their published `0.3.261000-beta` versions. This release does not
upgrade running agents or remote host CLIs.

Use the same Overview, Agent settings, Apps and System screens for every hosting
connection. Unsupported settings remain visible and disabled with an explanation;
uninspected settings are not represented as off. Show cloud status, image inventory
and supported logs through the ordinary screens, without a separate hosted view.

Refine the assistant library, recent connections, location browsing, new/import
wizards and failed-open recovery using shared typography, spacing and components.
Preserve the selected instance and drafts when browsing or visiting Settings.
Long paths and narrow windows no longer displace the Overview actions.

Read missing Compose image references from bounded native container inspection,
without substituting saved intent for observed versions. Explain when an older
SSH host CLI omits image fields and offer an explicitly confirmed CLI update.

Add Admin settings for the desktop app itself, accessible from Welcome and any
managed instance. Move host connection management there and keep the instance
picker focused on choosing an instance. Connection editing, checks, repair and
removal retain the existing native flows; saving a connection stays in Settings.

Use standard electron-updater AppImage updates with GitHub release feeds. Stable
is the default even in prerelease builds; Beta and Alpha are explicit opt-ins.
Check/download automatically while Admin is open, with an optional manual mode.
Install a verified download on normal app quit or an explicitly confirmed Admin
restart. Agent containers and remote CLIs remain unchanged. Channel changes
discard previously staged updates without downgrading. PR previews never
self-update. Publish/checksum both native architecture feeds and validate their
AppImage hashes before and after release upload.

Classify lockfile changes by the dependencies non-tooling consumers actually
resolve, including optional and peer edges. An Admin-only dependency addition or
unchanged dependency rehoist no longer forces container publication; runtime
resolution changes still require a full release.

## 0.3.261001-beta — Admin Overview and Azure host management

Tooling-only release of the Linux Admin and CLI. Runtime images remain pinned to
`0.3.261000-beta`; no container upgrade is required.

Overview displays each container's observed image tag, independently of saved
configuration and runtime health. Show the runtime image tag included with the
managing tool beside Update, separate from Start/Restart/Stop. Preserve custom
image pins and native restart confirmation. Improve service ordering, tag wrapping
and narrow/200%-text layouts, with designer-reviewed screenshots and regressions.
Missing metadata stays unavailable instead of guessing a version.

PRs targeting main independently build and launch-smoke a Linux x86_64 Admin
AppImage, named by PR/commit and downloadable for 14 days without publishing a
release or container images.

Host connections can sign in through Azure CLI's native browser flow and choose
subscriptions/resource groups without pasting IDs. Connection checks separately
report the CLI, account, scope and discovery. Existing Container Apps expose
native revision status, confirmed single-active-revision restart, selected
platform/console logs, OpenCode and Azure portal links. CLI adds an interactive
native console and a direct OpenCode connection address. Observation never calls
the agent or changes Azure's global account selection.
Fix system-log requests to use Azure's required JSONL format and render native
messages as text. Recognize `ScaledToZero` and preserve unavailable replica
counts as unknown rather than inventing zero.

Hosting capabilities use named operations rather than positional flags. The
adapter owns its diagnostics and optional onboarding/console; common CLI verbs
and Admin select supported interfaces rather than assuming every remote is SSH
or has a Docker home. Native auth errors remain actionable without logging raw
responses. No container changes, runtime management service, provisioning,
deployment-template editing or recovery ownership changes are introduced.

## 0.3.261000-beta — monthly versions and updated AKM

Adopt monthly `X.Y.YYMMNN[-alpha|-beta|-rc]` release versions (#46). Start the
two-digit counter at 00, share it across channels and reset each UTC month.
Historical 0.1 timestamps and 0.2 daily builds remain readable and immutable;
this transition does not migrate native data or recovery authority.

Update AKM CLI to 0.10.261010-beta and all three AKM plugins to 0.10.261009-beta,
including the immutable Claude/Codex marketplace. Refresh compatible transitive
dependencies; see the [0.3 dependency review](docs/operations/dependency-refresh-0.3.md)
for provenance and retained compatibility holds.

Exclude native AKM process locks and temporary lock companions from runtime
recovery while preserving durable `akm.lock` (#49). Add independently controlled,
default-off experimental AKM index capture and restore (#48). Cache admission
requires bounded private native validation; optional failures rebuild on demand
and never replace surviving local index/WAL state. These settings and their format
may change or be removed. Real CIFS, hosted Blob/embedding performance and other
credential-store qualification remain open under #48.

Existing live vendor reconnect, Portal interaction/replacement, hosted ENOENT
root-cause and ARM64 Admin startup qualification remain separate open work.
Publication does not upgrade existing instances or enable recovery/cache settings.

## 0.2.2610211-beta.13 — recovery diagnostics and Portal access checks

Retain bounded checkpoint failure phase, filesystem operation/path and publication
outcome in the existing private recovery status (#42). Public status and logs
remain sanitized. Confirmed descriptor acceptance now advances the checkpoint
clock before receipt/cleanup, and cleanup errors cannot mask the primary failure.
Separate regressions cover capture loss, uncertain publication, receipt and cleanup
failures. Native directory/Blob recovery checks compare complete final reply records
after normal Stop and fresh writable-layer restore.

Require Codex's explicit completed-inventory cursor before establishing initial
idle coverage (#38); malformed or partial observations remain conservative.
Portal rechecks delivery access for every answer chunk and interaction, including
typed question replies (#39). Credential revocation blocks further delivery and
cannot become a recoverable render error or reconnect. Shorter recovered answers
retire stale message tails using retryable edits against acknowledged IDs.

Update AKM CLI to 0.10.261009-beta and all three plugins to 0.10.261008-beta,
OpenCode to 2.0.32, Codex to 0.163.0, Claude Code to 2.1.306, Electron to 44.9.3,
electron-builder to 26.18.0, JOSE to 6.2.13, Go to 1.27.3, Supercronic to v0.2.50
and cosign to v3.1.4. Refresh compatible transitive dependencies, including the
markdown-it advisory fix. Existing reviewed security exceptions are unchanged.
See the [dependency review](docs/operations/dependency-refresh-2026-10-21.md)
for provenance and explicit OpenCode 2.1/Effect/Electron compatibility holds.

This beta does **not** establish the original hosted ENOENT root cause (#42).
Signed-in vendor reconnect/long quiet-work (#38), live Slack/Discord replacement
and interactions (#39), actual hosted Azure/CIFS behavior, and native ARM64 Admin
startup (#40) remain separately unqualified. These issues stay open. Publishing
does not upgrade existing instances or change recovery settings.

## 0.2.2610154-beta.12 — native idle coverage and Portal restart recovery

Fix Codex idle observability before its first native session (#38). The existing
supervisor makes a bounded read-only connection to the running app-server,
verifies the exact enabled managed activity hooks, and requires a complete empty
loaded-thread list before establishing initial coverage. It creates no synthetic
session, changes no approvals or native settings, and runs no second server.
Observation failure remains unknown; active work and busy markers never expire.

Preserve pending Discord/Slack delivery across Portal replacement (#39). Private
SQLite receipts retain queued requests, accepted Guardian jobs, final answers and
acknowledged message IDs. Recovery checks current identity/access, inspects the
existing job, edits known messages and recreates requester-owned question,
permission and Slack Stop controls. Work and decisions are never blindly replayed.
Shorter restored prompts retire surplus old controls and bind actions to the
current message.
Unknown submissions/posts produce an explicit blocked receipt and a notice on an
acknowledged message when available. This is bounded duplicate prevention rather
than an exactly-once transaction across external services.

Existing conversation mappings remain intact. Let beta.11 jobs finish before
upgrading: old work has no delivery receipts. Recovery also requires the original
Guardian job to remain valid; a simultaneous Guardian replacement or expired
handle is reported without rerunning work. Receipts include private queued/public
reply text, not connection keys or saved approval decisions.

Regression coverage includes reopened adapters, refreshed permissions and Stop,
revoked access, expired handles, ambiguous sends and native Node SQLite SIGKILL.
Actual native Codex startup/replacement and all three harness hooks are exercised
without vendor credentials. Live vendor-client reconnect and live Slack/Discord
delivery remain separate qualification; native ARM64 Admin startup is still
unqualified (#40).

Refresh dependencies before merge: AKM CLI 0.10.261005-beta and all three AKM
plugins 0.10.261004-beta, OpenCode 2.0.29, Claude Code 2.1.300, Node LTS 24.22.0,
Azure Identity 4.14.0, Playwright/Chromium 1.64.1, Electron 44.7.2 and Trivy 0.76.0.
Refresh compatible transitive resolutions, retain documented SDK compatibility
constraints, and require dependency review in contributor/agent instructions and
the PR template. Follow OpenCode 2.0.29's normalized top-level provider policies
when verifying settings; write new preferences in that form while preserving
existing native legacy preferences and unrelated rules. Existing security exceptions
are unchanged. See the
[October 15 dependency review](docs/operations/dependency-refresh-2026-10-15.md).
See the [qualification evidence](docs/operations/beta12-reliability-qualification.md)
and [Portal recovery contract](docs/portals/restart-recovery.md).

## 0.2.2610134-beta.11 — native toolchain and browser tools

Assistant now includes Playwright 1.64.0, its matching Chromium, fonts and system
libraries, ready to render pages as the non-root operator without downloads.
Its runtime uses supported Ubuntu 24.04 LTS for patched browser graphics/XML
libraries, retaining the pinned upstream Bun and Node binaries.
Also include ripgrep, jq, Python/pip/venv, SQLite, archive utilities, Poppler PDF
tools and common inspection utilities. Native image smoke tests cover JavaScript,
light/dark themes, mobile layout, hover tooltips, screenshots and PDF output.

Release validation reuses recent successful canonical CI for the exact release
commit and scope, retaining all six native image gates. Publication imports
native CI build caches, reducing ARM64 compilation under emulation. A separate
dry run is optional; source/artifact checks, signing and download verification
remain required. The earlier unpublished candidates are superseded.

Refresh the image-baked AKM CLI to 0.10.261004-beta and all three AKM harness
plugins to 0.10.261003-beta from the verified immutable upstream release.
Update OpenCode CLI/client/plugin SDK to 2.0.28, Codex to 0.162.1 and Claude Code
to 2.1.296. Bun advances to 1.4.3 across containers, development types and CI;
the unchanged Supercronic source builds with Go 1.27.2.

Also refresh MCP SDKs, Electron/packaging/accessibility tooling, supporting
types and runtime dependencies, the Unify renderer/template, and artifact
upload/download actions. Node 24 LTS, npm, Supercronic and the remaining direct
dependencies retain their current supported releases. A new contributor guide
documents pin ownership, upstream review, native qualification and release
publication. This full release advances CLI/Admin, the Claude Desktop extension,
native fhold plugins and all three runtime image pins together.

Native Linux x64 and ARM64 dependency gates passed, including real AKM recall,
managed permissions, provider/task behavior, history and cold/upgrade recovery.
The release also verifies fresh native CLI artifacts and packaged Linux x64 Admin
startup. ARM64 Admin startup and real vendor entitlement remain unqualified.
The existing narrowly reviewed dependency exceptions remain in force; raw audit
and image findings are retained. See the
[dependency verification](docs/operations/dependency-refresh-2026-10-13.md).

## 0.2.2610121-beta.10 — complete SSH management (tooling only)

SSH instances now use the normal Admin pages and shared local management operations:
installation, AI/app setup, deferred settings, update, logs and local import/export.
Native SSH forwards make OpenCode usable without manual tunnel commands. Connection
selection discovers instances automatically, and remote folders have their own picker.
The normal CLI commands work over SSH, with private staging for file inputs and archives.
Full exports retain exact timestamps, modes, links and session data across transfer.
Native host trust, sign-in and operation confirmations remain unchanged. No runtime
image changes, management daemon or automatic window resizing is introduced.

Verified through the packaged Linux x64 Admin and standalone CLI against a
disposable SSH-hosted instance: fresh installation, native provider setup,
automatic browser forwarding, deferred settings and update, and stopped full
export/import preserving the original agent session. Existing agents were not
restarted. GitHub additionally builds both Linux CLI architectures and AppImages;
ARM64 Admin startup and ACA full-stack management remain unqualified.

CLI/Admin downloads advance to this version. Runtime images and the Claude
Desktop extension remain pinned to **0.2.2610112-beta.8**; no runtime upgrade is
required. Remote hosts need the new CLI for full management; Admin's explicit
Repair action installs it without changing or restarting their instances.

## 0.2.2610113-beta.9 — host connections (tooling only)

CLI and Admin now discover managed Docker instances from Compose labels, including
custom `/opt/stacks/<name>/home` layouts. Native SSH finds the remote CLI in
`~/.local/bin` as well as the normal PATH. Missing or outdated remote CLIs have
actionable diagnostics and an explicitly confirmed, atomic installation/update
path that never restarts containers or changes instance files.

Admin adds a Host connections manager with add, edit, check, repair and remove.
Discovery errors are visible where the user is choosing an instance; changing
connections clears stale results without resetting a saved selection. Names,
roots and ports are editable. Retargeting a host or removing a connection requires
confirmation and clears only its recent selections. CLI offers matching
`hosting edit`, `check`, `repair` and `remove` commands.

This release publishes CLI/Admin downloads only. Runtime images and the Claude
Desktop extension remain pinned to **0.2.2610112-beta.8**; no instance runtime
upgrade is required.

## 0.2.2610112-beta.8 — shared hosting management

CLI and Admin now share host-side hosting adapters. Local Docker remains the
default, with existing installation, settings and lifecycle behavior. Saved
connections and recent targets live outside instance homes and contain locators,
not hosting credentials, AI accounts or app access keys.

Docker over SSH supports discovering existing instances, status, recent logs and
confirmed start/stop/restart through the remote host's installed fhold CLI. Native
SSH owns authentication and host-key review. Remote lifecycle uses the existing
ownership, recovery-drain and pending-settings paths, without replaying mutations.
Local Docker endpoints are pinned per subprocess without changing global context;
remote daemons cannot receive local instance bind paths.

An experimental Azure Container Apps adapter uses the management host's native
Azure CLI for scoped discovery, platform/revision status, system logs and confirmed
Start/Stop requests on externally provisioned assistants. Accepted requests remain
pending, not verified shutdown or readiness. There is no provisioning, deployment
editing, host-side recovery engine or change to the Assistant container.

Admin offers connection discovery, unambiguous recent targets and controls based
on each provider's supported actions. Lifecycle confirmation, pending restart
and unavailable-action guidance remain explicit. Switching instances does not
resize windows or start/stop agents.

Remote installation, upgrades, settings/provider/native-worker setup, import/export
and managed SSH tunnels remain deferred. SSH and ACA live platform qualification
has not been performed; ACA lifecycle and native Claude/Codex connections remain
experimental. OpenCode/AKM pins and existing reviewed dependency exceptions are
unchanged. Publishing does not upgrade running instances.

## 0.2.2610111-beta.7 — reliable portal replies and scoped workload environment

Guardian's admitted MCP streams no longer close during quiet tool runs. Portal
reconnects to the existing credential-scoped job after a transient connection
failure, with bounded inspection retries and no replay of requests, approvals or
cancellations. Accepted jobs are reported before native inspection. Interrupted
delivery is distinguished from native failure, and partial answers are retained.
Slack uses native Markdown blocks for answers, preserving them when Stop controls
are removed; apps rejecting those blocks fall back to plain text.

Standalone deployers can opt into exact `SOURCE=ALIAS` workload environment
mappings with `FH_OPENCODE_ENV_MAP`. Values reach OpenCode without command-line,
file or log copies, while scheduler and remote-worker launches receive no aliases.
Invalid optional configuration warns and leaves the agent available. This scopes
launch environments, not agent tools or plugins: OpenCode subprocesses inherit
aliases and its plugins may use them during scheduled requests. No cloud-specific
code, token broker, sidecar or extra Admin configuration is added.

Healthy v2 upgrades no longer retain a false pending-restart alert after the
exact shipped scheduled-engine conversion. Recovery shutdown waits for an
in-flight ownership renewal before checkpoint/release. Repeated termination
signals and asynchronous parent shutdown are covered; external deployment
parents must use persistent, idempotent signal handling and await their child.

Regression coverage includes a real MCP HTTP stream quiet for thirteen seconds,
same-job reconnection and exactly one submission, Slack rendering/fallback,
and shipped-image native tools consuming workload aliases while scheduler and
remote launches remain clean. GitHub release gates additionally qualify both
native image architectures, recovery/history, provider settings and harnesses.
OpenCode/AKM pins are unchanged from beta.6. Native remote connections remain
experimental, and existing narrowly reviewed dependency exceptions remain.
Publishing does not upgrade existing instances or modify external launch wrappers.

## 0.2.2610103-beta.6 — OpenCode v2 and AKM 0.10 next

The Assistant uses OpenCode 2.0.26 and AKM CLI/harness plugins
0.10.26101002-alpha. Standard upstream installation remains image-baked.
Claude and Codex remote connections remain experimental.

Native settings and user plugins apply through OpenCode's file watcher without
reloading or restarting the agent. Admin preserves JSONC comments, confirms the
effective configuration and keeps saved accounts separate from working
connections. MCP OAuth integrations no longer appear as AI providers.

Guardian uses native tool-free generation for moderation; its second OpenCode
server, provider credential mount and obsolete configuration are removed.
Credential-scoped sessions, chat/read/full policies, forms, approval controls,
file/text search and portal progress remain. Native symbol search and TODO-list
resources are removed because v2 no longer provides them.

History and optional provider-account transfer use native APIs on private
SQLite snapshots rather than writing the vendor schema. Pagination, target
preservation, retry, interrupted history and key/OAuth round trips are covered.
Native history import does not recreate fork/revert/worktree/snapshot state;
use entire-instance export for complete same-instance recovery. Periodic
recovery capture waits for native readiness to avoid racing startup migration.

Recurring tasks use the v2 `--server` argument. The exact previously shipped
engine is upgraded automatically; custom engines remain untouched. Tool/shell
activity, native AKM recall, all five AKM tools and trusted automatic memory are
qualified against the real native engine with controlled model responses.

Before upgrading, retain a stopped full-instance export and its v1 image.
Native credentials now live in OpenCode's database; direct API username is
`opencode`. Review mandatory operator denials using v2 resource policies;
ordinary permission settings are defaults, not an enforced ceiling. Existing
operator files are not replaced. Never downgrade against a converted database.
See [upgrade guidance](docs/managing-fhold.md#moving-from-opencode-v1-to-v2) and
[qualification evidence](docs/operations/opencode-v2-qualification.md).

AKM 0.10 is deliberately a prerelease. Live vendor OAuth/remote pairing and ACA
platform Stop/scale-to-zero were not requalified here. Existing dependency
exceptions and experimental labels remain disclosed; publishing does not update
live instances automatically.

## 0.2.2610102-beta.5 — reliable recovery shutdown and current AKM

Assistant shutdown no longer stalls when a short-lived writer exits while its
process metadata is being read. Writers stop before the final recovery checkpoint
and ownership release, with ordered shutdown logs and the existing grace budgets.
A failed recovery worker is reported as a failure rather than a successful stop.
No new service, configuration flag or automatic ownership takeover is added.

Regression coverage exercises the actual container entrypoint, graceful PID 1
shutdown, final checkpoint acceptance, owner release and cold restoration of
sessions, SQLite databases and custom paths. Directory and Blob-emulator checks
use the normal container lifecycle. Live ACA Stop, revision-deactivation and
scale-to-zero qualification remain deployment-specific follow-up checks.

The Assistant now ships AKM CLI 0.9.31 with the latest stable 0.9 harness plugins,
0.9.30202610090106, for OpenCode, Claude and Codex. Standard native installation
is unchanged. OpenCode's in-process AKM dependency is aligned with the installed
CLI, and image verification checks that alignment and real recall in all three
harnesses. There are no startup downloads or upstream source patches.

OpenCode remains on its qualified 1.x API. Claude/Codex remote connections remain
experimental, and the disclosed dependency/platform qualification limits remain
unchanged. See the [release runbook](docs/operations/release.md).

## 0.2.2610101-beta.4 — richer Discord and Slack conversations

Discord channel mentions now create or reuse a conversation thread, with a
normal-channel fallback when thread permissions are unavailable. Both apps
show tool activity, stream reply updates and keep an active working indicator
until the agent finishes or asks for input. Discord also maintains its typing
indicator during long-running work.

Questions and permission requests use requester-only buttons in the original
conversation. Multiple-choice, multi-select and custom-text answers are
supported; permission approval remains explicit. Slack adds a requester-only
Stop button for active work. No slash commands, services or configuration flags
are added, and existing policies, allowlists and conversation history remain.

Guardian MCP supplies scoped live progress and tool name/status only, without
exposing tool arguments, outputs or private reasoning. Intermediate tool-call
messages no longer prematurely complete a job. Automatic reply delivery still
requires the Portal to remain running; a restart preserves native work/history
but does not recover pending notifications or button state.

Discord needs thread and reaction permissions for those optional affordances.
Slack buttons require Interactivity to be enabled; tool reactions additionally
use the optional `reactions:write` scope. Missing reaction permission does not
prevent replies. See the [Discord](docs/portals/discord-setup.md) and
[Slack](docs/portals/slack-setup.md) setup guides.

AKM, native harness versions, experimental remote status and the disclosed
dependency/platform qualification limits remain unchanged from beta.3. See the
[release runbook](docs/operations/release.md).

## 0.2.2610093-beta.3 — automatic replies for long-running work

Slack and Discord now keep tracking running Guardian jobs until they complete,
fail or need explicit input. The old overall reply deadline and raw job-token
handoff are removed. Work that takes longer than the initial wait receives one
"still working" notice, followed by the result in the original conversation.
Each MCP request still has a bounded timeout; no new service, setting or queue
is introduced.

Conversation continuity is saved before sending the progress notice so follow-up
messages remain queued behind active work. A failed progress notice is logged
without abandoning the job. Existing permission approvals remain explicit.
Automatic final-reply delivery requires the Portal to remain running; a Portal
restart does not cancel native work but does not recover pending notifications.

The Assistant builds the unchanged Supercronic v0.2.49 source with Go 1.26.9
in a standard build-only Docker stage, correcting newly reported HTTP/TLS
denial-of-service advisories in the older Go runtime of its upstream prebuilt
binary. The compiler is not shipped and no upstream source is modified.

AKM, native harness versions, experimental remote status and the disclosed
dependency/platform qualification limits remain unchanged from beta.2. See the
[release runbook](docs/operations/release.md).

## 0.2.2610091-beta.2 — reliable Slack connections

The optional Discord/Slack Portal now runs on Node 24.21.0 LTS with the official
Debian 13 slim base, using its SDKs' supported runtime. This fixes Slack Socket Mode authenticating successfully
but repeatedly disconnecting when Bun's built-in WebSocket implementation lacks
the SDK's heartbeat APIs. Existing bot tokens, allowlists, permissions and
conversation databases are preserved; no account reconfiguration is required.

Portal health follows the current native connection instead of retaining the
initial login result. Slack's SDK handles reconnection, and a disconnected portal
does not stop the Assistant. An image-backed regression test exercises genuine
heartbeat frames, message acknowledgement and delivery after reconnection.
The image uses standard Node HTTP/SQLite APIs without SDK patches, startup
installs, new services or additional operator settings.

AKM and its harness plugins remain at the versions shipped in beta.1. OpenCode
remains on its qualified 1.x API; Claude/Codex remote connections remain
experimental. Previously disclosed dependency exceptions and the ARM64 Admin
startup qualification limit remain unchanged; see the
[release runbook](docs/operations/release.md).

## 0.2.2610081-beta.1 — current AKM and date/build releases

The patch format changes from `yyMMddHHmm` to `yyMMdd<build>`: two-digit
UTC year/month/day plus a daily build number starting at 1. Examples:
`0.2.2610081` and `0.3.2612225-beta.1`. Alpha, beta and rc suffixes remain
supported. Release tools compare date and daily counter separately, including
multi-digit builds and next-day resets, and accept the 0.1 → 0.2 boundary without
rewriting historical tags. See the [release runbook](docs/operations/release.md).

The Assistant now ships AKM 0.9.30 and matching 0.9.30202610090106 plugins for
OpenCode, Claude and Codex, installed through their standard native mechanisms.
There are no startup downloads, vendor patches or extra services. OpenCode remains
on the qualified 1.x API while upstream AKM/OpenCode 2 integration is pending.

Recovery guidance now explains draining the previous deployment, allowing final
checkpoint/ownership release and using exact-owner unlock only after confirmed
termination (#14). Native remote naming guidance covers Claude's supported
display prefix and the pinned Codex hostname limitation (#15); recovery identity
is unchanged. Both remote integrations remain experimental. Scoped dependency
exceptions and unqualified ARM64 Admin startup remain disclosed in the runbook.

Recovery verification scripts use standard subprocess handling with separate
JSON stdout and diagnostic stderr. A degraded-state warning no longer causes a
spurious JSON parse failure in directory or Blob upgrade qualification.

## 0.1.2610081904-beta.2 — reliable upgrades and idle native remotes

Assistant recovery no longer rejects valid checkpoints or surviving receipts
because image dependencies changed. Package versions remain diagnostic provenance;
native tools own their database upgrades. Retried startup does not invalidate a
receipt solely by advancing the ownership epoch. Backup inventory limits no
longer block startup of an already receipted home or provisioned first-run data.

Coverage edits now use the existing destination and leave newly excluded paths
untouched. SQLite created in selected directories is detected and snapshotted
without requiring manual registration. Overdue/failed checkpoints warn and retry
without shutting down a working agent. Invalid optional remote-worker settings
no longer prevent OpenCode from starting, and image activation verifies content
IDs rather than tag spelling or an assumed single replica. Operator-owned Compose
add-ons can build normally without fhold demanding a pre-existing image reference.

Identity, supported checkpoint formats, checksums, database integrity, path
boundaries and exclusive writer ownership remain enforced. Regression tests and
published-image upgrade smokes cover cold storage, surviving local state and
restoring a checkpoint made by the upgraded image.

Optional scheduling, reconciliation, knowledge hooks, keep-alive, native-worker
and diagnostic failures no longer stop a usable agent. Reconciliation starts in
the background and retries. CLI status, Admin Overview and the built-in admin
skill show actionable warnings separately from core readiness. Invalid numeric
tuning uses safe defaults; failed status writes retry and an unavailable optional
probe does not invalidate recovery ownership. Real-image smoke tests stop optional
processes and verify native sessions and shell tools remain usable.

Native remote supervisors now wait for required subscription sign-in before
launching Claude/Codex workers. Fresh unsigned-in instances can become idle and
stop conditional keep-alive normally; sign-in is picked up on retry or the existing
worker restart. Failed account checks and unknown signed-in activity remain
conservative. No new enablement flag or activity expiry is added. The standard
image smoke runs with both remotes at their default-on setting and verifies real
native work keeps heartbeats running, then stops them when work completes.

Claude/Codex remote connections remain experimental. This release does not move
to OpenCode 2 or add managed-workload identity forwarding. The previously
disclosed, owner-approved dependency exceptions and ARM64 Admin startup
qualification limit remain unchanged; see the release runbook.

## 0.1.2610061043-beta.1 — qualified setup and reliable installation retry

This corrected beta.1 includes the simpler wizard, Apps, native AI settings and
entire stopped-instance import/export introduced below. Installation failure
recovery now keeps its controls busy until the native snapshot finishes, so an
immediate retry cannot race the previous operation. Published earlier beta bytes
remain unchanged.

The complete Linux x64 Admin walkthrough passed fresh installation, independent
instances, app permissions and deferred restarts, cold directory recovery,
cancelled and confirmed full export/import, preserved keys and native history,
and read-only reopening in a second process. Real provider responses and the
controlled native settings regression are recorded separately from account-free
management checks. Claude/Codex remote connections remain experimental; ARM64
Admin startup and the disclosed dependency exceptions remain unchanged.

## 0.1.2610060849-beta.1 — simpler setup, Apps and native AI settings

Admin now has a focused install/import wizard, a compact instance picker and
an app-oriented Apps page. App permissions are configured where they are used;
access-key rotation stays under System. Pending-restart alerts live in the
sidebar and saved settings do not unexpectedly restart active containers.

Agent settings distinguish saved sign-ins from verified working providers.
Common hosted and local endpoints have guided setup, searchable models and an
explicit Test → Use model flow. Provider/model changes use OpenCode's native
configuration API and take effect without restarting the container. Custom
endpoint disabling and account removal are separate actions.

Import/export adds an entire stopped-instance archive, including native sessions,
account state and configuration. Full export and import require all instance
containers to be stopped and explicit confirmation. Portable reviewed-content
transfer and automatic same-instance ephemeral recovery remain distinct options.

The Assistant includes AKM 0.9.26 and matching 0.9.26202610051302 plugins for all
three harnesses, installed through their native mechanisms. Real-image release
gates cover hooks, recovery, history and managed policy on amd64 and arm64.
Claude and Codex remote connections remain experimental. Native ARM64 Admin
startup is not yet qualified; scoped dependency exceptions, including the
approved unpatched `sprintf-js` proxy-logger finding, are disclosed in the
release runbook.

## 0.1.2610050714-alpha.6 — simpler Admin and managed ephemeral support

Admin's System view now presents four compact, collapsed sections in order:
Installation details, Recent logs, Import / export, and Ephemeral container
support. Import/export explicitly transfers reviewed content into a fresh
installation; ephemeral support restores the same instance's runtime state,
including native history and account configuration. Existing CLI commands and
archive formats are unchanged.

Admin and CLI can configure directory or Blob checkpoints for managed instances,
inspect checkpoint status, initialize an explicitly confirmed fresh namespace,
and restore while application writers are stopped. Configuration changes remain
pending until confirmed activation. Recovery is opt-in, credentials remain
private, and no cloud administration, sidecar, startup installer or new service
is added. See [configuration and safe transitions](docs/assistant-recovery.md).

Recovery now fills missing ephemeral files and registered SQLite databases when
the exact accepted receipt survives on a persistent mount, without replacing
newer surviving state. Unreceipted partial state still fails closed. Reading an
atomically published recovery status no longer falsely fails when its previous
inode is replaced; strict snapshot capture checks are unchanged.

Includes selection and lifecycle regressions, a concurrent status publication
test, and real Electron/Docker setup, import/export and cold-recovery checks.
The native-worker retry fixture now flushes its output before exiting and allows
the existing bounded process-group cleanup; no runtime retry delay is changed.
Fresh CLI/Admin installs use the matching public Docker Hub images. Existing
homes, names, ports, credentials and policies are preserved during upgrade.
Claude/Codex remote workers remain experimental; ARM64 Admin startup remains
unqualified. Previously reviewed scoped dependency exceptions remain disclosed.

## 0.1.2610050129-alpha.5 — mount-aware recovery and deferred Admin restarts

Runtime recovery now supports explicit directory exclusions, required independent
mounts and opt-in network-mount discovery through the versioned
`FH_RECOVERY_INCLUDE_FILE`. Ordinary local volumes keep their coverage.
Registered SQLite and WAL/SHM paths must remain local and cannot be excluded.
Missing required mounts and changed ownership policies block startup rather than
restoring historical files over independently persistent content.
See [the policy and stopped-writer transition](docs/assistant-recovery.md#independently-persistent-mounts).

The image adds private read-only `fhold-recovery inspect` and confirmed offline
`restore --confirm-stopped` without starting application writers. Legacy catalogs
remain readable; catalog 3 requires a supporting image. Existing namespace policy
changes require a reviewed transition to a fresh namespace. Portable backup stays
the fresh-install content-transfer path, with no new runtime authority or archive
conversion.

Admin settings save without immediately restarting containers. A persistent
pending-restart notice survives closing/reopening and instance switching.
Users can confirm activation now or restart later; failed activation leaves
changes pending. Explicit start/stop/restart and native setup interruptions also
require confirmation. CLI status reports pending activation, and successful
activation clears it through the same shared control plane.

Includes mount-policy regressions, real directory/Blob-emulator cold replacement,
read-only external-content preservation, offline restore and native AKM harness
checks. GitHub release gates now exercise directory recovery on native amd64 and
arm64 runners. Actual SMB/NFS/FUSE hosting, real account renewal/reconnect and
measured RPO/RTO still require deployment-specific qualification.

Fresh CLI/Admin installs default to the matching public Docker Hub images.
Publishing does not restart or upgrade existing instances. Claude/Codex remote
workers remain experimental; native ARM64 Admin startup remains unqualified.
Previously reviewed scoped dependency exceptions remain disclosed.

## 0.1.2610041911-alpha.4 — managed harness settings and simpler instance selection

OpenCode, Codex and Claude now load operator-owned native policies from the
instance's `config/` directory. Edit the files and restart; no image rebuild,
new service or cloud-specific configuration is needed. Updates preserve edits,
and the files are mounted read-only inside the Assistant. See
[the file map and examples](docs/managed-harness-configuration.md).

Built-in AKM/fhold hooks use native managed registration, with no personal hook
approval required. **Custom-hook behavior changes:** the managed-only defaults
suppress user, project and ordinary plugin hooks. Add reviewed custom hooks to
the native managed settings if needed; plugin skills and MCP servers remain
available. Managed policy is deployment configuration, not part of portable
knowledge backups; preserve and reprovision it separately.

Upgrade the CLI/Admin and Assistant image together. Activation checks image
compatibility, preventing an older image pin from silently losing its hooks.
Existing image pins remain explicit choices. See [alpha.3 upgrade instructions](docs/managing-fhold.md#update-an-existing-installation).

New named instances live under `~/fhold/instances/<name>`, leaving room beside
`instances/` for backups, docs and other local files. One global CLI `--name`/`-n`
accepts a directory name under that root or an absolute path, with precedence
argument → optional `FH_HOME` → current directory. The selector works before or
after commands. A DNS-safe name is also the initial container/hostname identity;
there is no separate instance selector or install-name option. Existing saved
identities are preserved when selecting a home by name or absolute path.
Admin suggests the folder as a new instance is named; its unnamed default is
`~/fhold/instances/default`, and custom folder choices remain supported.
Existing homes, project names, ports, credentials and data are not relocated or
changed automatically. Alpha.3 binaries still require `FH_HOME`; the new global
selector is available in alpha.4.

Admin and CLI now link directly to the matching public Claude Desktop extension.
Installation, management and release documentation have been aligned with the
public GitHub/Docker Hub distribution and native configuration paths.

Linux x64/ARM64 CLI, Admin AppImages and the optional unsigned MCPB are built
on GitHub with checksums and an asset manifest. Fresh installs select the
matching pinned public images. Claude/Codex remote workers remain experimental;
ARM64 Admin startup remains unqualified. The previously approved, scoped
[dependency exceptions](docs/operations/release.md#current-advisory-exceptions)
remain in effect; this is not a clean-audit claim. Publishing does not update
existing running instances.

## 0.1.2610040821-alpha.3 — public Linux alpha

First public GitHub/Docker Hub release: standalone Linux x64/ARM64 CLI, optional
Admin AppImages, Claude Desktop extension, checksums and asset manifest. CLI and
Admin fresh installs use the pinned public `fwdslsh/fhold-assistant` image;
optional Guardian/Portal use their matching public images. Images support amd64
and arm64 and are signed through GitHub Actions. No Docker Hub login is needed.

Includes the dependency refresh, native fhold plugins and shared image-baked
skills for OpenCode, Claude Code and Codex. Optional conditional HTTP keep-alive
uses the existing scheduler and can run with user scheduling disabled. Native
completion/cancellation handling prevents stale activity from keeping instances
awake; append-only history does not count as live work. Older AKM catalogs no
longer prevent startup. See [keep-alive configuration](docs/harness-plugins.md).

Assistant now runs as `fhold` at `/home/fhold`; its OpenCode HTTP username is
`user`. Custom deployments must update old mount paths, absolute plugin/backup
paths and clients before upgrading. Managed host data directories are preserved.
Existing local-build homes retain their namespace; they do not silently switch
to public images. Native plugin customizations and consent are preserved.

Claude/Codex remote workers remain experimental. ARM64 Admin is cross-built,
not native-startup-qualified. The owner approved narrow, expiring exceptions for
three npm-bundled denial-of-service advisories and the existing unsigned MCPB
build-tool advisory; see [scope and expiry](docs/operations/release.md#current-advisory-exceptions).
Raw reports remain visible; no upstream package internals were patched.

## 0.1.2610040740-alpha.3 — unreleased combined source candidate

Combine the dependency refresh with native fhold plugins in all three harnesses,
shared image-baked skills, and opt-in conditional HTTP keep-alive using the
existing scheduler. Keep-alive can run with user scheduling disabled. Native
hook approval remains explicit; no accounts or trust decisions are image-baked.

Agents now run as `fhold` at `/home/fhold`; the native OpenCode HTTP username is
`user`. Custom deployments must update their mounts, absolute plugin/recovery
paths and clients before activating this candidate. Managed homes keep the
same host data directory. Customized native plugin registrations are preserved;
use the native plugin manager to update their selected baked versions.

Review fixes use native completion events for failed/cancelled tools and
background subagents, avoid treating append-only history as active work, and
version native fhold plugins with the product release. Older AKM catalogs no
longer prevent startup. The combined candidate passed 496 tests with no skips,
all image smokes, and directory/Blob-emulator recovery. The existing npm security
gate remains unresolved; this is not a published release or merge approval.

## 0.1.2610040637-alpha.3 — unreleased public source candidate

GitHub is the canonical source and contribution host. Product documentation,
package metadata and image source labels use `https://github.com/fwdslsh/fhold`.
The Linux source-build path remains a standalone CLI with locally built images;
public binary/image publishing is not configured. Native remote workers remain
experimental. No runtime feature, installer or provider flow is added by this
source preparation.

Read-only CI runs in contributor forks, and Linux ARM64 CLI release checks use
a native runner. The MCPB source manifest participates in release stamping.
The locked Electron build dependency `http-cache-semantics` is updated to 4.3.0
for the newly reported cache-disclosure advisory. Local agent state and generated
artifacts are excluded from image build contexts.

Assistant uses the supported build-time npm upgrade to pinned 12.2.0. It removes
four bundled dependency findings; three upstream findings still block the
unchanged image security gate. No vendor bundle patches or scan waivers are added.

Refresh workspace dependencies and the native tools to their latest stable
published versions: Claude Code 2.1.289, Codex 0.160.0, AKM CLI 0.9.24 and MCP SDK
2.3.0. All three AKM plugins use 0.9.21202610040615, with the native marketplaces
pinned to the matching verified archive. Bun 1.4.2, Node 24.21.0 LTS and OpenCode
1.18.34 remain current. CI actions are updated alongside Trivy 0.75.0 and cosign
3.1.3. Upstream nested dependency pins are preserved; no vendor internals are
rewritten to force versions.

## 0.1.2610040221-alpha.2 — qualified Linux artifacts

Qualification passed all 473 product tests with no failures or skips, standard
Assistant/Guardian/Portal image smokes, native x64 CLI/AppImage startup and
unsigned MCPB packaging. ARM64 CLI/AppImage cross-builds passed; native ARM64
execution remains unqualified. Real native API, authenticated MCP, provider
readiness, scheduler and restart checks passed, with Claude native tool and
Discord interaction confirmation. See the [qualification summary](docs/operations/alpha-qualification.md)
for evidence scope and remaining gates. These locally qualified artifacts are
not a public-download or stable-release claim.

## 0.1.2610020452-alpha.1 — unpublished Linux candidate

Fresh CLI and Admin setup prefer ports 3810/3830, choosing and persisting a free
pair when either is already in use. Admin hides ports under collapsed Advanced
with automatic selection on by default; manual choices and CLI `--config` remain
explicit. Docker-published TCP ports are considered even without host listeners.
Existing installations keep their saved ports on refresh and update. Availability
is checked before home materialization, not promised as a permanent reservation.

The portable-backup review documents intended use, exclusions, sensitive opt-ins,
restore conflicts and retry behavior, separate native history and grounded follow-up
findings. Operator guidance now explains encryption/snapshot limitations, map
semantics and the difference between CLI revalidation and Admin preview binding.
No backup implementation or real instance data was changed by that review.

## 0.1.2610020403-alpha.1 — unpublished Linux candidate

Use lowercase **fhold** in product copy, UI, manifests, managed instructions and
documentation; the f/hold wordmark and `FH_*` configuration identity are unchanged.
Welcome now explicitly creates a separate instance in an empty or specified new
folder. Setup exposes connection ports and a user-chosen instance name; CLI adds
`install --name`. The existing project-name setting controls container names and
the Assistant's derived OS hostname, with duplicate-name and project-folder
ownership checks. Existing installations are not renamed or adopted.
The new-folder input reuses the existing form styling rather than a separate
component or native unstyled control.
Install help also advertises `--name`, so the CLI path is discoverable.

Regression coverage includes cancellation, folder/selection preservation,
in-flight and duplicate-name refusal, draft retention, native hostnames and two
simultaneously running agents. Earlier artifacts/receipts remain immutable; this
entry does not claim a public release or qualification of untested platforms.

## 0.1.2610020212-alpha.1 — unpublished Linux candidate

Close the compiled host CLI's ambient dotenv/bunfig boundary: unrelated
invoking-directory `.env` must not redirect `FH_HOME`, and `bunfig.toml` must
not alter runtime configuration. All three CLI build commands use Bun's two
native compiler opt-out flags; three real-binary regression cases cover this
boundary rather than relying only on source tests.

Close the Assistant Bun helper/AKM workspace-preload boundary: `/work/bunfig.toml`
must not execute a preload through managed helper launches. The image sets
`BUN_OPTIONS='--no-env-file --config=/dev/null'`; real-image and native-harness
hostile-workspace smoke cover the boundary. These are native runtime options,
not a new launcher or configuration service.

This new version preserves the superseded candidate's immutable artifacts and
receipt. That candidate passed the 380-test no-skip suite, repeated real
Admin/live acceptance and installed CLI/AppImage checks against its source and
artifacts. ARM64 was build-only. See the [qualification summary](docs/operations/alpha-qualification.md)
for later alpha.2 evidence and remaining platform/publication gates.

## 0.1.2610020008-alpha.1 — superseded unpublished Linux candidate

First independent fhold runtime candidate: persistent OpenCode/AKM agent,
restricted recurring work, optional authenticated Guardian MCP/Discord/Slack,
shared CLI/local Admin operations and own-backup/native-history recovery.
The refined Admin remains a local utility with explicit instance selection.

Timestamped UTC versioning is frozen across Linux artifacts and local images.
Public publishing and Windows/macOS native packaging are deferred. Verification
evidence and remaining gates are recorded in the implementation documents;
this entry does not claim publication or complete release readiness.
