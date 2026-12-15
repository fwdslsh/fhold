# f/hold

A home for your personal AI. **fhold** combines one persistent OpenCode agent,
AKM knowledge and recurring work in a single default Assistant container.

Assistant editions: **AIO** retains OpenCode, Claude Code and Codex; **Slim**
retains OpenCode and the shared AKM/web, browser, scheduling and recovery tools.
Only AIO and Slim publish automatically; Claude-only and Codex-only builds are
available manually. See [Assistant editions](docs/assistant-editions.md).

Canonical source: [fwdslsh/fhold on GitHub](https://github.com/fwdslsh/fhold).
Download the stable Linux release from [GitHub releases](https://github.com/fwdslsh/fhold/releases/latest).
Release notes identify the matching container image versions.
Download a standalone CLI or optional Admin AppImage for x64 or ARM64.
Fresh installs use the matching public [Docker Hub images](https://hub.docker.com/r/fwdslsh/fhold-assistant)
automatically. No npm installation or Docker Hub account is required.
Public Windows and macOS downloads remain deferred; native preview packaging
does not qualify hosting. See the [release notes](CHANGELOG.md)
and [reviewed dependency exceptions](docs/operations/release.md#current-advisory-exceptions)
for current platform limits and accepted advisories.

Use [Installation](docs/installation.md) for downloads and first setup,
[Managing fhold](docs/managing-fhold.md) for lifecycle, knowledge and recovery,
and [the documentation map](docs/README.md) for connections and technical details.
The [documentation website](https://fhold.fwdslsh.dev/) is built from these
same files; contributor build and deployment details are in the
[website runbook](docs/operations/docs-website.md).

Optional Guardian supplies authenticated, policy-scoped MCP.
[Agent-to-agent (A2A) communication](docs/a2a.md) is **experimental** and off by default.
One Portal image adds Discord and Slack. The local Admin utility manages setup and settings,
with a welcome/instance picker; it is not a chat server or background service.
Admin settings manages hosts and automatic AppImage updates, using
Stable by default. App updates never change running agents or container images.
Trusted OpenCode and experimental native Codex/Claude workers bypass Guardian.
Both native supervisors start by default; either can be explicitly disabled.
Native sign-in, workspace trust and consent remain explicit user decisions.

New named homes live under `~/fhold/instances/<name>`, leaving `~/fhold` available
for backups, docs and other local files. The CLI accepts
`fhold install --name personal-agent` or `fhold status -n /absolute/instance/path`. Selection
is argument → optional `FH_HOME` → current directory, so one shell can manage
multiple instances without exporting variables. Admin's unnamed default is
`~/fhold/instances/default`; its folder picker still supports any custom location.
See [installation](docs/installation.md#select-an-instance) for instance selection.
Existing homes are never moved automatically. Different homes receive separate
Compose projects. Welcome can create another instance; name it, accept or change
the suggested folder, and setup chooses free ports. Manual port overrides are
under Advanced. A DNS-safe name under the default instances root is also its
initial container/hostname identity. Selecting an existing home never renames it.
No separate instance selector or second instance-name registry is introduced.
Never point fhold at a foreign or unrelated nonempty home. Supported portable
restore requires fhold's own backup manifest; no old-product import is provided.

OpenCode, Codex and Claude system policies live under release-owned `system/`;
updates refresh them and they are read-only inside Assistant. User preferences
remain operator-owned. AI-service/model preferences use native OpenCode through
Admin and apply without restarting. Advanced custom policy requires an explicit
operator-maintained mount through the custom Compose overlay, then restart.
See [harness configuration](docs/managed-harness-configuration.md) for ownership,
paths, permissions and hooks.

For ephemeral containers, opt-in [Assistant recovery](docs/assistant-recovery.md)
uses directory or Blob destinations while working SQLite stays local. Configure
managed instances through Admin's **System → Ephemeral container support** or
`fhold recovery`; external deployments use the same image-native contract.
Its independent checkpoint timer keeps running when user scheduling is disabled.
It adds no cloud management tools or mandatory sidecars. **System → Import / export**
offers either reviewed portable content for a fresh agent or an entire stopped
instance, including sessions and sign-ins. Full import requires an empty folder
and leaves containers stopped; external drives/checkpoints need separate protection.

## Develop

```bash
bun install --frozen-lockfile
bun run check
bun run test
bun run lint
bun run --cwd packages/cli build
bun run --cwd packages/electron bundle
```

See [testing](docs/technical/testing-workflow.md), [release gates](docs/operations/release.md),
and [architecture/security](docs/technical/core-principles.md). Exact tool pins
live in package manifests and the single lockfile, not this README.

Owned source is licensed under MIT; see [LICENSE](LICENSE). Third-party tools
and dependencies retain their own licenses.
