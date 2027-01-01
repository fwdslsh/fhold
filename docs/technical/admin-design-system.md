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
  Cancel retains normal text contrast and the shared hit area; do not fade it
  to make the primary action stand out.

## One visual source

[`design-tokens.css`](../../packages/electron/admin/design-tokens.css) owns the
palette, typography, spacing, control height, corners and motion. The existing
[`admin.css`](../../packages/electron/admin/admin.css) imports the shared owners:
`foundation.css` for element defaults, typography, focus and buttons;
`forms.css` for field groups and editor anatomy; and `layout.css` for the
workspace, responsive navigation and task collections. Its remaining rules are
feature compositions. Change a component in its owner instead of appending a
second global rule to a feature stylesheet. Do not add a parallel token JSON, theme service, component runtime,
icon package or per-screen palette. Instrument Sans and its OFL license ship
locally; there is no remote font dependency. The native window background in
`admin-app.ts` equals the `--canvas` token, so startup and resize never flash
another color.

Layout containers own spacing. `form-stack`, `field-grid`, capability fieldsets
and app content use the shared `--form-gap`; pages/cards use `--section-gap`;
labels use `--field-gap`. These components have no external top margins.
Do not add descendant rules such as `.some-page .form-stack { margin: ... }`.
Give a structural group the existing layout class instead. The page/card owns
horizontal padding; ordinary sections, editors and disclosures stay aligned with
it on mobile as well as desktop. Section separators add only vertical spacing.

Use `form-actions` for every commit footer, and `button-row` for adjacent
utilities. Footers share alignment, gap and stretch behavior so wrapped labels
do not leave mismatched button heights. A footer is left-aligned with its form,
with Cancel before the commit action. An editor of saved settings keeps its
footer visible: “Cancel” and “Save changes”. Mark the commit button
`data-draft-action`; `setFormDirty` keeps it disabled until its managed form
changes, and Cancel stays enabled. A button in a form or section is sized to
its label, never stretched across the column. Copy, refresh, folder selection and row
editing use the shared icon button. Keep task-specific choices and form commits
text-labeled. Icon buttons have accessible names and tooltips; their hit areas
remain 44px even though their glyphs are smaller. Do not
repeat “Assistants” beside the home icon or use that same icon for Overview.

### Action placement throughout Admin

Form actions stay in normal document flow, after the fields. Sticky and floating
form action bars are prohibited in Admin. Keep Cancel beside the form's commit
action; do not send the user to the top of a long form to cancel. The permanent
section navigation is separate from form actions.

Group actions by their effect, not their visual size. A field's copy or reload
control belongs beside that field. Test response belongs with model selection;
Cancel and Use model belong in the commit footer. Remove/revoke actions belong
in a separate maintenance group, never beside Save or Approve. Startup controls
belong together, while an image update belongs beside the observed versions and
available target. Open chat is not a lifecycle control.

