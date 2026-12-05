# Admin interface standards

Admin is a productive desktop utility, not a marketing site or an enterprise
identity console. Its screens should feel like one application. Apply these
rules to the entire screen and to empty, busy, disabled, error and success states.

## Standards and scope

- [WCAG 2.2](https://www.w3.org/TR/WCAG22/) supplies accessibility requirements:
  keyboard operation, visible/unobscured focus, meaningful labels, text contrast,
  200% text resize and reflow at 320 CSS pixels. Automated checks are not a
  declaration of complete WCAG conformance.
- [Carbon's grid](https://www.carbondesignsystem.com/building-blocks/foundations/2x-grid/overview),
  [button hierarchy](https://www.carbondesignsystem.com/building-blocks/core/components/button/guidelines)
  and [field anatomy](https://www.carbondesignsystem.com/building-blocks/core/components/text-input/guidelines)
  inform consistent alignment, action emphasis, labels, helpers and paired
  control sizing. fhold does not install Carbon or copy its enterprise patterns.
- The scale, density, colors and layout below are fhold design conventions,
  not WCAG requirements. The AA target-size minimum is 24px with defined
  exceptions, not 44px. fhold uses at least 44px controls at every pointer size. Native checkbox/radio marks stay small inside labeled targets.

- [GOV.UK typography](https://design-system.service.gov.uk/styles/type-scale/)
  informs a small scale assigned by content role, expressed in relative units.
  Its exact sizes are not copied: fhold uses the role sizes below.
- [GOV.UK button guidance](https://design-system.service.gov.uk/components/button/)
  informs one main action and clearly identifiable secondary actions.
  Cancel is an outlined secondary button with normal text contrast and a visible
  boundary; do not reduce its size or opacity to make the primary action stand out.

## One visual source

[`design-tokens.css`](../../packages/electron/admin/design-tokens.css) owns the
palette, typography, spacing, control height, corners and motion. The existing
[`admin.css`](../../packages/electron/admin/admin.css) owns components and page
composition. Do not add a parallel token JSON, theme service, component runtime,
icon package or per-screen palette. Instrument Sans and its OFL license ship
locally; there is no remote font dependency.

| Role | Treatment |
| --- | --- |
| Page identity | 28px / 600, one visible primary heading |
| Task/editor heading | 24px / 600 |
| Section | 20px / 600; compact field-group headings use 16px / 600 |
| Body, field labels and actions | 16px / 400 or 500, 1.5 line height |
| Supporting text and metadata | 14px / 400; never substitute for a field label or action |
| Mobile navigation labels | 12px paired with icons, inside targets at least 44px high |
| Spacing | 4, 8, 12, 16, 24, 32, 48, 64px relationship scale |
| Corners | 4px controls, 8px modal/editor surfaces; no decorative capsules |
| Color | Neutral graphite surfaces; green for the main action and positive state |
| Icons | 16px / 1.5px outline, optional and subordinate to a text label |

Use type size, proximity and alignment together. Do not simulate hierarchy with
many near-identical font sizes, very heavy text, random green panels or nested
card outlines. Paths and exact model/image IDs may use monospace; ordinary
instructions and editable prose do not.

## Components

| Component | Rule |
| --- | --- |
| Button | Primary for the main action; outlined secondary or padded ghost for supporting actions. Related actions share 16px type, at least 44px height and 8px spacing. Cancel and Done use the outlined secondary treatment. Never render adjacent action words with no hit-area padding. |
| Field | Persistent visible label, full-width control within its form, helper only where a choice needs context, common height with its adjacent button. A placeholder is not a label. Show invalid styling after interaction or submission, never because an untouched required field is empty. |
| Checkbox/radio | 16px native mark and a generous clickable label. Never turn ordinary options into oversized colored switches or policy cards. |
| Navigation | Same icon/text alignment and neutral selected surface; `aria-current` identifies the active page. The agent picker has no brand mark or path. |
| Detail navigation | Apps and System cards navigate to one editor, replacing the index. Back returns to the originating card and restores focus. Form drafts survive navigation and snapshot refreshes. Backup categories use the same flow. |
| Disclosure | Reserve for optional technical output or advanced parameters. Do not use expanding cards or nested accordions as primary navigation. |
| Status | Concise text, optionally a small decorative dot. Running is not authenticated or paired. Color alone never carries meaning. |
| Feedback | Show action outcomes beside their initiating form or button, including on narrow screens. A global notice alone is insufficient. Preserve drafts on failure. Keep pending restart in the sidebar and preserve explicit restart confirmation. |
| Dialog | Named native dialog, bounded width/height, ordinary form components and separated footer. Cancel precedes the final primary action. Escape and native focus containment remain available. |
| Data row | Align service / observed image / status on desktop; wrap metadata under identity at narrow sizes. Never substitute desired state for observed state. |
| Provider choice | Compact name/description list control, not a repeated promotional tile. Choosing a service must not change the active model. |

Hover may clarify the surface but must not reveal an otherwise unavailable
action. Keyboard focus uses one neutral, high-contrast ring, not a permanent
colored border. Required input boundaries and focus indicators meet 3:1;
normal text and placeholders meet 4.5:1. Disabled controls retain explanatory
context; active work must never appear completed optimistically.

## Screen composition

Use the available workspace width with consistent page gutters and left-aligned
headers. Keep reading measures on explanatory text, not a centered width cap on
the whole screen. The assistant library uses cards for assistants across locations,
with compact New, Import and Open folder actions. The header assistant button opens that browsing flow without
discarding drafts; only selecting another assistant asks to discard unsaved work.
This includes authored task scripts; credential values must never become persisted drafts.

Use one visible page heading: an editor replaces the card index heading, with a
Back action to return. Admin settings uses a labeled gear button in the header
at every screen size. Do not repeat the task description at each nesting level.
Prefer clear control names to paragraphs explaining how to use controls. Retain
brief consequences for cost, credential access, destructive operations and
irreversible choices. Keep optional technical detail out of the primary task flow.

Every selected instance uses the same navigation: Overview, AI model,
Knowledge, Apps and System. Knowledge retains its native embedded AKM browser,
header and full-height layout. Card styles belong to management content, not
the embedded browser or its shell. Hosting providers never replace the navigation or page layout.
On phones, the five destinations stay visible in a bottom navigation bar. Tabs
retain the current task and draft. Tapping the selected Apps or System tab returns
to its task index; the model editor has an explicit Cancel action.
A compact header names the assistant and offers an Assistants destination, without
a Back arrow. Back moves within a task and preserves its draft. Cancel closes an
unsubmitted editor or ends an in-progress operation; it is never hidden in a
breadcrumb. Done closes autosaved Admin settings. Destination links are named
for where they go, rather than implying cancellation.
Nested tasks show clickable ancestors. Changing an existing model uses a connection
selector on the model screen, rather than restarting the add-connection wizard.
The renderer maps the selected snapshot into one presentation contract; it does
not branch on provider names. An unavailable management capability replaces its
form with one concise reason. Keep its controls disabled and mounted so drafts
survive recovery, but do not display a wall of unusable fields. The navigation card
remains usable so users can discover the feature and its limitation. Unavailable
does not mean unconfigured, disabled at runtime, or signed out. Never carry a
previous instance's credentials, settings or readiness into an uninspectable target.
Unsupported lifecycle and image-update actions are omitted. Temporarily unavailable
actions remain disabled with one concise explanation. Image updates show an
explicit native target beside service versions; missing candidates produce no
placeholder action. A platform status is not native-agent readiness.
Logs and installation details remain under System, not on a separate cloud page.

- **Assistant library:** full-width searchable cards across all connected hosts,
  with host and location on each card. No home navigation rail or global refresh
  action. Failed discovery explains incomplete results and offers a scoped retry.
  The selected assistant picker belongs in the workspace header. There is no
  host browser. New/import select a destination host inside their own forms;
  saved host connections are managed in Admin settings.
  New, Import and Open folder share one row with columns sized to their labels, including on narrow
  screens; accessible names retain their full purpose. Paths are
  bounded to two visual lines, with full values preserved for search and access.
- **Overview:** named assistant, observed status/location/path, one OpenCode
  action and one service card. Update/version information stays together.
  Task cards lead to models, apps and directly to Backup and recovery without
  executing an operation.
- **AI model:** a Default model card with Change model and Test response, followed
  by Connections with Add and Edit. The editor replaces both cards; destructive
  connection actions belong inside Edit. One centralized loading/access/error state
  replaces the entire form when settings cannot be read. Unknown inventory is never
  presented as an empty configuration. Preserve drafts across transient failures;
  restore focus to the action that opened the editor. Use concise status results
  rather than tutorial text, while retaining usage-cost and security consequences.
  Never imply saved sign-in proves readiness.
- **Knowledge:** AKM owns its embedded settings, including its library and its
  own model connections. These do not configure OpenCode's conversational
  model. Do not duplicate AKM settings or imply that these separate native
  configurations are synchronized.
- **Apps:** one inventory ordered OpenCode, Claude, Codex, Discord, Slack, MCP.
  Each card opens a dedicated page with a Back to Apps action. Start with the
  connection's status and useful access details. Credential replacement,
  permissions and network administration are focused editing tasks, not a stack
  of simultaneously open forms. Use the existing navigate-and-return pattern;
  do not replace stacked forms with nested expanding sections.
- **System:** Backup and recovery comes first, followed by Keep-alive, deployment,
  installation, logs, key maintenance and experimental private task access.
  Each card explains its purpose before opening. Common automatic backup settings do
  not ask users to classify a container as ephemeral. Manual export actions
  remain inside the hub with accurate coverage and
  stopped-writer/sensitive-data consequences. Instructions must name
  actual current controls, not retired Welcome/import toggles.
  Keep-alive is a focused sibling editor with its own save/discard actions;
  show the known selected mode and its consequence, reveal connection fields
  only when relevant, and preserve inactive saved values. Deployment groups
  tools, images/availability, scheduling and workers into separate editors;
  each save owns only its fields. Display known saved/pending values in controls,
  not a “Keep current” selection with the real value in another paragraph.
  Automatic backup coverage and expert parameters use focused child pages
  within the existing native save boundary. Friendly duration units must retain
  exact native seconds. Never rebase a dirty draft's conflict-check baseline
  merely because a background read observed newer settings.
  Shared draft preparation replaces only an editor's explicit owned fields.
  Refresh and Back preserve unsaved input, including edits made during a read;
  apply rereads saved settings without replacing the operation outcome.
- **Admin Settings:** separate cards for host connections, application-menu
  installation and desktop updates, with bounded editors and preference rows.
  Channel and automatic-update preferences save on change, with one adjacent
  result. Failed saves restore confirmed values. Do not require a Save button
  for these two preferences or display a disabled updater action when native
  updates are unsupported.
  Editing a host replaces its list and unrelated settings; Cancel returns focus
  to the originating action. Do not insert another bordered editor inside a list.
  The page explains its Admin-wide scope; assistant settings stay in the workspace.
- **Setup/import:** stable top anchor, compact task identity, one step at a
  time, a visible exit and shared field/action components. Do not restore the
  removed Welcome/Create headings.
- **Loading/error:** calm status or actionable error, not a decorative hero.
  Opening errors say “Can’t open this instance,” show the actual location only
  when known, and offer Choose another instance, Try again and Settings. Never
  render a placeholder as though it were the selected directory.

At small widths, reduce margins and change composition before shrinking text.
Do not resize the app window, hide required actions, truncate error guidance or
fix widths that force horizontal document scrolling. Reduced motion suppresses
non-essential animation; it does not hide busy or focus states.

## Verification

Review every form and state in [the coverage checklist](../operations/admin-ux-coverage.md).
Checking one representative card or passing accessibility automation does not
qualify its other forms. Review field order, task identity, action grouping and
actual screen composition, including long content and unsupported connections.

The real Chromium walkthrough in `admin-providers-browser.test.ts` renders the
actual modules/CSS, records screenshots and axe findings, traverses controls with
native keyboard events, and checks the four management pages at 320, 360, 375,
414, 480, 640, 768, 1024, 1280 and 1440px. It also covers individual Apps,
System detail navigation, provider states, first-use/recents/discovery, Settings,
new/import and native dialogs. Representative states use 200% text size.

`admin-static.test.ts` checks the token/contrast contract and existing behavior.
Review screenshots as well as automated results: a clean accessibility scan
does not establish good visual hierarchy or successful live management. IPC is
synthetic in this walkthrough; native AppImage startup and real SSH/Azure/provider
readiness are separate qualifications. Build and smoke the final AppImage, and
keep its exact commit identity with the rendered evidence.
