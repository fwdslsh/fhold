# Admin screen and form review

Use this inventory with the [interface standards](../technical/admin-design-system.md).
Review the rendered task, not just a source scan or an accessibility score. Check
desktop, 320px reflow, keyboard operation and relevant loading, empty, unavailable,
error and success states. Synthetic fixtures verify the interface; they do not
establish real host, authentication, recovery or model readiness.

## Screen inventory

| Screen or task | Forms / controls | Review requirements |
| --- | --- | --- |
| Assistant library | Search, cards, New, Import, Open folder | One cross-host inventory; scoped discovery failures; one action row; full accessible locations. |
| Loading and opening failure | Retry, choose assistant, settings | Actual selected location; no invented instance or lifecycle action. |
| Hosts | `hosting-add-form` | SSH and Azure; editor replaces list; conditional fields; failed check preserves input; Cancel restores focus. |
| Admin settings | `admin-updates-section`, `admin-desktop-section` | Update status and one available action, autosaved preferences with inline errors, separate application menu status and action. |
| Application menu | Install/replace shortcut | Installed state and a single relevant action, with an explicit confirmation before replacement. |
| New assistant | `install-form` | Local/SSH/ACA placement, optional settings, resource review, failure and continuation; one task heading. |
| Import assistant | `instance-restore-form` | Entire-assistant and checkpoint formats; local versus remote source; empty destination; review and stopped-writer conditions. |
| Folder picker | `remote-directory-dialog` | Path, parent, list, selection and cancel; no unrelated creation tutorial. |
| Startup recovery | `recovery-form` | Failure, network correction and retry; never imply model readiness. |
| Overview | OpenCode web, Claude/Codex, private tasks, runtime maintenance | Common launch actions first; lifecycle controls together; image updates show their target separately; unknown stays unknown. |
| Model overview | Default model, Provider connections | Known empty versus unavailable; current-model test cost; one actionable error. |
| Service selection | `provider-form` service stage | All presets and searchable catalog; selecting a service never changes the default model. |
| API key | `provider-form` details stage | One credential field; saved sign-in continuation; private values cleared on submission. |
| OAuth | `provider-form` details stage | Native prompts, browser/code completion, cancel, failure; Enter follows selected sign-in method. |
| Endpoint Add/Edit | `provider-form` details stage | No repeated identity; optional key semantics; loopback warning only when relevant; fixed Edit cannot switch service. |
| Model choice | `provider-form` model stage | Select/refresh/custom ID; Test and Use distinct; saved-but-unconfirmed result; focus return. |
| Knowledge | Native embedded AKM UI | Preserve existing full-height embedding and access boundaries; no duplicate settings. |
| OpenCode | Credentials and `opencode-network-form` detail | Address/access first; network maintenance is a separate task with its own native capability and save. |
| Claude Desktop, Claude Code | `claude-permissions-form` on the Claude Desktop page; remote setup on the Claude Code page (two rows on the Apps index) | Native account versus protected MCP access clearly distinct; unavailable capability replaces form. |
| Codex | Remote setup and recall approval | Experimental native worker; actual hook review and consent; no implication of tool approval. |
| Discord | `discord-token-form`, `discord-connections-form`, per-person permissions | One configuration save for admission and shared permissions; separate token and person tasks; token never displayed. |
| Slack | `slack-token-form`, `slack-connections-form`, per-person permissions | Same composition as Discord, with its own native credentials and setup requirements. |
| MCP | `mcp-connections-form`, `mcp-permissions-form`, `mcp-network-form` | URL/key/access together; diagnostics distinct from browser links; host-relative network wording. |
| Access permissions | `permissions-form` | Named target; permission consequences; duplicate-person recovery; cancel and save in footer. |
| Remote sign-in | `remote-form` | Stage-specific guidance; private output; explicit trust, sandbox and recall consent; cancel retains native state. |
| Automatic backups | `runtime-recovery-form`, `runtime-recovery-credential-form` | Destination/schedule first; coverage/options child pages save the same form; Back preserves drafts; deprecated Blob clearly marked; private credentials remain transient. |
| Offline recovery | Initialize, verify, restore | Separate task from backup configuration; stopped writers, new namespace and existing-data guards retained. |
| Checkpoint export/import | `checkpoint-export-form`, `checkpoint-import-form` | Coverage and destination review; digest confirmation; no automatic startup. |
| Entire/portable export | `backup-form` | Scope precedes coverage; scope-specific constraints and sensitive-content choices. |
| Portable restore | `restore-form` | Preview before apply; missing native history and conflicts visible; opt-ins reset approval. |
| Keep-alive | `keepalive-edit-form` | Four modes; uncertainty/cost consequences; auth and pending edits preserved. |
| Deployment | `assistant-edition-form`, `deployment-edit-form`, `scheduling-edit-form`, `workers-edit-form` | Separate tools, images/availability, scheduling and worker tasks; actual saved selections; each save owns only its fields; save distinct from apply. |
| Installation and logs | Details and log controls | Read-only data; relevant filters; no placeholder parameters presented as real values. |
| Key rotation | `key-rotation-form` | Named credential; affected connections explained; explicit destructive operation. |
| Private tasks | `custody-secret-form`, `custody-task-form`, review | Inventory first; one editor at a time; drafts preserved, secret values cleared; native grant review retained. |