Reserve the gear for global Admin settings. Use visible text for ambiguous
operations such as Check connection, Restart, Stop, Logs and Change model.
Refresh icons mean reloading displayed data, never connection testing. A tooltip
does not provide essential meaning on a touchscreen. This follows the functional
grouping principles in [Apple's toolbar guidance](https://developer.apple.com/design/human-interface-guidelines/toolbars)
and [Nielsen Norman Group's icon guidance](https://www.nngroup.com/articles/icon-usability/),
without copying platform-specific toolbar placement.

| Role | Treatment |
| --- | --- |
| Page identity | 24px / 600, one visible primary heading |
| Task/editor heading | 24px / 600 |
| Selected model | 32px / 600; the model itself supplies the identity |
| Section | 20px / 600; compact field-group headings use 16px / 600 |
| Body and field labels | 16px / 400 or 500, 1.5 line height |
| Action labels | 16px / 500, shared across buttons, including Cancel |
| Supporting text and metadata | 14px / 400; never substitute for a field label or action |
| Smallest text | 14px; no label, caption or navigation text is smaller |
| Spacing | 4, 8, 12, 16, 24, 32, 48, 64px relationship scale |
| Corners | 4px controls, 8px assistant cards and dialogs; no decorative capsules |
| Color | Neutral graphite surfaces; green for the main action and positive state |
| Icons | 16px inline or 20px in icon buttons, 1.5px outline from the existing SVG sprite |

Use type size, proximity and alignment together. Do not simulate hierarchy with
many near-identical font sizes, very heavy text, random green panels or nested
card outlines. Paths and exact model/image IDs may use monospace; ordinary
instructions and editable prose do not.

## Components

| Component | Rule |
| --- | --- |
| Button | Primary for the main action; one subtle bordered `secondary` style for every supporting command, with a raised hover surface. Related actions share the control type role, at least 44px height and 8px spacing. Cancel and Done retain full text contrast and padding. Use icons only for familiar operations, with accessible names. |
| Field | Persistent visible label, filled surface and bottom boundary, full-width within its form, helper only where a choice needs context, common height with its adjacent button. A placeholder is not a label. Show invalid styling after interaction or submission, never because an untouched required field is empty. |
| Checkbox/radio | 16px native mark and a generous clickable label. Never turn ordinary options into oversized colored switches or policy cards. |
| Link | A destination, in the accent color and underlined. A link beside buttons keeps the control height. Do not style a command as a link. |
| Navigation | Same icon/text alignment and neutral selected surface; `aria-current` identifies the active page. The agent picker has no brand mark or path. |
| Detail navigation | Compact rows open tasks; optional section headings group destinations without adding a navigation level. One Back control, `button.back-link`, reads “← Back to X” above the page title and returns to the actual origin, including alternate entry points. A page two or more levels below a main view shows the breadcrumb instead (see Screen composition). Primary tabs open their index. Mounted drafts survive same-assistant navigation, including while a save completes. Setup and instance changes retain their native cancellation boundaries. History contains public location identifiers, never form values or secrets. |
| Disclosure | Reserve for optional technical output or advanced parameters. Do not use expanding cards or nested accordions as primary navigation. |
| Status | Concise text on the page surface, optionally a small decorative dot. Errors and warnings retain an accent; normal results do not get a bordered box. An error is one `error-note`: danger text with a danger edge on the page surface, no fill. An unavailable feature is one `capability-note` in place of its form. Loading is one `loading-status`: the shared spinner beside its text. Running is not authenticated or paired. Color alone never carries meaning. |
| Feedback | Show outcomes within the initiating task, including after navigation. `notice` places one status beside its trigger: above the footer in a form or dialog, otherwise at the end of the nearest `data-action-feedback` container, page or view. A passing success message is cleared when its trigger leaves the screen. Preserve drafts on failure and acknowledged writes when a later read fails. Never show a global Apply panel. Complete a save through its existing native interruption confirmation; explain all pending scope there. Postponed startup settings remain visible in their editor and as service state in System. |
| Dialog | Named native dialog with the `dialog` class: a fixed `dialog-header`, a scrolling `dialog-body` and a fixed, separated `dialog-footer`, bounded to the window with a 16px margin. Only the body scrolls; the footer and its result are always inside the dialog. Ordinary form components. Cancel precedes the final primary action. Escape and native focus containment remain available. |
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
with compact New, Import and Open folder actions above the list. The header assistant button opens that browsing flow without
discarding drafts; only selecting another assistant asks to discard unsaved work.
This includes authored task scripts; credential values must never become persisted drafts.

Keep task editors left-aligned on a 44rem maximum form rail inside the full-width
workspace. Collection lists, service tables and Knowledge retain the available
width. A narrow section must not inherit a desktop multi-column form simply
because the viewport is wide. Keep task editors on the page surface. Do not enclose every page, field group and
navigation destination in another bordered panel. Use spacing and section rules
to establish hierarchy; reserve distinct surfaces for assistant cards, dialogs and
meaningful status. Apps, System and Settings share these components and gutters.
Empty action footers disappear along with their controls. Short related fields
may share a desktop row, stacking in their reading order on phones.

Use one visible page heading: an editor replaces the card index heading, with a
parent destination to return. Every page and state exposes exactly one level-1
heading; a page or editor title that is an `h2` in the markup carries
`aria-level="1"`. Admin settings uses a labeled gear button in the header
at every screen size. Do not repeat the task description at each nesting level.
Prefer clear control names to paragraphs explaining how to use controls. Retain
brief consequences for cost, credential access, destructive operations and
irreversible choices. Keep optional technical detail out of the primary task flow.

Every selected instance uses the same navigation: Overview, AI model,
Knowledge, Apps and System. Knowledge retains its native embedded AKM browser,
header and full-height layout. Card styles belong to management content, not
the embedded browser or its shell. Hosting providers never replace the navigation or page layout.
At 900px and narrower the sidebar stays in place as an icon rail: the same five
destinations in the same order, 44px targets, each with its accessible name and
a tooltip. The header and navigation do not overlay the scrolling workspace.
CSS sizes the rail; do not measure it in JavaScript or compensate with guessed
content padding. Settings restores both document and
workspace scroll positions; selecting a primary tab starts its page at the top.
Every
tab selection opens its task index. Unsubmitted drafts remain available; a suspended
model connection flow exposes Resume connection setup. Browser Back retraces task
locations. The model editor has an explicit Cancel action for uncommitted changes.
A compact header names the assistant and offers an icon-only home destination, without
a Back arrow. Back moves within a task and preserves its draft. Cancel closes an
unsubmitted editor or ends an in-progress operation; it is never hidden in a
breadcrumb. Once authentication or another native write completes, use Done rather
than implying Cancel can undo it. Done also closes autosaved Admin settings. Destination links are named
for where they go, rather than implying cancellation.
Nested tasks show one explicit parent return control. One level below a main
view that is the Back link. Two or more levels below, it is the breadcrumb:
`navigation.js` builds it from the nesting of `data-detail-page` elements and
their `data-title`, as a `nav` named Breadcrumb holding an ordered list, with
ancestors as links and the current page marked `aria-current="page"`. The
breadcrumb replaces Back there, so a page never has two controls for the same
destination; Back appears with it only when the page was opened from somewhere
outside its own trail, and then returns there. Changing an existing model uses a connection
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
  saved hosts are managed in Admin settings. The count of listed assistants is
  visible above the list, and while hosts are still being read a
  `loading-status` beside it says how many (“Checking 2 hosts…”). A failed read
  is an `error-note` naming its host, or no host when the host list itself could
  not be read. A search with no result offers Clear search, not Add host.
  Show paths on library cards only to disambiguate duplicate names on the same host. Keep full locations searchable and available in instance details.
  New, Import and Open folder share one row with columns sized to their labels, including on narrow
  screens; accessible names retain their full purpose. Paths are
  bounded to two visual lines, with full values preserved for search and access.
- **Overview:** expose the common actions: OpenCode web, Claude Code remote access,
  Codex pairing, private tasks and credentials, updates, service controls and logs.
  Use one connection/action list and one service-maintenance area; two columns on
  desktop and reading order on phones. Keep update targets beside their action,
  separate from restart/stop. Model selection belongs on Model, backups in System.
  Do not repeat the assistant name, paths or the full service table. Observed
  running state does not prove authentication or native-agent readiness. Errors
  link to their owning task; no background probes or paid tests populate this page.
- **System → Services:** owns start, restart, stop and update, observed service
  versions and service warnings. Preserve native confirmations and custom image
  pins. Overview exposes Start/Restart/Stop and Logs shortcuts using these same
  operations, availability checks and confirmations. Docker's cohort label is
  not an exact update target.
- **AI model:** the selected model and provider with one Change model action, followed
  by Provider connections with Add and Edit. The editor replaces both sections; destructive
  connection actions belong inside Edit. One centralized loading/access/error state
  replaces the entire form when settings cannot be read. Unknown inventory is never
  presented as an empty configuration. Preserve drafts across transient failures;
  restore focus to the action that opened the editor. Use concise status results
  rather than tutorial text, while retaining usage-cost and security consequences.
  Never imply saved sign-in proves readiness. Optional paid testing belongs in
  the model chooser; initial setup also exposes verification before finishing.
  Editing an existing endpoint saves its name, address or key directly without entering model selection or changing its models/default. New endpoints still require an initial model.
- **Knowledge:** AKM owns its embedded settings, including its library and its
  own model connections. These do not configure OpenCode's conversational
  model. Do not duplicate AKM settings or imply that these separate native
  configurations are synchronized.
- **Apps:** one inventory ordered OpenCode, Claude, Codex, Discord, Slack, MCP.
  Entries show observed native status and open their task directly, with Apps as
  the return destination. Configured bots open their configuration without a
  summary page and another Edit action. Client apps show useful access details. Credential replacement,
  permissions and network administration are focused editing tasks, not a stack
  of simultaneously open forms. New bot configuration starts with credential entry;
  configured bots show saved credentials with an explicit Replace action. Access
  and default permissions share one configuration form and save. Show native
  allowlists together: populated lists intersect, IDs within one list are
  alternatives, blocked users always lose, and all-empty grants nobody. Name
  the shared credential before changing its policy; a bot is not an independent
  permission boundary. Per-person mappings select credentials after admission,
  not grant admission. Keep rotation with saved connections in Apps.
  Per-person exceptions remain a separate task. Use the existing navigate-and-return pattern;
  do not replace stacked forms with nested expanding sections.
- **System:** group actual tasks under Run, Protect and Diagnose. Services,
  backups and images show existing native observations in their task entries;
  no background inspection is added just to populate a menu. Scheduling, tools
  and workers open directly, without a Deployment menu. Backup recovery starts
  with observed protection and saved destination/schedule, with a primary action
  appropriate to that state. Restore and transfer are secondary tasks below.
  Preparing a new destination is contextual to automatic backup setup, not a restore option.
  Each task row briefly explains its purpose before opening. Common automatic backup settings do
  not ask users to classify a container as ephemeral. Manual export actions
  remain inside the hub with accurate coverage and
  stopped-writer/sensitive-data consequences. Instructions must name
  actual current controls, not retired Welcome/import toggles.
  Keep-alive is a focused sibling editor with its own save/discard actions;
  show the known selected mode and its consequence, reveal connection fields
  only when relevant, and preserve inactive saved values. System exposes
  tools, images/availability, scheduling and workers as separate editors;
  each save owns only its fields. Display known saved/pending values in controls,
  not a “Keep current” selection with the real value in another paragraph.
  Automatic backup coverage and expert parameters use focused child pages
  within the existing native save boundary. Save commits that shared form from
  any child page; Back preserves the draft. Do not label unsaved navigation Done.
  Friendly duration units must retain
  exact native seconds. Never rebase a dirty draft's conflict-check baseline
  merely because a background read observed newer settings.
  Shared draft preparation replaces only an editor's explicit owned fields.
  Refresh and Back preserve unsaved input, including edits made during a read;
  apply rereads saved settings without replacing the operation outcome.
  Backup health is inspected on entry. Each offline operation keeps its Stop, action and Start
  together and requires explicit native confirmation. Inspect checkpoint sources
  before asking for destinations; offer opening the restored assistant without starting it.
- **Admin Settings:** group desktop updates and application-menu installation
  together, alongside the separate host list. Show the running version and one
  update action. Channel and download preferences save on change. Their errors
  stay beside the preferences and restore confirmed values. Show an installation
  action when the menu needs a copy or repair, or when a separate download can
  replace the menu copy. Keep unsupported updater controls out of the flow.
  Failed reads disable only their unknown section and offer a scoped retry; never
  write fallback preferences as though they were read from the user.
  Editing a host replaces its list and unrelated settings; Cancel returns focus
  to the originating action. Do not insert another bordered editor inside a list.
  Remove belongs in the host editor, away from routine list actions.
  A place where an assistant runs is a “host” in every label (Hosts, Add host,
  Edit host, Remove host), never a “connection”.
  The page explains its Admin-wide scope; assistant settings stay in the workspace.
- **Setup/import:** stable top anchor, compact task identity, one step at a
  time, a visible exit and shared field/action components. Every wizard step
  uses the editor rail as its one column width. Installation steps are always
  named Install, Connect, Ready, for every host type. A `review-summary` groups
  what is about to happen: headings 24px above and 8px below, lists and
  preformatted text without extra margins. Do not restore the
  removed Welcome/Create headings. A field's validation message is an
  `error-note` under that field that stays until the value is valid, not only
  the browser's bubble. An option panel inside a step ends with Done, and its
  row on the step then shows the values it holds. A review step has Edit
  choices beside its primary action, not a second Back link above the title.
  After installation, the step's next action leads under its heading with
  Finish later beside it; optional side paths such as Import selected content
  are ordinary secondary actions below the main task. The import task starts
  with two choice cards, one per kind of import. The remote folder dialog lists
  folders as left-aligned rows with a folder icon and labels its Up button.
- **Loading/error:** calm status or actionable error, not a decorative hero.
  Opening errors say “Can’t open this assistant,” show the actual location only
  when known, and offer Choose another assistant, Try again and Settings. Never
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

Task return follows the actual entry path. A detail opened from Overview returns
to Overview; the same detail opened from a hub returns to that hub. Cancel exits
the whole uncommitted task. Native browser history stores public route identifiers
only, and explicit return controls consume that history rather than adding another
parent entry. New instances reset detail navigation. Keep normal status compact;
use open grouped rows for task menus and reserve enclosed surfaces for inputs,
dialogs and warnings that need attention.


## Shared component ownership

- `foundation.css` owns controls and their primary, secondary and icon variants, and link color. Commands are visibly buttons; navigation remains a link or a destination row. Do not restyle a command as plain body text.
- `forms.css` owns field groups, non-sticky action footers, the dialog layout, error/loading statuses, review summaries, collection rows and startup setting rows. Hosts, model connections, saved access and private tasks use the same identity/actions anatomy. Parent gaps own spacing; statuses and lists do not add another top margin.
- `layout.css` owns task headings, metadata badges, workspace navigation, the Back link and the breadcrumb. A task heading does not also receive `section-heading` layout rules. All editors, including private credentials and task review, use the shared left-aligned editor rail.
- Image updates show their target separately from lifecycle controls. The update confirmation and pending-change review retain their native behavior.
- Remote-worker startup is a saved setting, not evidence of authentication or pairing. Getting a native connection link remains an explicit operation. Failed private-task inspection removes stale mutation controls; refreshing must succeed before they reappear.

The [GOV.UK button guidance](https://design-system.service.gov.uk/components/button/) informs action wording and primary/secondary emphasis; [WCAG consistent navigation](https://www.w3.org/WAI/WCAG22/Understanding/consistent-navigation.html) informs stable ordering. These are design inputs, not claims of complete accessibility conformance.
