# fhold documentation

[Assistant editions](assistant-editions.md) explains Slim/AIO selection, manual
Claude/Codex builds and harness-specific keep-alive coverage.

- [Install and first agent](installation.md): Linux source/artifacts and provider readiness.
- [Manage fhold](managing-fhold.md): instance selection, lifecycle, schedules, backup and recovery.
- [Ephemeral Assistant recovery](assistant-recovery.md): directory/Blob destinations, initialization, scheduling, ownership and verification.
- [Portable backup review](technical/portable-backup-review.md): intended use, limitations and improvement findings.
- [Ephemeral Assistant runtime plan](technical/ephemeral-assistant-plan.md): host-independent scheduler/recovery controls, SQLite-native backups and external host responsibilities.
- [Ephemeral implementation review](technical/ephemeral-assistant-implementation-review.md): current code ownership, reusable tests and remaining qualification gates.
- [Hosted instance management](hosting.md): shared CLI/Admin connections, SSH Docker management and experimental ACA installation and lifecycle.
- [Hosting-provider architecture](technical/hosting-provider-architecture.md): composed host, agent, app and data services and the provider extension pattern.
- [Hosting and agent management design](technical/hosting-agent-management-design.md): historical design decisions and operation contracts for the shipped hosting/agent separation.
- [Management verification](operations/hosting-agent-management-verification.md): checked behavior and explicit ACA transport qualification limits.
- [MCP and external clients](remote-mcp.md), [Claude Desktop bridge](claude-desktop.md).
- [Experimental A2A connection](a2a.md): opt-in inbound tasks, polling, listing, cancellation and typed input replies; MCP remains the production path.
- [Discord](portals/discord-setup.md) and [Slack](portals/slack-setup.md).
- [Experimental native remote workers](native-remote-access.md).
- [Built-in harness plugins and keep-alive](harness-plugins.md): AKM, immutable skills, native activity and portable HTTP heartbeats.
- [AKM Web access](akm-web.md): embedded Admin access, persistent URLs, login and iframe settings.
- [Architecture](technical/architecture.md) and [core principles](technical/core-principles.md).
- [Configuration, environment and mounts](technical/environment-and-mounts.md).
- [Native OpenCode configuration](technical/opencode-configuration.md).
- [Managed harness configuration](managed-harness-configuration.md): editable native settings, enforced policies and custom hooks.
- [MCP API reference](technical/api-spec.md).
- [Dependencies and development](technical/package-management.md), [tests](technical/testing-workflow.md).
- [Update dependencies and make a release](operations/updating-dependencies-and-releasing.md): contributor steps, owning pins, native image checks and publication.
- [December 9 dependency review](operations/dependency-refresh-2026-12-09.md): the latest selected versions and holds.
- [Admin verification](operations/admin-setup-verification.md) and [release gates](operations/release.md).
- [Linux qualification and release limits](operations/alpha-qualification.md).
- [Documentation website](operations/docs-website.md): native npm template builds and Pages deployment.

Canonical source and contributions live at [fwdslsh/fhold](https://github.com/fwdslsh/fhold).
The [Linux beta releases](https://github.com/fwdslsh/fhold/releases)
include CLI/Admin downloads and matching public Docker Hub images. Native x64
and ARM64 CI test the runtime images and CLI. ARM64 Admin startup and public
non-Linux distribution remain unqualified. Windows/macOS native preview packaging
is checked separately; earlier local qualification is historical evidence.

Host-specific deployment scripts and third-party addon installers are not part
of fhold's image, CLI/Admin or product test suite. The recovery documents retain
the generic runtime contracts and external host responsibilities.
