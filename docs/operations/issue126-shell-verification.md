# Native location-shell activity verification

Verified December 8, 2026 against the published
`fwdslsh/fhold-assistant-slim:0.4.1202-beta` image, local image ID
`sha256:212326ec0b982f72d416dbe418832bd2349ef503f73ff9bc632c26ca24cebe42`.

Run the regression through the existing disposable image test:

```sh
node scripts/smoke-keepalive.mjs fwdslsh/fhold-assistant-slim:0.4.1202-beta --mode=confirmed
node scripts/smoke-keepalive.mjs fwdslsh/fhold-assistant-slim:0.4.1202-beta --mode=aggressive
```

The location-shell cases use the installed public `OpenCode` SDK, matching #126's
`client.shell.create/get/remove` flow. They create overlapping jobs, wait for the
short job to finish, and check that the longer job remains busy. A freshly loaded
activity observer also finds the running job through native inventory. The real
cron sends an authenticated heartbeat while work is running. Removing the longer
job returns observation to idle. The existing session-shell checks additionally
verify heartbeat cessation after normal completion and the policy on observer loss.

The confirmed-mode run passed all these cases, including zero heartbeat requests
after observer loss. These are actual native API and HTTP checks in an offline
disposable container, with synthetic authentication and no model calls. This
verifies the application activity behavior; it does not qualify a cloud autoscaler.
No live assistants or recovery settings are changed by this test.

The fix is already in the published beta: native `/shell` inventory contributes
running jobs to `observedActivity`, independently of session events. The added
regression makes the original location-level API case explicit in future image
verification.

This Slim pass did not establish that coverage was reliable. The same check
later failed intermittently on AIO because an observation taken while a location
was still starting latched a permanent coverage gap. See the
[coverage-loss investigation](keepalive-coverage-loss-2026-12-08.md).