## Acceptance checks

- Each editor has one clear task identity and one primary action. Secondary and
  destructive actions have distinct purpose and consistent placement.
- Help explains an actual choice or consequence. Do not repeat headings, field
  labels, stepper instructions or successful status messages.
- Unsupported tasks show one reason instead of disabled placeholder forms.
  Retain drafts when a temporary failure clears, without treating cached values
  as a fresh observation.
- Related actions stay together. Feedback belongs to the initiating task;
  do not duplicate the same message in a sidebar or above a mobile page.
- Inspect each form's long labels, error messages and populated state. No
  horizontal document scrolling, lost focus or action hidden behind an overlay.
- Keep real security, cost, data-loss, consent and scope consequences adjacent
  to their action. Concision must not remove the information needed to decide.

The renderer qualification lives in `admin-providers-browser.test.ts`, with
dedicated deployment, custody and checkpoint browser flows. Their screenshot
and accessibility manifests identify the exact source bytes reviewed. The
Scratch adapter is explicitly synthetic; disabled native operations are not
evidence of a broken product implementation or a qualified live operation.

## Structural form audit — December 4, 2026

Initial scope: all 29 HTML forms, their enclosing screens and dialogs, and the renderer
handlers that determine visible stages and save behavior. AKM's embedded web
application is upstream-owned and is not included in this source audit. Field
counts include hidden alternative stages; they are not counts of simultaneous
decisions. Passing browser tests establishes behavior, not good task design.

The recurring problem is **organizing the interface around configuration and
backend operations instead of the user's task**. A single user goal becomes
several bordered sections, independent forms, save buttons, explanatory messages
and pending-state instructions. Reducing padding or shortening the explanations
does not resolve the underlying structure.

### Findings and resolution

The findings below describe an earlier starting point. The December 4 end-to-end
review found that these structural changes did not establish coherent task flows.
Form counts and narrower screenshots are not acceptance evidence. See
[the end-to-end corrections](admin-ux-task-corrections.md) for the subsequent
behavior fixes and verification boundaries.

