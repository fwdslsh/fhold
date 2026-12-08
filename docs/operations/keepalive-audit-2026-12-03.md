# Keep-alive and activity audit — December 3, 2026

Scope: boot initialization, Supercronic integration, hook registration and
handlers, OpenCode subscriptions and inventories, Codex native polling, Claude
background metadata, AKM Web activity, heartbeat transport and diagnostics.
Review covers cost-producing false activity as well as unsafe false idle.
No live assistant settings or scaling policies were changed.

## Behavior

This section records the published `0.4.1201-beta` behavior. The subsequent
[four-mode policy](../harness-plugins.md#http-keep-alive) replaces the default
with `off`, renames `activity` to `aggressive`, and adds `confirmed` suppression
on unknown activity. Observation and coverage-loss detection remain shared.

`FH_KEEPALIVE_URL` remains opt-in. `FH_KEEPALIVE_MODE=activity` is the default;
`always` deliberately sends every 20 seconds without querying activity. Invalid
modes are rejected. Authentication remains explicit, redirects are refused and
requests have five-second deadlines. The existing scheduler runs even with user
scheduling disabled. There is no additional daemon or model call.

## Confirmed defects and fixes

| Finding | Effect | Correction and regression |
| --- | --- | --- |
| HTTP success concealed unknown activity | A container could remain awake indefinitely while keep-alive appeared healthy. | Unknown is degraded even after HTTP success, with a redacted reason and cost warning. Verified recovery after actual coverage returns. |
| No first-tick timestamp was considered healthy | A never-started heartbeat could look healthy. | Missing, malformed, future and stale timestamps are degraded. Status reads the scheduler receipt rather than making another observer request. |
| One global OpenCode coverage bit | A healthy workspace could hide a failed subscription; late cleanup could revoke a replacement. | Coverage is scoped to native location and observer generation. Tests cover two locations and replacement cleanup ordering. |
| Terminal OpenCode execution events erased the whole session | Overlapping shell/tool work could be marked idle prematurely. | Execution completion clears only its turn; shells/tools retain their own completion events. Session deletion remains a full session boundary. |
| Subscription filtering ignored workspace identity | Events from the same directory but another workspace could affect this observer. | Match both directory and workspace identity. |
| Codex polling noticed active work without publishing it | Missing/delayed hooks could yield false idle after previously valid coverage. | Store the existing observer's bounded native result; busy takes precedence and stale/unavailable observations cannot establish idle. Exact completed-turn retirement is retained. |
| Missing optional Claude SubagentStop inventories invented busy work | Otherwise completed sessions could remain awake until another full Stop. | Preserve earlier inventory when optional fields are absent. A missing required Stop inventory is unknown, not fabricated background work. |
| Hook errors were always global for the whole boot | One identifiable malformed event poisoned unrelated future sessions. | Attribute errors to the exact hashed session when possible; its native SessionEnd/session deletion clears that fault. Unidentifiable loss stays unknown. |
| Missing Claude/OpenCode identifiers created unmatchable placeholder markers | A tool, shell or subagent could never receive a matching completion. | Reject missing identities into explicit unknown diagnostics instead of inventing IDs. |
| Native HTTP inventory had no response-size bound | A malformed or oversized inventory could consume excessive memory on each tick. | Cancel responses exceeding 1 MiB and report unknown, retaining the existing five-second deadline. |
| A retained busy marker concealed failed observation | A missed completion could keep heartbeats looking healthy indefinitely. | Check observation confidence even during work; subscription loss, native API failure and stale Codex observations report unknown/degraded while continuing heartbeats. |
| Reloaded OpenCode observer could declare in-flight work idle | Work started while the plugin was disabled had no start marker. | Query native `session.active` and per-location `shell.list` before deciding idle. Native endurance coverage re-enables the plugin during a running shell. |

## Native contracts and remaining limits

Follow-up simplification keeps observer generation identity but removes its
duplicate readiness state and per-tick file scan. Activity decisions carry their
reason through to the heartbeat receipt, retaining the final observation after
native I/O without a third diagnostic read. Only fhold's own plugin status is
interpreted; unrelated plugin states cannot degrade a healthy observer. Without
an unambiguous fhold entry, malformed inventories remain transiently unknown.
Codex's timestamped native observation is its sole readiness receipt, including
before the first session and after hook-consent changes. Session hooks continue
tracking work independently, including manually launched sessions.

Reviewed against the pinned OpenCode 2.2.6 client/plugin event definitions,
Claude Code 2.1.332 and Codex 0.172.0. Native metadata remains authoritative;
there is no age-based expiry of active work, transcript parsing, CPU heuristic,
automatic hook approval or forced shutdown.

- [Claude's hook contract](https://code.claude.com/docs/en/hooks) explicitly omits
  Stop on user interrupts and allows hooks to be cancelled. A missing terminal
  event, crashed process or stale background inventory can still leave an active
  marker. SessionEnd or a new boot clears it. Reliable reconciliation needs a
  complete native read-only activity inventory or guaranteed terminal events;
  silently expiring work would risk interrupting approvals and long-running jobs.
- Claude Stop/SubagentStop hooks may request continuation. They are not an
  atomic promise that no subsequent work starts. Hooks disabled or bypassed by
  custom native configuration cannot provide complete observation.
- OpenCode inventory is a bounded snapshot, not an atomic handshake with new
  work. `session.active` covers foreground drains and `shell.list` supplies the
  missing running-shell evidence; the shell gap was a fhold integration omission,
  not an absent upstream feature. Inventories prevent false idle after reload
  while the owning location remains loaded. **A native limitation remains:**
  OpenCode can unload a location while its shell continues,
  then return empty inventories. The endurance regression reproduces false idle
  after unobserved work loses its location. Fhold now latches detected observer
  gaps as `opencode-coverage-lost` until a fresh container runtime starts; plugin
  replacement and empty inventories cannot clear that uncertainty. Transient
  HTTP read failures without a subscription gap can still recover. This cannot
  detect a complete unobserved start/unload occurring between polls. See the
  [native reproduction and evidence](./opencode-shell-unload-reproducer.md).
  Native inventories also cannot retire old hashed markers from arbitrary manually launched runtimes:
  those markers lack the process ownership needed to reconcile them against this
  server's inventory without clearing another runtime's work.
- Codex polls the existing worker every 20 seconds, with an eight-second RPC
  deadline and up to 100 recent turns per loaded thread. Older missed terminal
  events remain conservative. A stale polling receipt becomes unknown after
  60 seconds; this expires confidence, never work.
- AKM Web contributes its native `/api/session.active` decision only when
  persistent hosting is enabled. HTTP errors, malformed data or missing secrets
  remain unknown, never idle. Manually launched unconfigured servers and detached
  OS jobs are outside the observer's coverage.
- Unknown remains fail-awake and can cost money. It is now observable as degraded,
  but an operator still needs to respond. Always mode is an explicit choice to
  incur continuous ingress activity. Neither mode overrides the host's shutdown,
  cooldown or minimum-replica policy, nor guarantees delivery during outages.

## Process evidence as a possible follow-up

Use native semantic activity APIs first. For explicitly owned executions, existing
child handles or Linux pidfds reliably observe that process's exit without PID
reuse ambiguity. Leader exit alone does not prove descendants finished. A dedicated
cgroup whose complete descendant scope becomes empty provides that stronger
termination boundary. These are established supervision patterns, not activity
heuristics. They require ownership recorded with the observations; an empty scope
could retire only that scope's observations, never unrelated manually launched work.

A long-lived agent process can be alive while idle, thinking, awaiting approval or
blocked on a network request. Process existence, CPU usage, sockets and elapsed
time cannot distinguish those states reliably. Per-task cgroups also need host
delegation, which ordinary container deployments cannot assume. This PR therefore
uses available native APIs and does not introduce a process scanner, cgroup service
or timeout that silently clears active work.

References: [Linux cgroup empty notifications](https://docs.kernel.org/admin-guide/cgroup-v2.html#un-populated-notification),
[pidfd process identity and exit observation](https://man7.org/linux/man-pages/man2/pidfd_open.2.html),
and [systemd's established cgroup lifetime semantics](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html#ExitType=).

## Verification

Regression coverage in `scripts/keepalive.test.ts`, `scripts/codex-bootstrap.test.ts`,
`scripts/akm-web-activity.test.ts` and `scripts/remote-runtime.test.ts` exercises
completion, overlap, cancellation, failure, coverage loss, pending approvals,
malformed input, native API outages, stale observations, both editions and modes,
authentication separation and redaction. Socket cases use disposable local servers.

`scripts/smoke-keepalive.mjs IMAGE --always` checks real cron heartbeats during
native idle with user schedules disabled. The ordinary and `--endurance` profiles
exercise real shell activity, natural idle, unload and plugin disable/re-enable,
including re-enabling during work that started without an observer. Detected
coverage gaps must continue sending through native unload and plugin replacement,
then clear only on a real container restart. Normal idle without a gap stays quiet.
`scripts/smoke-image.sh IMAGE assistant activity` exercises real Claude prompt,
completion and nonretryable API-failure hooks against an offline Anthropic-format
provider. A held-open stream-JSON Claude session must become idle after its turn
completes, before process exit, so SessionEnd cannot conceal failed Stop cleanup.
It then exercises the actual Codex
server, approved hooks and observer against an offline provider, including
failure, interruption and return to idle. Independent child completion is covered
by the hook/observer regression tests.
Local execution results are recorded in the PR; cloud autoscaler behavior and
real vendor-account pairing are not established by these fixtures.
