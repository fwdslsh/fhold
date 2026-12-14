# Experimental A2A connection

This is development work on `feat/a2a`, not a capability of the current released
Guardian image. It is a **partial A2A 1.0 implementation**, disabled by default.
Keep using MCP for production agent-to-agent communication.

The optional adapter runs in Guardian, on the existing HTTP port and behind the
same bearer/OAuth authentication, credential policy, origin check, body limit,
rate limits, concurrency limit, moderation and audit boundary. It shares the
per-credential `GatewayService` with MCP. It adds neither an agent runner nor a
task database, scheduler, container or separate credentials.

## Implemented slice

- Public `GET /.well-known/agent-card.json` describes the experimental text agent.
- Authenticated `POST /a2a` accepts A2A 1.0 JSON-RPC through the official
  `@a2a-js/sdk` 1.3.0 framework-neutral transport handler.
- `SendMessage` accepts user text and invokes the existing guarded agent. With
  `configuration.returnImmediately: true`, it returns a task to poll. Otherwise
  it waits for completion, failure or required input.
- `GetTask` inspects that same native job and returns completed text as an
  A2A artifact. Polling never resubmits work.
- Task IDs contain only existing encrypted, credential-scoped Guardian handles.
  Their native job/session relationship is validated. The adapter preserves the
  original context ID across polling, without an in-memory task ledger.
- After a task completes, a message with its `contextId` and **no `taskId`**
  creates a new task in the same conversation. It cannot reopen a terminal task.

The native OpenCode state and Guardian handle key must survive restart, exactly
as for MCP. Existing handle expiry still applies: jobs default to 24 hours and
conversation handles to 30 days. This is not an exactly-once delivery guarantee;
clients must not blindly replay a submission after an ambiguous connection loss.

## Explicitly unfinished

`ListTasks`, `CancelTask`, task-ID/input-required continuation, streaming,
subscriptions, push notifications, extended cards, attachments and protocol
extensions return an explicit unsupported/content-type error. They are not
silently ignored, and the card advertises neither streaming nor push support.

In particular, a generic native interruption is not proof of client cancellation.
The adapter does not invent a cancellation ledger or report `CANCELED` without
native evidence. Input-required work is reported honestly, but must currently be
answered through the native OpenCode UI or Guardian MCP. No text message grants
a permission or creates a replacement job behind the caller's back.

Because core task listing and continuation remain unfinished, this branch must
not be described as fully A2A-compliant. Outbound A2A client integration is also
**not implemented**; an A2A server alone does not connect sending assistants.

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
cross-credential isolation, MCP session interoperability and explicit unfinished
operations. They are not image-backed model-readiness or production-network
qualification. Those gates remain necessary before release.

### Local checkpoint, December 14

Using the repository's pinned Bun 1.4.5:

- Ten focused A2A cases pass; the complete Guardian suite, with socket cases
  enabled, passes 83 cases, including existing MCP/security regressions.
- All-package typechecks, repository lint (zero errors; existing warnings) and
  the standalone CLI build pass.
- The broader `bun run test` stops in the Admin phase (246 pass, one failure),
  and Admin bundling fails on the same pre-existing generated staging file:
  `packages/electron/dist/skeleton/system/codex/requirements.toml`. Current main's
  asset allowlist no longer includes it. No Admin source or old build output was
  changed/deleted to conceal that failure; later full-suite phases were not run.
- Audit, all-profile Compose, image-backed runtime/security/provider checks and
  public CI qualification are still outstanding. This local checkpoint is not
  a release-qualified or fully interoperable A2A implementation.