| Priority | Location | Audited pattern | Direction for correction |
| --- | --- | --- | --- |
| High | Apps → MCP (`mcp-connections-form`, `mcp-permissions-form`, `mcp-network-form`) | Enable/save, permission/create, connection values and network/save share one screen. Three separate mutations compete with the simple goal of connecting an app. | Start with connection status and usable connection details. Give creation/permissions and network configuration focused editors using existing navigation. Preserve separate backend operations and their partial-failure handling; do not present them as an atomic save. |
| High | Apps → Discord and Slack (token and connections forms) | Credential replacement, enablement, multiple comma-separated allow/block lists, default permissions and per-person overrides remain on one page. Two columns on desktop become a long stack on mobile. | Show connection status and saved access summaries first. Open credential replacement, allowed people/channels and permission edits deliberately. Keep native allowlist semantics; changing OR/AND rules is not a presentation simplification. |
| High | System → Deployment (`assistant-edition-form`, `deployment-edit-form`) | Image/edition, availability, timezone, scheduling and two worker switches are adjacent tasks with different save/apply behavior. Selects say “Keep current” while the actual value appears in another paragraph. | Separate deployment changes from scheduling and worker preferences. Present known saved/pending values in their controls; track only intentional edits. Preserve unreported values, explicit override removal and the existing apply boundary. |
| Medium | System → Keep-alive (`keepalive-edit-form`) | A mode choice also exposes URL and authentication even when Off. “Keep current,” saved-value helpers, no-pending status, mode explanation and general cost text compete. | Show the known effective selection, one pending-state indicator and the selected mode's consequence. Show connection fields when relevant or explicitly requested. Preserve saved inactive values and do not silently replace unknown/custom configuration. |
| Medium | Automatic backups (`runtime-recovery-form`) | Common settings use raw seconds. One large Advanced disclosure contains recovery identity, timeout, experimental cache capture/restore, four path lists and exclusion rules. | Keep destination and a readable schedule in the primary editor. Give coverage/exclusions a focused task and keep expert engine parameters separate. Display friendly time units while preserving exact stored values. Keep database and mount safety constraints. |
| Medium | Backup/import/export navigation (`instance-restore-form`, `restore-form`, checkpoint forms, `backup-form`) | Users must understand entire-assistant exports, checkpoint packages and portable content, and discover that portable import lives inside initial setup. Explanations compensate for fragmented entry points. | Organize entry points around recovering an assistant versus transferring selected content. Reuse native format inspection where supported; otherwise make the format choice explicit. Preserve coverage differences, empty-target checks and reviewed-manifest confirmation. Do not imply the formats are interchangeable. |
| Medium | New assistant, especially Azure (`install-form`) | The advanced area mixes image selection, resources, storage, recovery, mounts and scheduling. Mounts require a space-delimited mini-language plus instructions. | Keep ordinary creation to placement/name and the necessary cost review. Group expert overrides by purpose; replace hand-authored mount syntax with named storage/path fields using the existing API contract. Preserve deliberate cost and resource confirmation. |
| Low | Host connection editor (`hosting-add-form`) | Azure sign-in and Load subscriptions remain neighboring setup actions although successful sign-in already loads subscriptions. Technical connection IDs share the editor with human names. | Show refresh/retry only when useful, and keep derived connection IDs secondary. Preserve an explicit native sign-in action and existing-account discovery. |

Implemented resolution:

- MCP and bot pages lead with saved status/access summaries. Credentials,
  allowed people/channels, permissions and network settings open focused editors.
  Independent saves preserve other drafts and native capability boundaries.
- Deployment has separate tools, images/availability, scheduling and remote
  worker editors. Known values appear in controls; unreported and custom native
  values remain distinct. Each editor resets/rebuilds only its owned patch fields.
- Keep-alive shows its actual mode, one consequence and only relevant connection
  fields. Off hides connection fields without erasing saved values. Pending state
  and discard appear only when applicable.
- Backup scheduling uses exact seconds/minutes/hours/days. Coverage/exclusions
  and expert parameters have focused navigate-and-return pages within the same
  native save boundary. Dirty drafts retain the baseline digest they were edited
  against, so refreshed state cannot silently bypass native conflict detection.
- Transfer entry points explain the user's goal and actual coverage. Library
  Import also offers selected-content transfer through creation of a fresh
  destination; unsupported hosts are rejected before provisioning. Portable
  import has a focused editor with the native preview and confirmation intact.
- Azure creation separates resources, backups, shared folders and runtime options.
  Mounts use named storage/path rows. Returning preserves inputs; changes invalidate
  old resource review and cost consent.
- Azure subscriptions load automatically when appropriate, including after
  explicit native sign-in. A contextual refresh replaces the competing setup action.
- Shared editor sections use spacing and a divider, not another padded card.
  Summary-first navigation preserves DOM/focus order and hides the summary while
  editing a child task. The existing navigation and native APIs are reused.

### Original shared causes

- `index.html` often groups related implementation features on one page without
  distinguishing inspection, everyday changes and exceptional administration.
- `admin.css` gave every `.editor-section` a border, surface, padding and outer
  margin. Bot forms also get their own bordered surface. This makes ordinary
  grouping look like a series of independent configuration cards.
- `configuration.js` rendered the pending patch representation directly:
  “Keep current” controls plus separate saved values. Safe partial updates are
  necessary; making users interpret the patch representation is not.
