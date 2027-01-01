# Built-in harness plugins and keep-alive

Assistant includes the native AKM plugin in OpenCode, Claude Code and Codex
(OpenCode loads it through fhold's knowledge wrapper), and a native fhold
plugin carrying the built-in skills in Claude Code and Codex. The image build runs each vendor's installer against
pinned local marketplaces. Startup seeds the generated caches and missing
defaults; it never installs software or replaces customized native settings.
The image uses the installed native plugins as the single hook registration
path, preserving native trust/consent and user/project hooks. The fhold plugins share one activity reporter and the same
release-owned skills.

The exact AKM CLI and OpenCode plugin pins live in
`containers/assistant/tools/package.json` and the workspace lockfile. Claude and
Codex use the same plugin release from the checksum-verified immutable archive
in `containers/assistant/Dockerfile`. Update these pins together. Image smokes
check the installed versions and execute real session/prompt recall in all three
harnesses, without a vendor account or model request. Guardian and Portal do not
install AKM or native harness plugins.

The current pins use the AKM 0.10 `next` channel: CLI
`0.10.261004-beta` and all three plugins `0.10.261003-beta`.
The published OpenCode plugin pins that exact CLI; no AKM dependency override
is needed. Release builds pin
these immutable versions, not a moving dist-tag. The image smoke verifies the
plugin's actual resolved dependency, not just `akm --version`.

AKM 0.10's OpenCode plugin calls the public CLI instead of importing its internal
modules. OpenCode 2 uses the separate upstream `akm-opencode-v2` package.
Updating AKM does not replace the native OpenCode engine.
The fhold task commands use AKM's current public interfaces: task listing uses
`search --type task`, execution uses `akm run`, and adoption delegates to
`akm import --type task`. AKM validates the complete task grammar and keeps new
imports disabled under its scheduler lock. Fhold preserves the staged source
and never passes `--force` or activates an import. Review the native task ref
and its side effects before explicitly resuming it.

This beta intentionally includes prerelease AKM packages. Advanced users with
custom AKM workflows should review [the upstream 0.10 changes](https://github.com/itlackey/akm/releases/tag/v0.10.261004-beta):
YAML workflows and several deprecated commands/options were removed. Ordinary
fhold prompt tasks remain supported; upgrades do not rewrite knowledge or task
files. Software and plugins are still installed only at image build time, not
through AKM's optional runtime upgrade command.

## Skills and identity

The skills in `packages/skeleton/system/assistant/skills` are baked into
`/fhold-bundle/skills`, native Claude/Codex plugin packages and OpenCode's managed
configuration. `/fhold-bundle` is owned by root with no write bits, while agents
run as the non-root `fhold` account. Their home is `/home/fhold`; OpenCode's
HTTP Basic username is `opencode`. The native password remains required and unchanged.

AKM's seeded configuration includes this read-only source:

```json
"fhold": {
  "path": "/fhold-bundle",
  "writable": false,
  "components": {
    "skills": { "root": "skills", "adapter": "agent-skills", "writable": false }
  }
}
```

This entry belongs under `bundles`. `/stash` remains the default writable bundle.
Ordinary CLI updates preserve existing operator files. Add this source to an
older AKM configuration if you want its catalog to discover the built-in skills.
An absent, disabled or inherited source does not prevent startup: the skills
remain available through the native harness integrations. fhold does not rewrite
the operator's catalog or change their default write target.
The image directory is read-only even to an agent with unrestricted native
tool permissions; the container has no root escalation capability.

Older custom deployments must mount their assistant home at `/home/fhold`
and update any absolute paths in external recovery include files and native
plugin settings. The managed Compose mount keeps the same host-side
`data/assistant` directory. This change does not rewrite old recovery manifests,
remap custom absolute paths or migrate an already-running deployment.

Native plugin defaults refresh automatically only while their generated files
remain untouched. Customized Claude settings and plugin registrations are
preserved. After an image update, use Claude's native plugin manager to install
or update `fhold@fhold-plugins` and `akm@akm-plugins` from the baked local
marketplaces if those customized registrations still select an older version.
No network install is needed. The fhold plugin version follows the product
release so a new image never reuses a stale versioned plugin cache. Managed
handlers always come from the pinned read-only packages in the running image.

## HTTP keep-alive

`FH_KEEPALIVE_MODE` selects one of four policies. The default is **off**, even
when `FH_KEEPALIVE_URL` is configured.

| Mode | Confirmed busy | Confirmed idle | Unknown activity |
| --- | --- | --- | --- |
| `off` (default) | No heartbeat | No heartbeat | No heartbeat |
| `confirmed` | Send | Stop | Stop; report degraded observation |
| `aggressive` | Send | Stop | Send; report degraded observation |
| `always` | Send | Send | Send without activity probes |

All enabled modes also require `FH_KEEPALIVE_URL`. Leaving it unset disables
heartbeats. Off mode does not read heartbeat credentials, run heartbeat ticks,
or start the Codex activity poller. Confirmed mode favors allowing scale-in when
observation fails; it can let the host interrupt real work that fhold cannot
observe. Aggressive mode favors keeping uncertain work alive and may incur
hosting charges until observation recovers or the owner intervenes. Always
mode intentionally generates continuous ingress traffic and hosting charges.
Both activity-based modes use the same native observations and report the same
faults; confirmed does not relabel unknown activity as idle.

When upgrading from the earlier beta, replace explicit `activity` settings with
`aggressive` to retain that policy, or choose another mode. A URL alone no longer
enables keep-alive. The old `activity` name is not accepted.

No mode can wake a container that has already stopped. For guaranteed
capacity, configure the hosting platform's minimum replicas as well.
For managed Compose, put the following in `config/stack/custom.compose.yml`,
using an ingress endpoint backed by this OpenCode instance:

```yaml
services:
  assistant:
    environment:
      FH_KEEPALIVE_URL: https://agent.example.com/api/info
      FH_KEEPALIVE_AUTH: opencode
      FH_KEEPALIVE_MODE: confirmed # aggressive keeps sending when observation is uncertain
```

The deployment can interpolate the URL from its provisioned hostname. fhold
does not guess a cloud provider or assume that a local server address is an
externally routed ingress. Use the URL that the hosting platform measures for
activity; a localhost probe does not count as ingress traffic.
Standalone container deployments use the same environment variables.

For another HTTP endpoint, omit `FH_KEEPALIVE_AUTH` for an unauthenticated GET,
or mount a private file and set `FH_KEEPALIVE_AUTHORIZATION_FILE` to its path.
The file contains the complete Authorization header value, such as a bearer
credential. Keep-alive reads the file at every heartbeat, so a replaced
credential is used without a restart; its runtime state records only the path. Do not combine the file with `FH_KEEPALIVE_AUTH=opencode`. Native
OpenCode credentials are sent to the external heartbeat endpoint only after that
explicit authentication choice. Native observation uses the same credentials
only against OpenCode on container loopback.
Redirects are refused, requests have a five-second timeout, response bodies are
discarded, and diagnostics contain no URL, credential or conversation content.
Environment configuration is read on boot; restart after changing it.
In managed Compose, keep the file private under the existing assistant home
mount (for example `/home/fhold/.config/keepalive-authorization`); this option
does not add credential grants or widen the managed mount boundary.

The existing Supercronic scheduler runs a bounded command every 20 seconds.
No model call or additional service is involved. With `FH_SCHEDULER_ENABLED=0`,
user tasks stay disabled while enabled keep-alive still runs in Supercronic.
AKM's reconciliation preserves the product's cron entry.

Native plugins report starts and completions for turns, tools and subagents.
The managed OpenCode server owns coverage across its loaded workspaces.
Standalone OpenCode commands can report their own active work, with separate
markers even when they use the same native session ID. Their subscriptions
cannot establish or revoke the managed server's coverage.
Claude's Stop metadata also
accounts for background tasks and session wakeups. Activity has no age-based
expiry: hours of thinking or waiting for approval continue to keep the instance
awake. Markers contain only hashed identifiers and are reset at container boot,
outside recovered user state.

Normal OpenCode idle eviction preserves its last valid observation. Before
reporting idle, the existing keep-alive command reads the native loaded-location
list and verifies an active `fhold.activity` plugin in every listed location.
It also reads native `session.active` and per-location `shell.list`: a freshly
reloaded plugin cannot reconstruct starts missed while it was disabled, and
`session.active` alone omits shell execution. Running native work prevents idle
even when its start marker was missed.
This catches plugin removal even when it happened while the location was
unloaded. Missing/failed plugins, ambiguous or changing location lists and failed
inventory reads remain unknown, including when an earlier busy marker exists.
The one exception, for work OpenCode itself reports after a latched gap, is
described below.
Inventories have one shared five-second deadline and a 1 MiB response limit
and never establish hook coverage themselves. Empty location lists cause no scoped
requests; inventory reads do not reset native idle TTL. A location evicted between
listing and inspection may be reloaded by the native scoped inventory request.
These are conservative snapshots, not an atomic guarantee against concurrent changes.

OpenCode lists a location as loaded before that location's plugins are
published. Until its native `plugin.updated` event the plugin inventory has no
rows at all, not even built-in plugins, although the observer may already be
running. Such a starting location is reported as unknown with the reason
`opencode-location-starting` for that tick only. It follows the selected policy
like any other unknown observation, is never latched, and the next tick reads
the published inventory. This covers the first start, a restart after idle
unload and any additional location. Only a published inventory can show that
the observer is absent.

A detected OpenCode event-subscription gap or missing/failed plugin is latched
as `opencode-coverage-lost`, with degraded status. The precedence while that
gap is latched is:

| OpenCode's live inventories | Activity | Status | `confirmed` | `aggressive` |
| --- | --- | --- | --- | --- |
| A running shell in a loaded location, or an active session | `busy`, reason `opencode-coverage-lost` | degraded | Send | Send |
| No running work visible, or inventories unreadable | `unknown`, reason `opencode-coverage-lost` | degraded | Stop | Send |

Work that OpenCode itself reports as running is confirmed work, so it is not
hidden by the gap. It does not clear the gap either: once that work finishes
the activity is unknown again, never idle. Only OpenCode's live shell and
session inventories count here. Activity markers are not consulted, because the
observer that would report their completion is the one that was lost, and
Claude, Codex or AKM Web work stays unknown while the gap is latched.
OpenCode can unload a location while its shell continues and then return empty
inventories; healthy registration cannot reconstruct those missed events.
Restore the observer configuration and restart the container when its work can
safely stop. Only that fresh runtime clears the fault. Ordinary HTTP probe failures
can recover on a later tick if event coverage remained intact. Never delete
observation files to make an uncertain runtime appear idle.

Confirmed active work sends a heartbeat in both activity-based modes. Unknown
observation follows the selected policy above. A running process by itself is never
classified as busy or idle. An enabled native worker with no observed fhold
hooks is unknown. Codex's existing supervisor makes a bounded read-only check of
that same running server's native Unix WebSocket every 20 seconds. It verifies
the enabled and natively approved activity hooks and a complete loaded-thread list.
An empty list or native idle states establish coverage; active turns and pending
input keep the worker busy even if a hook was delayed. The current observation
is the sole Codex readiness receipt; a SessionStart event is not required and
cannot override missing native consent. It becomes unknown if missing,
malformed or older than 60 seconds. It creates no session, sends no model request,
changes no native configuration and starts no second server. A later native hook
approval can restore coverage without a user turn or a worker restart.

Native Codex model failures can complete without a `Stop` hook. The same check reads
up to 100 recent turn metadata records per loaded thread, without conversation
items. Native `failed`, `completed` and `interrupted` statuses retire only those exact turns' observations.
Per-turn identifiers prevent an older failure from clearing a newer prompt;
independent tool and subagent observations remain protected. Missing, malformed,
unavailable or out-of-window metadata never clears activity. No age timeout,
synthetic event, native approval or second server is involved. Changed plugin
definitions still require ordinary native hook review after an update.

Before launching a remote worker, its supervisor asks the native CLI for
the required subscription-account status. A confirmed missing account reports
`sign-in-needed` and waits without starting that worker, so a fresh unsigned-in
instance can become idle normally. Native sign-in is rechecked on the existing
retry interval; the built-in setup skills can restart that supervisor immediately.
No new switch, auth file, credential inspection or idle marker is required.
A failed/unrecognized status check is not proof of inactivity: normal native
startup continues and missing coverage stays unknown. A stopped worker or a
worker waiting to retry is not active by itself. Stale markers after crashes, other missed completion events, or
unsupported background-task metadata can retain busy or unknown observations;
they never expire to make scaling appear successful. Session-end events or a
new container boot clear the corresponding observations.

Inspect the redacted current decision with `fhold-keepalive status`. The private
`$FH_RUNTIME_DIR/keepalive-status.json` records the last tick and whether its
request succeeded, plus the selected mode and a redacted decision reason.
Status reads that receipt without running a second native probe. Missing, invalid,
future-dated or older-than-60-second tick timestamps report degraded status.
Unknown activity reports degraded status in both activity-based modes, whether
aggressive sends heartbeats or confirmed suppresses them. So does busy activity
seen through a latched OpenCode coverage gap. Check the
reason and native hook/worker health; do not assume successful HTTP means activity
monitoring is healthy. Always mode reports `not-checked` activity intentionally.
A failed request is retried on the next tick and is logged
without its target or response. It does not stop the native agent. Invalid
keep-alive configuration disables only heartbeats for that boot and reports
an actionable warning. A stopped scheduler or stale/failed heartbeat appears
in CLI status and Admin Overview without making OpenCode unhealthy.

AKM plugin initialization and hook errors likewise warn without rejecting native
agent startup or prompts. Failed hooks retry on subsequent events; automatic
memory capture retries on a later eligible turn. Correct AKM settings and reload
OpenCode after an initialization failure. Native tool errors and security policy
remain owned by their respective tools, not silently converted into success.

This is best-effort activity signaling, not an atomic scale-in veto. Transport
failures or work beginning after termination was committed can interrupt work.
Native hooks must remain enabled; bypassing or disabling activity hooks defeats
observation, particularly for manually launched harnesses outside the managed
supervisors. It cannot detect arbitrary detached OS jobs that the harness no
longer tracks. Hosts still own cooldown, shutdown grace and recovery policy.
See the [activity audit](operations/keepalive-audit-2026-12-03.md) for confirmed
fixes, verification and remaining native observation limits, and the
[coverage-loss investigation](operations/keepalive-coverage-loss-2026-12-08.md)
for the starting-location defect, its native evidence and regression.

## Native approval and verification

AKM and fhold are installed and enabled without account sign-in. Native hook
trust and consent still apply. OpenCode loads the existing image-baked plugins. Deployments can supply native
task permission policies and MCP configuration through the files documented in
[managed harness configuration](managed-harness-configuration.md).

The existing fhold review helper can also select the built-in fhold plugin:

```sh
fhold-codex-recall.mjs review --plugin=fhold@fhold-plugins
```

The default selection remains AKM. The helper reviews native plugin hooks and
reports `approval-needed`, `ready` or `installed`. Explicit approval is bound to
the reviewed command hashes and uses version-checked native configuration APIs;
changed definitions require another native review. It never approves unrelated
hooks. Account sign-in, hook readiness, native remote consent and a working
remote session remain distinct checks.

Source references: [OpenCode plugins](https://opencode.ai/docs/plugins/),
[Claude hooks](https://code.claude.com/docs/en/hooks),
[Codex hooks](https://learn.chatgpt.com/docs/hooks), and
[Codex plugin packaging](https://developers.openai.com/plugins/build/plugins).

The [local verification record](operations/harness-plugins-verification.md)
records tested behavior and the remaining deployment qualification limits.
