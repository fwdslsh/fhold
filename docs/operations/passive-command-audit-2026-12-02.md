# Passive command and lifecycle audit — December 2, 2026

Follow-up to the task-command defect in PR #139. Review traced CLI dispatch,
shared local/SSH management and Admin snapshots down to Docker activation and
configuration writers. No lab instances were used or changed.

## Confirmed defects fixed

| Path | Previous behavior | Correction |
| --- | --- | --- |
| All local `provider` commands, including `list` and invalid arguments | Started/reconciled the entire stack before argument validation or native API access. | Use the shared session's existing runtime and published ports. Invalid requests fail before contacting Docker; stopped instances remain stopped. |
| `remote pair codex` and `remote setup codex/claude` | Reconciled the stack before pairing or native sign-in. | Execute against the existing Assistant without applying unrelated pending settings. |
| Interactive `remote recall codex` | Started/reconciled containers just to present hook review. The explicit `--status` path already avoided startup. | Both review paths use the existing runtime. Native approval remains explicit. |
| Guided `remote enable codex` | Started/reconciled before hook review and native setup, so a failed/cancelled setup could already have applied settings. | Remove the premature startup. Retain the existing shared enable operation, which applies changes only after successful native setup; explain that effect before confirmation. |
| CLI `remote disable` | Reconciled the whole stack, applying unrelated pending settings or starting a stopped instance; Admin already deferred apply. | Both surfaces use one shared save-only operation. Explain that running workers remain unchanged until explicit apply. |
| Admin disable controls | Always hidden, preventing operators from using the existing disable action. | Show them when the management operation is supported, respecting availability and in-flight operations. |
| Remote status, logs, pairing and manual sign-in | Used saved startup intent as a substitute for the actual running configuration. A pending disable hid a live worker and could allow a competing manual sign-in. | Inspect the existing worker for status/pairing. Manual sign-in checks the running container's startup flag and refuses enabled or unavailable workers. |
| Native setup, connection and recall operations | Direct Docker calls omitted the existing project-home ownership check. | Reuse the shared ownership guard before native account operations, rejecting a same-name project belonging to another home. |

The implicit startup defects came from CLI calls to `runStartAction`, rather
than the native AKM/OpenCode operations. The prior task fix remains included.
Saved intent, runtime observation and explicit lifecycle apply now remain
separate in these remote paths. No new lifecycle manager, automatic repair or
readiness polling was introduced.

## Other paths reviewed

- CLI `status` and Admin snapshots share passive host/application inspection.
  They read saved intent, receipts, Docker metadata and published ports; they do
  not call activation or seed the instance. Regression coverage exercises this
  shared path with pending changes and both running and stopped containers.
- Config/credential/portal views, recovery settings/status and remote status/logs
  read existing data or report unavailability. Tests cover these CLI paths and
  assert instance files and pending receipts remain unchanged.
- Default doctor uses bounded native inspection, including AKM's `--read-only`
  health/migration commands. `--readiness` explicitly makes a model request.
- Local/SSH hosting enumeration and ACA inspection use host metadata operations,
  not deployment apply. SSH may install its private cached management executable;
  that transport preparation is distinct from changing the selected stack.
- Recovery inspect/package preview deliberately use a temporary recovery
  operator with `compose run --no-deps` and a lifecycle lock. They do not invoke
  full-stack activation. This is not a claim of zero temporary host writes or
  zero temporary containers for those explicit operations.
- Install, first-run setup, explicit lifecycle/update, configuration changes with
  apply enabled, and successfully completed remote enablement retain their
  documented deployment effects. Bare `fhold` remains the startup convenience
  command; it is not a status query.

## Verification

`packages/cli/src/commands/inspection-lifecycle.test.ts` drives real CLI
subprocesses with disposable homes, a rejecting fake Docker executable and a
loopback native API fixture. Unexpected deployment commands fail the fixture.
Tests compare file contents and pending-restart state, check error propagation,
and exercise native account operations separately from deployment operations.
Interactive cases simulate terminal availability; they do not authenticate to
real vendor services. Noninteractive cases also run against the compiled CLI.
Disable cases exercise both CLI and Admin's shared management entry point with
running and stopped containers, checking that only the requested saved settings
change. Pending-enable/disable cases distinguish live worker configuration from
saved intent. Foreign-project fixtures reject native account operations before
any command reaches the other container.

The new cases reproduce failures against the original provider/remote dispatchers
and pass after removing their implicit startup. Existing shared management,
remote enable/cancellation and native diagnostic tests remain part of validation.
This audit does not establish that every upstream read API is free of internal
telemetry or cache writes, nor does it substitute for live release qualification.