- Existing guidance that settings and permissions should remain visible beside
  every app encouraged stacked forms. The governing rule is one focused task,
  with a useful status summary and deliberate entry into editing.
- Feedback originally accumulated in local, wizard and global locations. This
  branch suppresses duplicate visible notices; future screens should use the
  same initiating-action feedback rather than adding another status panel.

### Corrected in this branch

- App updates is two compact autosaved preferences with one result area, not a
  separate Save workflow. Failed saves restore confirmed values.
- Provider editors no longer repeat connection identity and generic instructions
  before basic fields. Service choice, authentication and model selection are
  distinct visible states; native authentication and chargeable testing remain.
- Host editing replaces unrelated settings rather than expanding inside them.
- Claude Desktop and Remote access use separate task pages.
- Private tasks start with an inventory, then a credential, draft or review task.
- Offline recovery maintenance is separate from recurring-backup configuration.
- Unsupported capabilities replace their forms with a reason, not disabled
  placeholder fields. Local and global feedback no longer duplicate each other.

### Complexity to retain

Native OAuth prompts, credential custody approval, destructive access changes,
backup integrity/empty-target review and Azure cost confirmation have real
consequences. Keep them explicit and stage-specific. A paid model test must not
become an automatic side effect of model selection. Saving deployment intent
must not silently restart containers. Do not solve visual friction by weakening
these boundaries or creating a new workflow/configuration framework.

## Typography and action review — December 4, 2026

The shared scale previously assigned ordinary content near-identical 12, 13 and
14px sizes, and controls could inherit their container's size. Cancel used a
low-emphasis text action. The shared tokens now distinguish 16px body/labels/actions,
14px supporting text, and 20/24/28px headings. Compact subgroup headings remain
16px semibold; icon-paired mobile tab labels retain their dedicated 12px role.
All ordinary controls have a minimum 44px height. Cancel and Done use the same
outlined secondary treatment throughout the application.

The review uses the primary typography, button and WCAG references linked in
[Admin interface standards](../technical/admin-design-system.md). These role sizes
are product choices, not claims that WCAG mandates a particular font size.
No component framework, font dependency or parallel stylesheet was introduced.

The earlier renderer walkthrough checked computed type, Cancel visibility and
overflow at 320px and 390px, but wrongly accepted a global pending-Apply panel
over unrelated tasks. The subsequent end-to-end corrections remove that panel
and test task outcomes, navigation and partial failures. Existing text-resize,
keyboard and layout checks remain; they cannot establish usability by themselves.

These checks use synthetic native responses. They qualify interface behavior
and presentation, not live provider authentication or a deployed instance.

## Whole-app qualification — December 7, 2026

The final pass reviewed the library, Overview, Model and provider stages, every
Apps detail page, System tasks and editors, host preferences, new/import flows,
and native-consent dialogs at 390px and 1365px. The sample-renderer journey
capture covered 64 page states and 58 nested form states, with no horizontal
document overflow. The shared renderer browser suite additionally covers narrow
reflow, text resizing, focus, origin-sensitive Back/Cancel, drafts, unavailable
operations, native confirmations and secret-handling boundaries.

Corrections from this pass:

- Shared task headings, record rows, control styles and editor widths replace
  feature-specific layout overrides. Secondary actions remain visible controls;
  form actions stay in document flow.
- Runtime actions form one maintenance group. Image updates have their own target
  row rather than mixing updates with start/restart/stop.
- Remote connection actions are distinct from saved startup configuration; a
  saved startup setting is never presented as proof of a connected session.
- Discarding a task draft returns to its existing history origin instead of
  appending a list route whose Back action reopened the discarded editor.
- Private tasks use the same inventory/editor pattern, identify the Admin-created
  task scope, and hide stale controls when inspection fails or is unavailable.
- OpenCode uses one launch label across Docker and Azure, preserves URL copying,
  and gives the final launch step after reconnecting.

Validation: 247 unit tests and 10 browser suites (1,104 assertions) passed;
After the live cancellation finding, the affected custody and navigation suites
passed again (141 assertions), including the new origin-return regression.
TypeScript checking and the Admin bundle passed. Visual review is separate from
these behavior checks. Scratch uses the real renderer with a sample bridge;
this qualification does not claim live provider authentication, container
lifecycle operations, real restores or an end-to-end AKM Web session.
