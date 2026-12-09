# Keep-alive coverage lost on a starting location — December 8, 2026

Investigation of the reopened
[#126](https://github.com/fwdslsh/fhold/issues/126): valid native OpenCode work
was permanently reported as `unknown / opencode-coverage-lost`. Reproduced and
traced with the
published `fwdslsh/fhold-assistant:0.4.1202-beta` (index digest
`sha256:8d70c5dba140a79e549486bd03b85dc9fd486cf7aec3ae0ff6e6452431963a8a`),
OpenCode 2.2.6, in offline disposable containers. No live assistant was changed.

## Root cause

`observedActivity` read the native plugin inventory of every loaded location and
latched `opencode-coverage-lost` whenever it found no `fhold.activity` row. That
treated an inventory with no rows as proof that the observer had been removed.

OpenCode lists a location in `/api/debug/location` as soon as its services
start, before its plugin host publishes. Until the native `plugin.updated`
event, `/api/plugin` for that location returns an empty list: no local plugins
and none of the 92 built-in plugins. The observer's `setup()` runs inside that
window. An observation taken there found a listed location with an empty
inventory, concluded the observer was missing and wrote the permanent latch,
although the observer was running and its subscription was established.

The latch was written by native plugin-inventory inspection, never by plugin
cleanup or a lost subscription. Location shutdown was delivered before plugin
cleanup in every trace, and event location identity matched the observer's.

Captured sequence from the published image (milliseconds after the location
was first listed):

| Elapsed | Native evidence |
| --- | --- |
| 0 | `/api/debug/location` lists `/work`; `/api/plugin` returns 0 rows |
| 392 | `fhold.activity` `setup()` runs; observer generation and readiness published |
| 397 | `/api/plugin` still returns 0 rows |
| 472 | native `plugin.updated` for `/work` |
| 488 | `/api/plugin` returns 94 rows, `fhold.activity` `active` |

In the failing smoke run the latch was written 129 ms after the observer's own
setup, while two real location shells were running.

The same window exists whenever a location starts:

- the first start of `/work` at boot;
- a restart after ordinary idle unload: real work created its shell 98 ms
  before the replacement observer's setup, and the inventory stayed empty for
  165 ms. Readiness from the previous generation is still present, so the whole
  window latched;
- a scoped inventory read racing eviction restarts the location itself and
  receives the empty inventory in 21 ms;
- any additional location, about 150 ms each.

The scheduler observes every 20 seconds, so each location start had a small
chance of a permanent false gap; an instance that repeatedly unloads and
restarts its workspace eventually hit it. Confirmed mode then suppressed
heartbeats during real work, and aggressive mode kept an idle instance awake,
until the container restarted. Earlier passes were lucky timing, not a
different architecture or edition.

## Native contract relied on

- `plugin.list` returns the enabled server plugins of a location and their
  status; a row is `active` or `failed`. There is no starting state.
- A published inventory always contains OpenCode's built-in plugins. An empty
  inventory is the unpublished state that precedes `plugin.updated`. This is
  inferred from observed behavior rather than documented;
  [#146](https://github.com/fwdslsh/fhold/issues/146) asks for an explicit
  state.
- `location.shutdown` is delivered to the location's subscribers before plugin
  cleanup runs.

The image smoke asserts the second and observes the first on every run, so an
upstream change to either fails the release check instead of passing silently.

## Fix

An empty plugin inventory is reported as `unknown / opencode-location-starting`
for that observation only. It follows the selected policy like any unknown
observation, never writes the latch, and the next observation reads the
published inventory. A published inventory in which the observer is absent or
failed still latches `opencode-coverage-lost`, and nothing clears that latch
except a fresh container runtime. No marker is reset, no deadline is longer and
nothing is retried.

## Regression

`scripts/keepalive.test.ts` replays the captured native order: a starting
location with running work, an ordinary unload and restart, a second location
starting beside covered work, a published inventory without the observer, and
all four policies through the starting window, recovery and a real gap with
counted heartbeat requests. The earlier `missing` inventory case modelled a
removed observer as an empty inventory and asserted the latch; that is exactly
the starting state, so it is now the `starting` case and must recover. The
`missing-other`, `anonymous` and `failed` cases still latch.

`scripts/smoke-keepalive.mjs` starts a second ordinary location through the same
public request the entrypoint uses for `/work`, while a real location shell is
running, and observes without pausing until the native `plugin.updated`. It
fails if the latch appears, and also if the starting window was not observed,
so a pass cannot be vacuous. The endurance profile does the same across the
restart that follows a natural unload, where real work is the request that
restarts the location. The off and always lanes now also run real unobserved
work after the observer is natively removed and count requests.

## Verification

All runs used offline disposable containers, the installed OpenCode SDK, the
real scheduler and a local HTTP sink that counts heartbeat requests.

| Image | Run | Result |
| --- | --- | --- |
| published AIO `0.4.1202-beta`, x64 | regression, confirmed | fails: `A starting native location must not latch a coverage gap: ["opencode-coverage-lost"]` |
| published AIO `0.4.1202-beta`, x64 | regression, aggressive | fails with the same assertion |
| fix AIO, x64 | always, off, default, confirmed, aggressive (twice) | pass |
| fix Slim, x64 | always, off, default, confirmed, aggressive (twice) | pass |
| fix AIO, x64 | endurance (twice) | pass |
| fix Slim, x64 | endurance | pass |

With the fix, confirmed sent heartbeats during observed work and none after the
observer was natively removed; aggressive kept sending; off sent nothing during
real unobserved work; always kept sending. The unchanged location-shell
assertion passed in every activity-based lane. These runs predate the
precedence agreed below, which changes what confirmed does while OpenCode
itself still reports running work after a gap.

Each endurance run saw five native idle unloads. After one of them a real
session shell restarted the location while it was observed without pausing;
the starting window was seen and no gap was latched. The same run then removed
the observer natively, both while loaded and while unloaded, and confirmed that
those real gaps still latch, survive re-enabling and clear only on a fresh
container runtime.

Without the change to `observedActivity`, six cases in
`scripts/keepalive.test.ts` fail with `unknown / opencode-coverage-lost`: the
`starting` inventory case, the starting location, the unload and restart, the
second location, and the confirmed and aggressive policy cases. With it, all 86
pass.

ARM64 could not be run locally, because the investigation host is x64 only.
CI on the pull request ran the keep-alive smoke for the root-cause fix on AIO
and Slim, `linux/arm64` and `linux/amd64`
([run 48247851178](https://github.com/fwdslsh/fhold/actions/runs/48247851178),
commit `26bd1a0`): all four passed. Signed-in Codex and Claude remote workers
could not be started offline; they report through their own hook markers and
never write the OpenCode latch.

## Agreed precedence after a coverage gap

Before this change any latched gap returned `unknown` before OpenCode's own
inventories were read, so a job that OpenCode reported as `running` was hidden
by the gap and confirmed mode sent nothing for it. The owner agreed the
following precedence explicitly (2026-12-09); it applies only while
`opencode-coverage-lost` is latched.

| OpenCode's live inventories | Activity | Status | `confirmed` | `aggressive` |
| --- | --- | --- | --- | --- |
| A running shell in a loaded location, or an active session | `busy`, reason `opencode-coverage-lost` | degraded | send | send |
| No running work visible, or the inventories cannot be read or are malformed | `unknown`, reason `opencode-coverage-lost` | degraded | stop | send |

- Positive evidence of work and completeness of coverage are separate. Work
  that OpenCode itself reports is confirmed work, so the gap no longer hides
  it. It does not repair coverage either: the latch stays, the status stays
  degraded, and once that work finishes the activity is `unknown` again, never
  idle. An empty inventory does not reset the gap.
- Only OpenCode's public shell and session inventories count, and shells only
  for locations OpenCode already lists as loaded, so observing never loads a
  location. Activity markers are not consulted: the observer that would report
  their completion is the one that was lost. Claude, Codex and AKM Web work
  stays `unknown` while the gap is latched.
- Confirmed is not turned into aggressive. It sends only for work OpenCode
  reports and stops as soon as none is visible; aggressive keeps sending.
  `off` and `always` never consult activity and are unchanged.
- A gap latched by the same observation that sees the running work follows the
  same precedence, within the one shared inventory deadline.
- The scheduler keeps its warning: when degraded work ends it logs the unknown
  observation again, although the reason and, in aggressive mode, the request
  outcome are unchanged.

`scripts/keepalive.test.ts` covers both policies with counted requests: the
observation that latches the gap, a running shell, a running session without a
shell, nothing visible, a stale marker, re-registration, unreadable and
malformed inventories, later work and an unloaded location, plus the
scheduler's diagnostics. Without the change four cases fail; with it all 90
pass.

The image smoke asserts it with the real scheduler and counted requests: after
the observer is natively removed, a real session shell is reported `busy` and
degraded and is paid for under both policies; once it ends the receipt is
`unknown` with the latch still present, confirmed sends nothing for a full
interval and aggressive keeps sending. This replaces the earlier assertion
`Confirmed must suppress heartbeats despite unobserved real work`. Two endurance
waits that expected `unknown` while a shell was still running now expect the
degraded busy observation; the assertions that the state is `unknown` once that
shell has finished are unchanged.

Local x64 runs of images built with the precedence change (offline disposable
containers, real scheduler, counted requests):

| Image | Run | Result |
| --- | --- | --- |
| AIO | always, off, default, confirmed, aggressive | pass |
| Slim | always, off, default, confirmed, aggressive | pass |
| AIO | endurance | pass |
| Slim | endurance | pass |

In both editions confirmed sent one heartbeat while the shell was visible and
none in the interval after it ended (`visibleWorkRequests: 1`,
`unknownRequests: 0`); aggressive sent one and one. The unchanged
location-shell assertion and the starting-location regression passed in every
activity-based lane, and each endurance run again saw five native unloads.
ARM64 was not run locally; the pull request's CI covers it.

## Other lifecycle findings

- A configuration reload that leaves the enabled plugin set unchanged emits
  `config.updated` only. The observer is not replaced and no gap occurs.
- Ordinary idle unload delivers `location.shutdown`, then cleanup; the last
  observation is preserved.
- Creating a session and appending history do not start an unloaded location.
  A session shell does: the location was listed 26 ms after the request with
  an empty inventory, and `plugin.updated` followed 179 ms later.
- **Open:** when the enabled plugin set of a loaded location changes, for
  example another plugin is disabled, OpenCode replaces every plugin instance.
  The old observer's cleanup runs about 2 ms before its replacement's setup,
  with no `location.shutdown`. The old generation still owns coverage, so the
  gap is latched even though a replacement follows immediately. Events in that
  interval are not replayed, so the uncertainty is real but brief. OpenCode
  2.2.6 gives a plugin no way to learn that it is being replaced rather than
  removed, and 2.5.0 publishes the same definitions. fhold does not change the
  plugin set of a running instance itself. The latch is kept, because the
  uncertainty cannot be disproved natively; the missing signal is tracked in
  [#146](https://github.com/fwdslsh/fhold/issues/146).
- After a real latch, running work that OpenCode itself reports is no longer
  hidden; see the agreed precedence above.

Client-MCP cancellation
([#122](https://github.com/fwdslsh/fhold/issues/122)) is unrelated and remains
a separate upstream issue.
