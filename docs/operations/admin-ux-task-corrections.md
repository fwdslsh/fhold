# Admin end-to-end task corrections

December 4, 2026 — PR143. This supersedes the earlier claim that splitting forms
and passing layout checks established a coherent UX. The review covered the
assistant library, Settings, setup/import, all five management destinations,
their detail forms and dialogs. The embedded AKM application's internals remain
upstream-owned.

## Shared behavior

| Finding | Correction |
| --- | --- |
| Global Apply competed with every unrelated task | Removed the panel and event wiring. Saves retain their existing native interruption confirmation. Postponed settings appear in their editor and as service state on Overview; existing Start/Restart completes them later. |
| Apply could include changes outside the current form without saying so | Native confirmation reads the current target and pending deployment scope, identifies affected containers and preference categories, and explicitly includes other saved startup settings. Arbitrary environment values and credentials are never printed. Mounted configuration has no individual change inventory; the confirmation says so. |
| Loading disabled all navigation | Primary destinations, task navigation and Settings remain reachable. Instance switching and conflicting writes remain guarded. Knowledge launch and log reads use their own loading state. |
| Feedback leaked into unrelated pages | Outcomes stay with the originating form, detail page or dialog, including after navigation. A failed confirmation is not overwritten with a success message. |
| Browser Back did not retrace tasks | History records public view/detail/provider-stage identifiers only. Back/Forward restores task locations; no credentials or form values enter history or URLs. |
| Tabs inconsistently restored or reset nested pages | Every primary tab opens its index. Drafts remain mounted; a suspended connection flow offers Resume. Explicit cancellation discards uncommitted input. |
| Overview repeated primary navigation | Shows native model, app state and saved backup schedule. Lifecycle actions and versions live in System → Services; unknown observations remain unknown. |
| Almost every element used the same bordered card | Assistant cards remain objects to browse. Task menus use compact rows; editors and Settings use open sections with shared gutters, typography and separators. |
| Shared styles broke action grouping | Services retains one wrapping action row; saved-connection actions stay together. Clean deployment forms omit empty footers as well as their hidden buttons. |
| Mobile checks accepted crowded, semantically conflicting screens | Removed the forced global-Apply-over-model fixture. Regressions exercise actual pending state, delayed reads, partial writes, navigation and completion. Shared headings/actions reflow consistently. |

## Library, Settings and setup

| Finding | Correction |
| --- | --- |
| Failed initial welcome left a blank window | Uses the existing visible opening-error surface and recovery controls. |
| Unknown preferences could overwrite real settings with defaults | Independent section loading, explicit unknown state, disabled unknown controls and scoped retries. |
| Import review lost the host | Host and destination remain in review/completion; native confirmation identifies the selected host and instance. |
| Starting setup inconsistently discarded the selected task | Setup retains its origin and draft until actual submission. Cancel returns to the origin; accepted operations remain distinct from unsubmitted drafts. |
| Azure options/review/results accumulated on one screen | Separate Configure, Review and Outcome states. Continuation inspects the accepted operation; duplicate submission cannot replay installation. |
| Import mixed different transfer tasks | Choose the import task first, then expose its actual source/destination steps. |
| Adding a host required abandoning setup | Contextual Add host opens the existing editor and returns to the initiating task. |
| Host save followed by failed refresh looked unsaved | Preserve the accepted identity and distinguish follow-up connectivity failure. Restore keyboard focus only if the user has not moved elsewhere. |
| Destructive removal competed with routine host-list actions | Edit and Check remain in the list; Remove lives inside the selected connection editor and keeps native confirmation. |

## Model and Apps

