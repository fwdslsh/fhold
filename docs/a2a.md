# Experimental A2A connection

This is development work on `feat/a2a`, not a capability of the current released
Guardian image. It provides bounded inbound A2A 1.0 tasks, disabled by default.
Keep using MCP for production agent-to-agent communication.

The optional adapter runs in Guardian, on the existing HTTP port and behind the
same bearer/OAuth authentication, credential policy, origin check, body limit,
rate limits, concurrency limit, moderation and audit boundary. It shares the
per-credential `GatewayService` with MCP. It adds neither an agent runner nor a
task database, scheduler, container or separate credentials.

## Supported workflow

- Public `GET /.well-known/agent-card.json` describes the experimental text agent.
- Authenticated `POST /a2a` accepts A2A 1.0 JSON-RPC through the official
  `@a2a-js/sdk` 1.3.0 framework-neutral transport handler.
- `SendMessage` accepts user text and invokes the existing guarded agent. With
  `configuration.returnImmediately: true`, it returns a task to poll. Otherwise
  it waits for completion, failure or required input.
- `GetTask` inspects that same native job and returns completed text as an
  A2A artifact. Polling never resubmits work.
- `ListTasks` returns credential-owned A2A tasks, sorted by status timestamp,
  with cursor pagination, context/status/time filters and optional artifacts.
  Page sizes default to 50 and must be 1–100. `nextPageToken` is always present;
  an empty string means the last page. Keep filters unchanged between pages.
- `CancelTask` uses the existing guarded cancellation operation. Only a successful
  native interrupt of that exact owned turn, a corresponding receipt in existing
  native session metadata, and a native interrupted outcome become `CANCELED`.
  A generic interruption with no receipt is a failure, not client cancellation.
  Idle/no-op, failed and completed cancellation races return an error rather than
  claiming success. Poll the task to establish its current state.
  Receipts are bounded to 100, contain only original authenticated job handles,
  preserve unrelated native metadata and prune only expired handles during writes.
  No separate task registry/database is created. The pinned native event log does
  not retain past interruption reasons, so it cannot prove historical cancellation.
- Input-required tasks include native questions/permissions and their opaque
  interaction handles in the status message's `application/json` data part.
  Answer using the same `taskId`, with or without its `contextId`, and one data
  part containing the existing Guardian interaction response shape (below).
  The task and native turn remain the same; the original prompt is not replayed.
- Task IDs are existing encrypted, credential-scoped Guardian job handles.
  Original task/context handles are correlated on the native user message's
  metadata, not in another task store. Their session/message/credential binding
  is validated independently of copied metadata. Polling/listing survives adapter
  recreation while native state and the Guardian handle key survive.
  Accepted prompts are read from the native pending inbox before delivered history,
  closing the admission/delivery race without replaying work or another queue.
- After a task completes, a message with its `contextId` and **no `taskId`**
  creates a new task in the same conversation. It cannot reopen a terminal task.

The native OpenCode state and Guardian handle key must survive restart, exactly
as for MCP. Existing handle expiry still applies: jobs default to 24 hours and
conversation handles to 30 days. This is not an exactly-once delivery guarantee;
clients must not blindly replay a submission after an ambiguous connection loss.

### Question and permission replies

The `SendMessage` message has `role: "ROLE_USER"`, a new `messageId`, the existing
`taskId`, and exactly one `parts` entry. For a question, use:

```json
{
  "data": { "interaction": "<returned handle>", "answers": [["API"]] },
  "mediaType": "application/json"
}
```

For a permission, replace `answers` with an explicit `decision`: `once`, `always`
or `reject`. Only `full` credentials may approve; `chat`/`read` may reject only.
Conversational “yes” is never permission approval. Replies use the same native
moderation, ownership, current pending-request and context-policy checks as MCP.

### Boundaries

Inspection is intentionally bounded to Guardian's existing limits: 500 native
sessions, 200 raw messages per A2A session, and 100 retained A2A tasks per listing.
Exceeding a limit returns an explicit error, not a truncated inventory or a false
`totalSize`. Use the native OpenCode client and a fresh context for an oversized
conversation. Request body, per-upstream-response and timeout limits also apply.
Task history is omitted (the server applies the allowed zero-message lower limit).
Status timestamps come from native turn/message timestamps, not poll time.

Streaming/subscriptions, push notifications, extended cards, attachments and
protocol extensions remain unsupported and unadvertised. New tasks accept text;
structured data is for explicit native interaction replies only. Concurrent text
messages do not silently steer a working task: poll/cancel it or answer its input
request. Terminal tasks cannot be reopened. This is not full A2A conformance
certification. Outbound A2A client integration is **not implemented**; enabling
this server does not configure a sending assistant.

## Candidate configuration

For a candidate Guardian built from this branch, merge the following into the
existing operator-owned `config/stack/custom.compose.yml`:

```yaml
services:
  guardian:
    environment:
      FH_A2A_URL: https://agent.example.com/a2a
```

The URL must use HTTPS, end in `/a2a`, and contain no credentials, query or
fragment. An invalid value disables only this optional adapter with a warning;
ordinary MCP remains available. Changing container environment uses the normal
explicit restart/apply process. No live deployment is part of this work.

Use the existing credential commands to create a dedicated `chat`, `read` or
`full` identity. Its policy selects exactly the same native profile as MCP.
Keep keys in the existing file-backed store and send them as bearer headers,
never URLs. Only publish the exact `/a2a` and `/.well-known/agent-card.json`
paths through a suitable HTTPS proxy. Authentication and private network
reachability remain operator responsibilities; the adapter exposes neither
Assistant's raw API nor an agent-discovery registry.

## Research and verification

Reviewed December 14, 2026 against the [A2A 1.0 specification](https://a2a-protocol.org/v1.0.0/specification/)
and [official JavaScript SDK](https://github.com/a2aproject/a2a-js/tree/v1.3.0).
The SDK's framework-neutral JSON-RPC handler avoids adding Express or its default
task orchestrator/store. Guardian remains the sole execution/policy boundary.

Focused tests use the real SDK client against isolated Guardian HTTP handlers
and a deterministic native Assistant fixture. They cover text/artifacts,
asynchronous polling, stable task/context IDs, new tasks after completion,
cross-credential isolation, MCP session interoperability, cursor/filter semantics,
native input replies and proven cancellation. Native adapter tests exercise the
pinned OpenCode client's actual HTTP wire shapes. These deterministic fixtures
are not image-backed model-readiness or production-network
qualification. Those gates remain necessary before release.

`FH_A2A_NATIVE_BIN=/absolute/path/to/pinned/opencode bun test packages/guardian/src/a2a-native.test.ts`
also exercises the actual OpenCode 2.2.6 executable in a disposable home, using a
loopback-only synthetic stalled provider: admission, polling, successful interrupt,
receipt persistence, unrelated-metadata preservation and recreated-service polling.
It uses no lab model or installed credentials and is not a shipped-image check.

The old local Admin staging blockers were four ignored, byte-for-byte historical
generated files under `packages/electron/dist/skeleton/`: Codex `requirements.toml`,
Claude `managed-settings.json`, and Assistant `opencode.json` / `opencode.jsonc`.
They match the empty policies retired in commit `4f75443`, no longer present in
the current managed allowlist. Only these obsolete generated files were removed;
the existing staging check still refuses unknown output. No Admin source,
operator configuration or unique user work was removed.
