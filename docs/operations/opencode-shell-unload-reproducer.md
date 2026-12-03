# OpenCode 2.2.6: running shells disappear from native inventory after unload

Discovered during PR #140 qualification on December 3, 2026. Two independent disposable native
reproductions and the instrumented fhold endurance test establish the behavior.

## Reproduction

1. Start the pinned OpenCode 2.2.6 server in a disposable home. Set the native
   `experimental.location_idle_timeout` to `"1 second"` to exercise eviction
   without waiting for the default idle period.
2. Subscribe to native events and create a session in `/work`.
3. Submit `sleep 75; printf expected-sleep-completed` through
   `POST /api/session/<id>/shell`. Keep its HTTP request pending.
4. Observe `location.shutdown` while the shell is still running. Read
   `/api/debug/location`, `/api/session/active`, and both `/api/shell` and
   `/api/shell?location[directory]=/work`.
5. Wait for the native shell terminal event and the original HTTP response.

Observed in one run:

| Elapsed | Native evidence |
| --- | --- |
| 193 ms | `shell.created`, status `running` |
| 6,469 ms | `location.shutdown` for `/work` while the shell continues |
| During execution | Loaded locations `[]`, active sessions `{data:{}}`, shell lists empty |
| 75,195 ms | `shell.exited`, status `exited`, exit 0 |
| 75,206 ms | Original shell request resolves HTTP 204 |

The completion event contains the expected output. Querying the scoped shell
inventory reloads the location but does not recover the running shell. This is
loss of visibility, not early cancellation or a misleading HTTP timeout.

## Impact on fhold

With its location plugin disabled while the location was unloaded, fhold has no
start marker for new work. A native inventory can initially report lost coverage,
then eviction removes the location and shell from every inventory. The existing
implementation can incorrectly recover to `idle` while that shell still runs.

The instrumented endurance run observed 45,180 ms of actual shell execution but
only one heartbeat, at 2,894 ms. A later scheduler receipt reported `idle`,
`native-idle`, `degraded:false`, `sent:false` before completion. The heartbeat
assertion remains enabled. The correction must preserve heartbeats through this
loss of visibility, rather than accepting the missing heartbeat.

## Required ownership correction

OpenCode should retain authoritative visibility of work across location unload,
or retain the location until its owned work completes. A complete global native
inventory must include detached/background shells if unloading is intentional.
HTTP 204 alone is not a successful-exit receipt.

Fhold now preserves uncertainty after a detected coverage gap until a real
container restart. Plugin replacement, ordinary native completion and empty
inventories do not clear `opencode-coverage-lost`. HTTP failures while a healthy
observer retains coverage remain transient. The updated endurance regression
requires at least two heartbeats through the same real shell/unload scenario,
continued degraded reporting after re-registration, and quiet idle after restart.
This corrects the demonstrated false recovery, but does not
recover a start/unload occurring entirely between polls. CPU/process-name scans,
disabling eviction globally, or time-based clearing would not repair the native
ownership boundary. A new external event reconciler would duplicate upstream
lifecycle machinery and is not part of this PR.

## Relevant upstream work

OpenCode 2.4.4 includes [#62978](https://github.com/anomalyco/opencode/pull/62978),
which introduces a server-wide process-daemon registry surviving location close,
and [#66502](https://github.com/anomalyco/opencode/pull/66502), which terminates
fallback local commands when their location closes. Source review confirms both
in v2.4.4; this is not a qualified fhold upgrade.

The public shell inventory remains location-scoped. An upgrade investigation must
cover daemon-backed and fallback execution, unloaded locations, and discovery of
all relevant work. The existing OpenCode upgrade hold remains in effect. The
2.2.6 plugin API has no supported process-wide activation scope; keeping an orphaned
subscription after native plugin cleanup is not an appropriate workaround.