| Finding | Correction |
| --- | --- |
| Remote Disable was unreachable | Expose it from the observed saved startup preference, separately from runtime readiness. |
| Existing client access disappeared after reload | Select existing named credentials and explicitly copy their keys through the existing native operation; no plaintext persistence. |
| One failed progress read stranded remote setup | Continue observing the same native session. Cancellation failures stay in the modal and do not claim cancellation succeeded. |
| Custom endpoint saving required a potentially paid test | Save provider connection and Test response have separate effects. Testing is optional and cannot silently save. |
| Cancel implied undoing completed authentication | Acknowledged credential/OAuth/endpoint writes use Done; model selection remains a distinct uncommitted choice. |
| Bot setup required repeated page hopping | One Configure task contains explicit private token storage, access and default permissions. Configuration saves once through the existing native boundary; per-person exceptions remain separate. |
| OpenCode sign-in was dominated by a network save | Address and credentials stay on the connection page. Network access is a separate native detail task with its own configuration capability. |
| Unsupported task cards led into dead ends | Entry descriptions use actual capabilities, including existing-access alternatives, while preserving useful read-only information. |
| Credential/person creation acknowledgement disappeared when refresh failed | Retain the public identity before refreshing. Observation retry does not create a duplicate credential. |

## System and Knowledge

| Finding | Correction |
| --- | --- |
| Unsaved Cancel and saved-pending discard were conflated | Restore local draft baselines separately from discarding saved pending intent. Neither silently replaces newer edits. |
| Backup initialization required stop/navigate/initialize/navigate/start | Stop, initialize/restore and Start are together, with the existing native confirmations and offline safety checks. |
| Settings displaced observed protection status | Inspect status on entry and retain target/configuration-bound observations with their time; configuration alone is never proof of protection. |
| Backup child pages said Done without saving | Coverage and expert pages submit the existing whole backup form with Save changes; Cancel discards unsaved edits. Back preserves the draft; no extra write boundary is introduced. |
| Backup goals added empty navigation levels | Back up, Restore and Transfer are section headings over their actual task rows on one screen. |
| Checkpoint inspection demanded destinations first | Inspect source first; destinations are reviewed and rechecked before mutation. Offer Open restored assistant without starting it. |
| Export warnings were buried in technical output | Actionable warnings appear in the result. |
| Logs required manual initial loading and retained unexplained old output | Read automatically, omit unsupported filters, refresh on selection changes, and label retained output with its prior scope/time on failure. Discard cross-instance output. |
| Rotation hid affected apps and lost successful-write acknowledgement | Show known usages and preserve replacement-key access after a failed status read; do not encourage another rotation. |
| Private credential/task/approval paths were disconnected | Carry public credential identity into drafting; structured review preserves digest-bound approval. Revisions create new immutable tasks and leave prior grants explicit. |
| Private-task screens had competing parent controls | Credential, draft and review pages reuse nested detail navigation. One parent return preserves nonsecret drafts and clears credential values. |
| Knowledge used global failures and disappeared during unrelated work | Local loading/failure/reconnect state; no render retry loop. The native guest still hides for inactive views, Settings, modal dialogs and non-ready instances. |

## Verification boundaries

The browser suite exercises actual Admin HTML/CSS/modules with synthetic native
responses. It covers phone and desktop navigation, keyboard focus, failed reads,
acknowledged writes followed by refresh failures, postponed interruption,
source/destination changes during confirmation, remote progress recovery and
credential handling. Tests also retain native confirmation, concurrency and
backup safety coverage. The focused System fixture isolates snapshot rendering;
the existing integrated deployment/checkpoint/custody suites cover that boundary.

Run `bun run --cwd packages/electron test:providers:browser` for the complete
renderer suite. Repository typechecks, regression tests, lint, CLI build and Admin
bundle remain required. Screenshots are reviewed as evidence of real task states,
not as a substitute for interaction testing.

This work does not certify live provider authentication, bot messaging, Azure
provisioning, real backup restoration, desktop updater delivery or AKM's native
guest on a production instance. Those services were not exercised or modified.
The Scratch preview must be published and verified separately; local captures
must not be described as the deployed preview.

## Live preview follow-up

The subsequent screen-by-screen review found that the earlier interactions were
functional but still exposed too many internal choices. This follow-up:

