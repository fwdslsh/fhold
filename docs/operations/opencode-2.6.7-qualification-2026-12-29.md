# OpenCode 2.6.7 qualification, December 29, 2026

**Result: blocked by AKM.** fhold works on OpenCode 2.6.7, but AKM cannot read
the assistant's replies from its session history. Do not release this pin until
an AKM CLI release supports the new storage.

## Why OpenCode was held at 2.2.6

The hold was set on November 28 because of reported problems with background
subagents ([record](dependency-refresh-2026-11-28.md)). Later records cite
[#122](https://github.com/fwdslsh/fhold/issues/122), which is about cancelling
client-MCP calls and is a separate issue.

Since 2.3.0 every subagent runs in the background. The parent agent goes idle
and is woken by the subagent's report. OpenCode 2.2.6 does the same when the
agent asks for `background: true`, so the Guardian fault was already present.

## Blocker: AKM session history

OpenCode 2.6.7 stores assistant content in the `session_part` table.
`session_message.data.content` is empty. AKM CLI 0.10.261210 reads only
`session_message`, and 0.10.261213 (current `latest`) has no reference to
`session_part` either. AKM therefore sees the user's messages without any
replies, and skips the session as `triaged_out` without reporting an error.

`scripts/smoke-native-akm-policy.mjs` catches this in both Assistant editions.
Recall, the AKM tools and Guardian's context scope pass in the same check.

## Subagents and idle detection

Measured with a scripted model against the real 2.2.6 and 2.6.7 executables:

| Behavior | 2.2.6 (background) | 2.6.7 |
| --- | --- | --- |
| Parent is idle while its subagent works | Yes | Yes |
| Interrupting the idle parent stops the subagent | No | No |
| Stopping the subagent wakes the parent for another turn | Yes | Yes, also with a `quiet` job cancel |
| Longest gap between the subagent ending and the parent waking (25 runs) | 10 ms | 20 ms |
| Job still listed as running after a restart, with nothing active | Yes | Yes |

Guardian now handles each of these. Keep-alive needed no change: with only a
subagent running, the real images of both versions report busy, then idle.

## Other changes in 2.6.7

- The web page is drawn on a canvas, and hiding models moved to **Settings →
  Models**. `smoke-model-picker.mjs` keeps the same assertions.
- Agent and integration listings no longer wait for plugins to activate.
  `smoke-managed-policy.mjs` now waits for the agents. A restricted run sent
  during startup still uses its own agent, instructions and tool limits.

## Avoid 2.7.0

Subagent reports may never reach the parent in 2.7.0
([#77198](https://github.com/anomalyco/opencode/issues/77198),
[#77309](https://github.com/anomalyco/opencode/issues/77309)).
