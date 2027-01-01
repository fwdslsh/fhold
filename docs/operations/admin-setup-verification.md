# Admin verification

Apply the [Admin interface standards](../technical/admin-design-system.md) to all
screens and reusable components. Do not qualify a design from only the library
or Overview, or treat an axe pass as visual approval.

## Admin settings and app updates

**Settings** on Welcome, the sidebar and the error view opens
the app's own settings page, without changing the selected instance or its
drafts. Hosts now live on this page, not in a modal or the instance
picker. Add/Edit/Check/Remove retain their native
backends. Save stays on the page; Open explicitly returns to instance discovery.
Returning from Settings leaves the prior page and all running agents alone.

The implementation follows Gutterpress's standard
[Electron updater and GitHub packaging pattern](https://github.com/dimm-city/gutterpress/blob/849ab469bc2a477214583469ba782de7d6e3c55e/packages/desktop/electron/updater.ts),
reviewed with its builder configuration. fhold uses public updater APIs and a new
native updater when changing channels, not Gutterpress's private channel-field
assignment. fhold also enables automatic downloads by default, as requested.
The preference remains **Stable** even in an installed beta. Beta receives beta
and stable releases; Alpha also receives alphas. Checks run at launch and every
four hours while Admin is open, with throttled focus checks. The download
preference controls whether Admin downloads in the background or offers
**Download update**. Settings also offers **Check now**.

The update notice is visible outside Settings and offers **Download update** or
**Install update**. **Later** dismisses the current notice. In Settings,
**Updates** puts the current version, status and next available action together.
Release channel and automatic downloads are saved when changed. **Installation**
shows the application menu state and offers **Add to menu** or **Replace menu copy**
where applicable. A downloaded official update installs when release
builds close. To replace a Linux PR preview with a newer official release,
choose **Install update** and confirm **Install and restart**. The confirmation explains
unsaved forms and sign-ins and that agents remain running. Channel changes
disable the old staged install and do not downgrade. Missing feeds (including
before the first stable release), rate limiting, offline downloads and unwritable
AppImage locations remain actionable update errors, not whole-app failures.
Source runs, extracted installs, Windows and macOS explain why self-updating is
unavailable. Older builds with updating disabled cannot adopt the new behavior.

Qualification: test Settings from Welcome, a local instance, SSH, an ACA view
and a failed instance; edit/check a connection; go Back with a dirty instance
form; exercise stable/beta/alpha, manual downloads, progress, ready
download, cancelled/confirmed restart and failed downloads. Check narrow/200%
text layouts and keyboard focus. Use temporary profiles only. The packaged
startup smoke verifies default preferences and real Settings IPC; renderer/unit
fixtures do not prove a public-to-public update installation. Both generated
Linux architecture feeds must identify their exact AppImage bytes and ship in
the release. See [release gates](release.md).

## Overview image information

Overview shows each existing container's image tag from Docker's Compose status,
with one bounded image-only inspection when Compose omits it, not the tag saved
in instance settings. Stopped containers retain their reported image tag; missing
metadata says **Not reported**. Digest-only images show their digest,
and an untagged reference is shown as-is without inventing a `latest` tag. The full
reported reference is available on hover. Status and image version remain separate.

The available image tag beside Update is the published runtime cohort included
with the tool managing that instance. SSH instances report the exact bundled helper's cohort,
not the desktop app's version. This is not a live registry lookup; custom image
pins remain preserved by the existing update operation. Matching tags do not
disable Update or establish that mutable tags/content are current. Missing version
metadata does not block management. No automatic container update or restart is added.
Missing metadata gets an explanation and **Open host connections** action.
Choose **Check**, then reopen the instance. The matching private management
helper is supplied automatically, including from unpublished builds. This does
not replace an operator-installed CLI or update containers. Existing management
sessions retain their executable until closed; no submitted command is replayed.

Manually check mixed container versions, stopped/unhealthy services, missing Docker
metadata, long custom tags, narrow widths and 200% text size. Confirm Update remains
adjacent to its available tag, lifecycle actions are separate, refresh does not
replace observed tags with saved intent, and cancelling Update performs no mutation.

## Selecting, opening and creating instances

Every native app launch opens a searchable card library across all saved hosts.
The header picker returns to it while preserving the selected instance and
unsaved forms; Back returns without switching. Verify progressive results from
local Docker, SSH and Azure, duplicate names on different hosts, search by name,
host and path, and per-host errors. A slow or failed discovery must not block
opening a card from another host. Refresh must ignore late results from the
previous pass. Recents supplement discovery for folders outside configured roots.
No launch or discovery may start, restart or reconcile a deployment.

There is no host browser. **New assistant** and **Import assistant** select their
destination host within the form. Hosts remain in **Admin settings**,
opened using the header gear, with Edit/Check/Remove.
Returning from settings refreshes the library without automatically opening an
instance. **New assistant** / **Import assistant** remain distinct actions.

In **System → Keep-alive**, verify all four modes and their cost
explanations. Enabled modes require a valid heartbeat URL. Saving stages a narrow
deployment patch; choosing Later must leave containers and Azure revisions alone.
Applying preserves unrelated settings, secret references and custom overrides.
Check that changing the mode does not change minimum replicas or scheduling.
Save another Deployment field, then save and revert keep-alive choices: only the
owned pending values should disappear. Test discard confirmation/cancellation,
refresh with dirty input (including typing while the read is pending), Back and
re-entry, successful apply and failed activation. Saved mode/authentication and
pending state must match the authoritative post-operation inspection, without
equating them with observed runtime activity. Failed host discovery must explain
the incomplete list and retry only the affected host.

Verify first use, named local/SSH recents, local folder cancellation, unavailable
homes, discovery failure/retry, host Edit/Check/repair/remove, and an in-flight
status read before browsing. In particular, finishing discovery from an ACA view
must not reopen it over the chooser. Back preserves target/drafts and focus; an
explicit Open still uses native switch validation. Import review keeps its
source/destination on Back and never applies without confirmation. Test desktop,
narrow and 200% text layouts, keyboard order, visible errors and unchanged window size.

The refined desktop layout uses a stable, top-aligned library rather than a
centered launcher card. New/import retain distinct, consistently anchored wizard
steps; compact task identifiers do not reintroduce the removed Welcome/Create
headings. Overview groups the named assistant, observed status, location, path and
OpenCode action in one identity block, followed by a single service/image/status
inventory. There are no duplicate status summary cards. Settings uses connection
and update-preference rows, with successful diagnostic detail collapsed. Small
windows use compact navigation and wrapping lists, not window resizing. Instrument
Sans and its OFL license ship locally; typography needs no network/font service.

Visual qualification must inspect the actual renderer screenshots for first use,
recents, local/SSH discovery, errors, new/import choose/review, Overview, Settings,
the connection editor, narrow layouts and 200% text. The Chromium walkthrough uses
synthetic IPC responses, not real SSH/Azure connectivity or provider readiness.
Packaged startup remains a separate native preload/settings check.

Repeat the four management pages for local Docker, SSH and a capability-limited
platform snapshot. Navigation, Apps order and System card order must match.
Unsupported fieldsets must stay visible and natively disabled, with adjacent
reasons; image/lifecycle actions must stay in place rather than disappear. Verify
an unavailable field cannot invoke IPC by pointer or keyboard, while logs and
supported lifecycle controls still work through the selected connection. Refresh
must preserve the selected page/log filters and never access local provider
credentials or wake an idle agent. An opening error omits an unknown location
instead of showing “Selected fhold home”; Choose another assistant remains usable.

## Current wizard and Apps

The current preview removes the Welcome/creation headings and duplicate naming
screen. The wizard has one editable name, background Docker/Compose checks,
collapsed Advanced for folder/ports, Install below Advanced, and a single
Cancel action on the first step. After installation, Finish later leaves the
agent running. Successful prerequisite checks
are hidden; failures show guidance, official Docker/Compose links and retry.
The header assistant button opens location cards without discarding drafts. Apps
and System cards open dedicated pages; Back restores the originating card's focus.
Verify a typed draft survives Back, reopening and snapshot refresh. Views use the
available width and left-aligned headers. Welcome offers an **Import assistant** card. Import has
Choose folders → Review & import steps, independent export/destination controls
and a separate review screen. Back exists only on review, keeps both choices
and requires a new preview; Cancel exits. No installation control is moved,
hidden by an import toggle or reused as import authority. Preparation still goes through
the existing native empty-folder validation; installation and full-instance
import use the existing control-plane operations and protections.

Whole-wizard qualification is now required before beta.1 rollout acceptance, no longer
deferred. The rendered harness and packaged startup smoke follow this single-form
wizard; provider setup follows the model-first native Test → Use → Continue flow.
See [AI-account verification](admin-provider-verification.md) for the separate
scoped provider evidence. Compilation and an AppImage build alone do not qualify
the installation workflow or client readiness.

On 2026-10-06, the current-source Electron walkthrough against published alpha.6
completed the fresh install, portable import preservation, stopped-runtime recovery,
real `opencode-go/gpt-5.6-luna` response Test, explicit native Use, setup Continue,
managed-hook refusal, sidebar/layout checks and postponed/confirmed CLI-generated
settings restart. It then stopped on an obsolete Claude instruction wording
assertion; the matching release link was correct. Earlier attempts found stale
two-screen wizard selectors, asynchronous Cancel/focus waits and a harness
top-level `await import` expression. These were test-harness failures, not proven
product defects, and have been corrected without production behavior changes.

Subsequent qualification used the published beta.1 images and a disposable
desktop profile. The real Go setup Test/Use/Continue, a response after restart,
and a guarded MCP response succeeded. These are explicit vendor requests, not
inferences from saved credentials. Response budgets include failed walkthroughs;
the account-free management fixture never claims provider readiness.

The walkthrough found an installer retry race: failure recovery released the
busy state before its snapshot finished. The owning renderer now keeps that
read inside the operation. Static and native Chromium regressions verify the
disabled visible Install button, no second preparation during recovery, the
inline error and a successful distinct-name retry. The current Admin source
suite passes **121 tests / 842 assertions** and Chromium passes **107 assertions**.
No production settings, image repair or extra service was introduced. Corrected
source receives a new immutable release identity; previously published bytes
are not replaced.

The final October 6 native Electron/Docker management walkthrough passed with
49 screenshots and 53 audit records, no serious/critical accessibility findings
and no horizontal overflow. A second process also passed read-only reopening
and manual-switch persistence. The walkthrough verified fresh installation,
portable-content preservation, two healthy independent named instances, immediate
duplicate-name rejection and distinct-name retry, app permissions/draft isolation,
confirmed and deferred restarts, cold custom-file/SQLite recovery, live-writer
refusal, full export/import cancellation and confirmation, Back/Enter behavior,
preserved identity/keys, resumed native history and stable window dimensions.
It used the published `0.1.2610060849-beta.1` images and corrected Admin source;
native confirmation answers were simulated, not vendor sign-in or consent.
Its report explicitly records `providerReadiness.attempted=false`, zero vendor
requests and incomplete provider setup. Earlier real Go responses remain separate
evidence; account-free management success is not provider-readiness proof.

Apps presents OpenCode first, followed
by Claude Desktop, Claude Code, Codex, Discord, Slack and MCP, replacing the old client
tabs/chat/native groups. Claude Desktop and Claude Code are separate rows of the Apps index. Bot-specific tokens and user
mappings live with that app. Each app/network form saves only its own settings;
bot enablement retains the existing shared MCP dependency. Credential handling,
native consent and restart confirmation still use the existing APIs. Renderer
fixtures and the full E2E harness are aligned to these controls. Live bot-token,
external pairing and per-app-save qualification must be reported separately;
they are not implied by source tests or a running container.

App permissions use inline controls. The rejected People &
access / Access keys destinations, policy table and per-key cards are removed.
Apps owns inline Chat only, Read files and Full access choices. Normal
Discord/Slack setup never exposes a fhold key or offers a saved-access picker.
Claude Desktop/MCP explicitly create a connection before showing the copy step
required by the external app. The Saved app connections page in the App connections group
of Apps edits existing permissions through visible Manage buttons.
Permission dialogs have no copy/replace/remove controls. Its
App connection keys section provides confirmed rotation and then a copy-new-key
action. Existing identities, values, bot mappings and policy contracts stay
unchanged; no app registry or inferred external assignment is introduced. Tests
now cover the current Apps and System controls. The full live gate checks explicit
connection creation, private IPC clipboard copy, cancelled Full access, and app
draft isolation; completion is recorded only after the walkthrough passes.
Source review, typechecking and AppImage builds do not prove client readiness.
Management notifications
and pending restart appear at the sidebar bottom; setup feedback remains visible
inside the wizard. Native restart confirmation and postponement remain unchanged.

For this preview, manually check first-launch choices, one-click previous-instance
opening, name-based folder suggestions, custom-folder preservation, navigation,
default-collapsed Advanced, background check/retry states and installation.
Check that the picker appears in the header above navigation, location and assistant
cards navigate correctly, and requirement guides open normally before selecting a home.
After installing in a disposable home, Finish later must not stop the agent;
reopening must resume account setup. Review full import with a disposable export:
the startup Import choice must open the independent form, Review import must
open a separate review screen, Back must preserve both choices and invalidate
the preview, and cancelling either the flow or native confirmation must copy
nothing. Enter in the import form must preview, never install or apply. Import
must retain digest binding, native confirmation and stopped-writer checks;
changes made during a pending preview cannot produce a stale actionable review.
Product navigation must never resize the window.

For Apps, open each app with keyboard and pointer at normal/narrow sizes
and 200% zoom. Check that OpenCode is first, only the chosen app's controls appear,
Claude Desktop and Claude Code each open from their own row, and no saved-access picker,
shared token selector or separate remote
group remains. In a disposable instance, edit two apps, save one and verify the
other draft remains unsaved and the saved configuration is unchanged for that
other app. Repeat for the two network forms and for bot-token/user-mapping saves.
Confirm denied empty bot allowlists, blank-token preservation, failed-write
draft preservation, copy-only connection keys, pending restart and cancelled restarts.
Check that alerts appear at the sidebar bottom without clipping at normal/narrow
widths or zoom, including when mobile navigation is collapsed. Setup errors must
remain visible rather than moving into its hidden sidebar. Rotating a key and
applying pending settings must still offer native confirmation and restart later.
MCP cannot be disabled while a saved bot requires it. Run the usual native
account/pairing verification only after explicit sign-in and workspace consent;
startup or a running container must never be presented as a connected client.

After final design approval, manually review inline permission choices and the
Saved app connections list at narrow sizes and 200% zoom. There must be no
access-manager sidebar, policy matrix or credential cards. Check keyboard focus,
native radio navigation, Cancel/Escape, duplicate/invalid labels for explicitly
created separate access, and failed-write messages. In a disposable home, complete a
personal Discord bot setup without seeing a fhold key, then give an allowed
person restricted permissions through Save person permissions without a
key-naming task. Saving a mapping must
not silently allow that person or change other mappings. Returning to bot
permissions must warn if access would increase.

For Claude Desktop/MCP, choose permissions, select Create app connection, then privately
paste the copied key into the app (never into test output). Read-only refresh or
opening setup must not create access. New external access keeps the prior Read
files default and receives an automatic unique name. Confirm that reopening Admin
does not infer an app assignment or create a key. Edit an existing connection's
permissions through Saved app connections → Manage instead of creating another. Names
must not be presented as detected external assignments or connected-client readiness.
Copy occurs only on request in connection details or after explicit System key
rotation; there is no
connection-key reveal field. Unsaved permission changes must not offer a
misleading copy/connect action before Save permissions.

Edit reused access, cancel the impact confirmation and verify nothing changed.
Confirm a change and verify only that identity's policy changed, its ID/key and
conversation ownership survived, and other app drafts remained. Explain known
bot assignments and unknown external reuse before confirmation. Bot saves must
preserve the assigned credential. Explicitly creating separate access must warn
about separate conversations; never silently fork identities,
transfer sessions or revoke old access. Concurrent changes reject stale saves.
Full access still requires confirmation. OpenCode/Claude remote connection/Codex retain native
consent and must never display Guardian restrictions as their own permissions.

In Apps → Saved app connections → App connection keys, select an existing connection and cancel rotation;
verify nothing changes. Confirm rotation and verify that only its key changes,
permissions and conversations survive, bot keys use the normal deferred apply
path and external apps must update. Copy new key must appear only after successful
rotation of that selected connection. Permission dialogs must have no maintenance
controls. Connection-key values never appear in renderer fields or persist in
preferences. A missing connection must not select more privileged access. Read-only
status checks must not reset drafts. Saved changes remain pending until successful
explicit activation; restart later is still offered.

## Final automated qualification

Use a disposable explicit `FH_ADMIN_E2E_HOME`, separate ports and a fresh desktop
profile. Never launch the test against a real user home. Required image tags must
match the frozen candidate. Test retains evidence according to its explicit
retention controls; do not delete state implicitly.

```bash
bun run --cwd packages/electron test
bun run --cwd packages/electron bundle
bun run --cwd packages/electron test:e2e
```

For an SSH instance, the opt-in packaged smoke selects an existing disposable
SSH instance in the built AppImage. An optional fifth argument also installs a
new instance through the wizard into an empty remote folder:

```bash
node packages/electron/scripts/smoke-ssh-admin.mjs <AppImage> <CLI> <SSH-alias> <absolute-disposable-home> [<new-remote-home>]
```

The rendered harness verifies separate first-launch setup/open/import
choices, the single editable new-agent name, collapsed Advanced, and import
folder/review navigation with draft preservation, at normal/narrow sizes and
200% zoom. Real Tab, Shift+Tab and Enter input must check task order and
focus after setup/import Back. Retain checks for named recent/folder selection, explicit
new-folder setup and cancellation, refusal to open empty folders as existing
instances, non-empty-folder preservation, duplicate-name rejection
before installation, and two simultaneously running named agents with distinct
ports and actual container/OS-hostname checks. Fresh setup keeps Advanced collapsed
and automatic selection enabled. The primary exercises manual overrides; the
second chooses ports automatically while the defaults are deliberately occupied,
without opening Advanced. It also verifies install and startup
recovery, provider readiness, clickable OpenCode, MCP details, private credential copy,
configuration, backup/own-backup restore, keyboard/accessibility and user-controlled
window size. Full provider readiness needs real provider input and normal billing.
Use private provider-key files rather than command arguments.

For approved real Go qualification, supply `FH_ADMIN_E2E_PROVIDER=opencode-go`,
`FH_ADMIN_E2E_MODEL=gpt-5.6-luna`, and `FH_ADMIN_E2E_PROVIDER_KEY_FILE` pointing to a
private file. Do not print its contents. A successful full run requests four small
responses: primary setup Test, post-restart native readiness, a guarded no-tool
MCP response, and second-instance setup Test. Saving sign-in and selecting Use do
not request a response. Obtain current billing approval and account for native
transport retries before rerunning; a failed harness run does not reset the
approved response budget. Do not label the management-only fallback as complete
provider setup. Preserve credential-bearing test homes and evidence privately.

The launcher also starts a second real Electron process with the same disposable
desktop profile. It must show the assistant library without selecting the
last-used home, rewriting preferences/intent or starting containers. Explicitly
opening its saved card must remain read-only. The sidebar returns to the library.
Unit tests cover missing, empty, incompatible and corrupt previous homes without
silently opening an older instance, writing data or starting fresh setup.

Sidebar checks compare the selected assistant button against the actual
selected snapshot, verify the library and return flow, and require no subtitle,
footer, visible path or Refresh button in that button. Overview
owns the complete path and container status. The rendered walkthrough covers
long names, clearly unavailable status, automatic recovery on focus, keyboard
traversal, expanded narrow navigation and 200% zoom, with 44px action targets and
no horizontal overflow. Long identities and transport failure are explicitly
isolated renderer fixtures, not real Docker outages. Unit tests verify the
15-second visible-window polling, busy/hidden pauses, coalesced reads, read-before-
switch coordination, cancelled/failed switching, drafts/key/review preservation
and unchanged configuration baselines. Runtime status does not claim provider/
account readiness. Only the harness manually resizes for responsive checks;
product navigation and status checks never resize windows.

Screenshot checks focus only the owned test window and bound the complete
render/accessibility/capture wait. A stalled native renderer must fail the test
instead of hanging indefinitely; test focus and sizing are not production behavior.

System has one view with four collapsed sections, in order: **Installation
details**, **Recent logs**, **App connection keys**, **Backup and recovery**.
The backup hub contains **Automatic Assistant backups**, **Export / import
Assistant backup**, and **Other export options**.
Static and rendered checks verify this order, the names, matching setup import
labels, keyboard traversal and navigation without duplicate backup/diagnostic
view containers. The primary export/import action packages a validated Assistant
checkpoint; other options retain reviewed portable content and the explicit
whole-instance stopped snapshot. Automatic backups use the same native recovery
engine and common location/interval/coverage form on persistent and replaceable
containers. There is no separate ephemeral-container settings mode.

The focused Chromium provider test also loads initially uninspected non-Docker
backup settings, inspects them through the real renderer action, saves a mounted
path with literal percent/Unicode characters, and checks the pending-change
banner without applying it. It verifies directory-picker capability, truthful
directory/identity authentication text, stopped versus scaled-to-zero eligibility,
and the unavailable ACA offline-restore reason. Desktop and 320px screenshots
use Admin's native dark theme and include accessibility checks. IPC responses are synthetic: this
proves renderer behavior, not a live ACA deployment or restore.

The focused renderer test also previews a checkpoint package, invalidates the
preview when any target path changes, and verifies default-cancel confirmation
before submitting the exact reviewed digest and empty-home/backup destinations.
A separate native-image integration exports with repeating backups disabled,
preserves committed SQLite WAL content, imports before host defaults are seeded,
and verifies the real receipt with normal offline recovery. Source settings,
data and ownership remain unchanged; this is not live SSH/ACA qualification.

The full-instance journey creates a native OpenCode session, refuses export
while containers are live, verifies default-cancel native dialogs, stops through
the normal Admin action and exports the entire home. It opens an empty folder
without installing first, previews without creating the destination, cancels
without writes, checks that Back retains both choices and invalidates the preview,
and that Enter previews rather than applying. It then imports while preserving exact stack intent and account
keys. No containers start during import. After an explicit confirmed Start,
the original session must be visible through the authenticated native API.
The restored home has the same project identity; the original is kept and never
restarted concurrently. Window size remains unchanged. The private directory
export, restored home and screenshots are retained with test evidence. Native
vendor reconnect is a separate account/client qualification; this test does not
claim that a vendor will accept an expired copied token.

The save/apply journey postpones a settings restart, checks that the actual
container ID and runtime environment remain unchanged, reopens the instance,
and checks that the pending banner survives. After confirmation it verifies a
new healthy container, the saved runtime settings and the cleared banner. Only
the human response to the native dialog is simulated; persistence, IPC and Docker
are real. Every expected prompt is accounted for, and Escape/default choice must
postpone. Unit tests also cover failed activation, failed image verification,
settings edited during activation and live credential changes that need no restart.

The managed recovery journey uses the normal Admin IPC and shipping Compose
assets, with the native `fhold-recovery` command from the selected image. It
checks the portable/runtime distinction, saves an opt-in private directory and
custom file/SQLite coverage without restarting or initializing, refuses offline
operations while writers run, and verifies default-cancel native confirmations.
After a confirmed stop it initializes an unused namespace, inspects coverage,
starts normally and verifies a fresh **accepted checkpoint**, not merely a PID.
It then removes the running containers through normal Stop, validates recovery
offline, starts fresh containers and verifies restored custom account-style
files and SQLite integrity/content. These custom paths are under the disposable
container's `/tmp`, outside every persistent bind mount: the test must actually
lose them on Stop and recover them from the checkpoint, not merely read a
surviving host volume. The persistent native data and exact receipt survive,
exercising mixed-storage recovery. Focused engine tests also preserve newer
surviving files/databases and refuse unreceipted state, orphan WAL and corrupt
objects before target writes. The second named agent remains independent.
Window size must remain unchanged throughout. Reports and private checkpoints
are retained separately from credentials. This local-directory qualification
does not certify a real network filesystem, Blob account or vendor sign-in.

Focused library/CLI tests cover arbitrary coverage lists, stale saves, optional
earlier intent defaulting off, final instance identity, private storage credential
presence without disclosure, no portable credential copy, persistent restart
tracking, audited mounts/stop grace, and refusal to silently change accepted mount
ownership. Paused, restarting and one-off project writers also block offline
operations. Failed operator runs remove only their uniquely named container;
cleanup uncertainty must be reported, never hidden as a successful restore.

Linux needs an accessible display or Xvfb and a compatible Electron runtime.
Use native Node.js 22.12+ for the launcher/tooling. The E2E launcher invokes
Electron's installed official `install.js` before reading its runtime path;
there is no custom downloader or runtime container install.
Missing display, Docker, image or provider prerequisites are blocked integration
gates, not passes. Static DOM/CSP tests and bundle checks remain useful but cannot
replace rendered verification.

For a focused Knowledge check, build `bun run --cwd packages/electron bundle:e2e`
and prepare Electron with `node packages/electron/node_modules/electron/install.js`.
With an already running **disposable** local instance and desktop display, run:

```bash
FH_HOME=/absolute/disposable-home FH_ADMIN_E2E_OUTPUT=/tmp/knowledge-check \
  packages/electron/node_modules/electron/dist/electron --disable-gpu \
  packages/electron/dist/admin-e2e.js --verify-knowledge
```

Use a fresh output directory for each run. This opens the real Admin renderer,
selects the test home through the native folder picker and clicks Knowledge.
AKM renders inside Admin using Electron's native `WebContentsView`, without an
Admin preload or Node access. AKM's `desktop_session` bootstrap stays in main;
the native browser retains its HttpOnly/SameSite cookie in a nonpersistent session.
The test checks anonymous rejection, exact Host/Origin enforcement, authenticated
reload, Library and Health navigation, clipboard copying where Chromium supports
it, view reuse, zoom/resize/scroll and modal layout, and browser/server cleanup
on disconnect. The renderer receives neither a URL nor a token. Only the human
picker response is replaced; an intercepted OS launcher must remain unused.

For the same check through **real native SSH**, provide a running disposable
remote home and a configured SSH alias. The test registers the connection only
in its fresh private profile, selects the remote instance through Admin IPC,
and uses the distribution's real content-addressed helper and OpenSSH forwarding:

```bash
FH_HOME=/absolute/disposable-remote-home FH_ADMIN_E2E_SSH_HOST=your-test-alias \
  FH_ADMIN_E2E_OUTPUT=/tmp/knowledge-ssh-check \
  packages/electron/node_modules/electron/dist/electron --disable-gpu \
  packages/electron/dist/admin-e2e.js --verify-knowledge
```

These modes do not start containers or alter stack settings. An optional
`FH_ADMIN_E2E_RESTART_WEB_CONTAINER` must be the exact hexadecimal ID of that
**disposable** Assistant. It terminates only its native `akm-web` process, then
checks that reopening Knowledge replaces the browser and authenticates again;
the SSH case retains the same loopback origin. Never point this opt-in at a live
Assistant. Reports identify actual local or SSH transport. Separate Admin/guest
screenshots are retained, because capturing only Admin's renderer omits native
child views. Optional `FH_ADMIN_E2E_CAPTURE_WINDOW=1` also requests an OS window
capture where supported; Wayland may require a separate desktop sharing grant.
See [issue #112](https://github.com/fwdslsh/fhold/issues/112).

On a host whose default Docker address pools are exhausted, an operator may first
check existing Docker IPAM and host routes, then set
`FH_ADMIN_E2E_INGRESS_SUBNET` to an explicit unused CIDR for this test only. The
harness appends IPAM to the freshly seeded disposable fixture overlay after the
first install and before Guardian; Docker Compose validates it. It refuses a
non-seeded overlay, leaves product defaults unchanged, and records the override
in the report. Do not delete unrelated networks or restart Docker to free pools.
The second agent can use `FH_ADMIN_E2E_SECOND_AGENT_SUBNET` after the same route/IPAM
preflight. This changes only a disposable copy of the Skeleton seed used for that
test's second home; production assets, existing homes and Docker settings are not
changed. The second test stack is stopped after verification and its home/evidence
are retained. The launcher allocates separate free ports automatically.

For a freshly packaged Linux AppImage:

```bash
bun run --cwd packages/electron build:linux
VERSION="$(node -p 'require("./package.json").version')" node scripts/smoke-admin-artifact.mjs
```

The packaged smoke drives the unmodified package from outside through
Playwright's Electron support; the shipped Admin has no smoke-test entry point.
It uses the real preload/CSP, temporary host configuration, menu data and empty
home, verifies the complete public version, packaged skeleton and
welcome-to-fresh-instance journey without Docker/provider secrets. On Windows and
macOS, Electron keeps Admin's own profile under the platform application-data
folder, so run it only on disposable CI accounts there. `dist/skeleton` is staged exclusively
from the shared library allowlist; `scripts/packaged-assets.test.ts` compares it
against the CLI archive, including exact bytes and unexpected/missing files.

Keep verification reports separate from private credentials and searchable
knowledge. Record exact artifacts/results; do not describe source-bundle tests
as release certification. macOS/Windows native packaging is deferred.