- Replaces plain ancestor text with one visible Back control following the actual entry path;
  uses an icon-only Home action in the header. Editable task forms use Cancel,
  completed credential writes use Done, and read-only task review uses Back.
- Groups backup task rows under Back up, Restore and Transfer. Preparing a destination
  is contextual to backup setup and is no longer offered as a restore operation.
  Each offline operation retains its Stop–operation–Start sequence and native
  confirmations. Status reports the observed successful backup time.
- Shows saved bot credentials as saved, with explicit Replace actions. New bot
  setup starts with credential entry, then configuration. MCP connection creation
  and access details are directly on its page; service/network controls are
  secondary. Saved permissions are summarized until Change permissions is chosen.
- Saves existing endpoint connection details independently of model selection.
  The native update omits the model patch, preserving all models and defaults;
  new endpoints still require an initial model. No inference is run by saving.
- Removes long resource paths from library cards unless needed to distinguish
  duplicate names on one host. Full locations remain searchable and in details.
  Deployment headings reflect whether availability controls are supported.
- Keeps private credential safety information available, places the plaintext
  storage warning at credential entry, and removes duplicate Back/Cancel actions.

The Scratch fixture now permits synthetic Docker/Azure setup and continuation,
so those forms can be reviewed without misleading Docker installation errors.
It makes no real deployment or provider requests.

## Shared styling correction

The subsequent OpenCode screenshot exposed a gap in the review: successful task
navigation and absence of overflow did not establish visual consistency.
Computed layout confirmed zero spacing between the password field and actions,
unwanted mobile section indentation, doubled field-grid spacing, and inconsistent
utility/commit controls. Shared styles, not isolated screen margins, own the fix:

- Parent grids now own spacing through shared field/form/section/action variables.
  Removed external form/grid margins and context overrides that added them back.
- Sections, host editors and disclosures retain their parent's horizontal gutter.
- Commit footers use one component; utility rows use another. Wrapped footer
  buttons stretch equally, and Copy operations use one secondary treatment.
- The header uses an accessible home icon without redundant text; Overview uses
  its distinct dashboard icon. Password actions use their field's context.
- Previously layoutless structural groups use the shared stack component.

Browser regressions measure actual field-to-action spacing, nested alignment and
consistent utility treatment at desktop/mobile widths. Visual review compares
the affected forms side by side; task suites still verify their native boundaries.

## Task and configuration review — December 5

An independent walkthrough rejected the published preview despite the earlier
layout checks. It reproduced shell-history failures and found configuration
semantics the previous review had missed. This pass corrects those causes:

- History restores the visible assistant, library or settings surface, not a
  hidden detail behind it. Setup cancellation restores its native target before
  returning; history contains route identity, never form values or credentials.
- Bot admission and shared credential permissions use one form and native save.
  Populated allowlists intersect; IDs within each list are alternatives; blocked
  users always lose. Person mappings select a credential only after admission.
  Shared policy changes identify their actual cross-app scope. Rotation belongs
  with saved connections, and each credential action uses its own capability.
- Docker Update no longer parses the release cohort label as an image candidate.
  The native updater refreshes managed files and preserves custom pins. Only
  explicit host-provided image candidates get target-version text.
- Overview identifies the assistant in its header once, groups service actions,
  omits its unrelated backup shortcut and keeps paths in installation details.
  The library has one heading/search field; counts remain announced accessibly.
- Success feedback expires at its actual local owner. Replacing it with an error
  cancels that timer. Success no longer pulls the viewport away from its task.
- Clean deployment editors omit unsaved-edit controls; pending saved changes
  retain their distinct discard action. Backup package terminology matches
  export/import, and recovery status names the relevant next action.

The new portal test saves renderer input through `saveStackIntent` into a
disposable installation, reads the emitted environment, and runs actual Portal
admission checks. It verifies list combinations, blocked precedence, direct
messages and preservation of shared identities, keys and person mappings. This
does not claim a live Discord/Slack API or real-host deployment qualification.
The browser walkthrough remains synthetic; native confirmation and recovery
contracts are preserved rather than exercised on live assistants.

## Remaining CI dependency-audit blocker

The source-quality run for `549447d` passed package tests, typechecks, lint,
builds, shell checks and Compose validation. Its audit failed on three findings
not covered by the existing exceptions:

- [GHSA-w3gc-668g-rf8f](https://github.com/advisories/GHSA-w3gc-668g-rf8f): cross-spawn, high.
- [GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g): glob, moderate.
- [GHSA-9239-v992-p74f](https://github.com/advisories/GHSA-9239-v992-p74f): tar, high.

The installed OpenCode utility package pins cross-spawn `7.0.6` and glob `13.0.5`;
node-gyp requests tar `^7.5.4`. This UI change does not override those dependency
contracts or add exceptions. Dependency resolution remains a merge/release
blocker, separate from the completed renderer corrections. Evidence:
[source-quality run](https://github.com/fwdslsh/fhold/actions/runs/47470607892).

### Overview purpose correction

Overview now summarizes the selected assistant's native model, app state and saved
backup schedule. It reuses existing observations and makes no new host, agent or
model calls. Unknown observations stay unknown; configured backups are not labeled
as successful recovery coverage. Concrete service warnings and pending changes
appear before the normal summary.

Service versions and lifecycle controls now live at System → Services. Native
start/restart/stop/update confirmations and pending-change handling are retained.
Model and app rows lead to the existing task editors. The independent mobile and
desktop review covered the composition and these task transitions, rather than
using passing overflow checks as evidence of usefulness.

## Fresh independent journey review — December 5

A fresh reviewer exercised the live Scratch application on desktop and phone,
using rendered controls and browser history. The review found defects missed by
the earlier renderer checks. This follow-up fixes:

- Back returns to the actual origin of a detail. Model/setup Cancel and Settings
  Done unwind their task instead of adding a duplicate return page. Opening the
  model chooser from Overview creates one destination. Library return uses the
  same history behavior; re-entering it refreshes discovery. Reloading the
  library preserves it even when the native session retains a selected assistant.
  Explicitly opening an assistant starts a clean renderer in a separate entry.
- New-instance installation leaves snapshot transitions to the shared renderer,
  clearing the previous instance's detail pages and selecting its actual setup
  or Overview state. Preparation no longer bypasses that transition.
- Provider discovery preserves the explicit setup-verification phase. A newly
  installed assistant with an existing model offers Test response directly; only
  changing assistants or completing setup clears that phase.
- Postponed app changes offer a scoped Review and apply link to Services. Pending
  state appears on Services rather than Images. Navigation performs no lifecycle
  mutation; native apply/start/restart confirmation remains required.
- Server addresses must be HTTP(S) URLs before advancing, discovering models or
  saving. Invalid addresses remain visible and focused. Connection save reports
  one result. New connection terminology is consistent across its task.
- Apps has Clients, Bots and App connections groups. Shared headings remain visible
  when a model editor is mounted in another view. Normal backup/MCP status and
  Back links use open layouts, and Keep-alive drops its redundant fieldset box.
- Token editing hides unrelated per-person navigation. Successful remote setup
  hides completed consent/recall/isolation inputs; consent itself is unchanged.

The reviewer covered every Apps and System destination, local and Azure setup,
imports, settings, model setup, task approval and alternate entry/return paths.
Knowledge and unavailable external operations remain explicitly unqualified in
the synthetic preview. These findings do not establish live provider, bot, cloud
or restore readiness. The remote-startup contradiction was a preview adapter
that failed to retain the synthetic result; the product already rereads native
status. The adapter now mirrors that saved preference.

## Shared visual simplification — December 5

The follow-up changes the shared components rather than adding page-specific
overrides. Secondary actions are borderless, fields use filled surfaces with a
bottom boundary, normal status messages are unboxed, and option groups use
spacing instead of enclosing rectangles. Settings now inherits the same field
styles. Familiar copy, refresh, folder and edit actions share one named icon
button with a 44px hit area. Task-specific choices and commits keep text labels.
These choices follow [Carbon's button hierarchy guidance](https://www.carbondesignsystem.com/building-blocks/core/components/button/guidelines)
and the [WAI button pattern](https://www.w3.org/WAI/ARIA/apg/patterns/button/).

Overview adds Start, Restart, Stop and Logs shortcuts using the existing native
operations, confirmations and availability checks. Its model, apps and backup
summary use open sections. Apps/System rows and headings are more compact;
obvious descriptions and repeated save labels are shortened.

The flow review also caught a real navigation inconsistency: Back was blocked
while a save ran, although tabs remained usable. Same-assistant Back now preserves
mounted drafts while the save finishes. Setup/instance transitions and native
dialog cancellation retain their existing boundaries. The backup regression
verifies that a newer edit survives the earlier save.

Verification: 247 renderer/domain tests; all ten browser suites pass across the
initial run and the four affected suites rerun after corrections. A separate
96-screen traversal covered desktop, 390px and 320px layouts, including nested
Apps/System forms. Quick Stop cancellation, confirmed Stop/Start, Logs return,
and model Cancel were exercised at each size. This preview uses sample data;
it does not qualify live providers, backups or lifecycle operations.

## Action grouping and placement correction

The previous compact-control pass overused icons and mixed unrelated operations.
Overview now separates model/chat, app navigation, backup schedule and service
maintenance. It no longer repeats the Overview title, assistant name or host.
Service actions use text; the global settings gear has no competing section gears.

This correction also covers the other editors: model testing is separate from
committing a model; model and host editors put Cancel with the commit action at
the end of the form; removal/revocation is separate from Save/Approve; remote
startup maintenance is separate from connecting; image updates follow versions,
outside Start/Restart/Stop. Host Check is labeled rather than using a reload icon.
Shared form styles keep actions in normal flow. Sticky/floating form actions are
explicitly prohibited in the design standards.

Verification: 247 renderer/domain tests passed. All ten browser suites passed
across the initial run and affected reruns, including updated keyboard order and
navigation return paths. A further 72-screen traversal at 1365, 390 and 320 pixels
reported no horizontal overflow, JavaScript errors or sticky/fixed form actions.
Representative desktop/mobile renders were inspected for action hierarchy and
grouping. Type checking, lint and the Admin bundle passed. The Scratch preview is
sample-only; visual coverage does not qualify real provider authentication or
live service/backup operations.

## Overview hierarchy and reserved mobile navigation

The earlier action pass remained visually weak: duplicated section spacing put
too much distance between controls, the model dominated Overview, and a saved
backup interval added navigation without demonstrating protection. Overview now
leads with observed state and chat, uses one model/provider row, and places apps
and service controls in an unboxed grid. Related controls remain in the same
desktop column. The schedule-only backup shortcut is removed.

The mobile shell now reserves header and navigation rows around its scrolling
workspace. Navigation cannot overlay content; the measured-padding workaround and
its ResizeObserver are removed. Form actions remain in document flow. Knowledge
uses the same reserved layout without changing its native embedded contents.

Review found that the existing history callback forced focus and a view reset
when returning from Settings. Returning now preserves the mounted task and its
scroll position, including browser Back; primary tab navigation resets to the top.
Browser regressions cover those distinct behaviors and navigation bounds at 200%
text size. A 69-screen traversal at 1365×900, 390×700 and 320×568 checked overflow,
long-form action access, Settings return positions and Knowledge sizing. An
independent design reviewer inspected the hierarchy and the desktop/mobile renders.
The final review also found that a history jump past Settings could retain the
wrong editor. Scroll preservation is now restricted to the exact origin entry;
the regression exercises Apps → Discord → Settings → two entries back. All ten
browser suites passed, followed by the affected navigation rerun after that fix;
247 renderer tests, lint, type checking and the Admin bundle also passed.
