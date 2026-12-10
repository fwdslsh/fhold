# Release runbook

For the contributor walkthrough, see
[update dependencies and make a release](updating-dependencies-and-releasing.md).

GitHub at https://github.com/fwdslsh/fhold is the canonical source and contribution
host. `.github/workflows/release.yml` builds Linux downloads and signed amd64/arm64
images on GitHub, verifies uploaded checksums and publishes the release. Public
Docker Hub repositories are `fwdslsh/fhold-assistant` (AIO), `fwdslsh/fhold-assistant-slim`, `fwdslsh/fhold-guardian`
and `fwdslsh/fhold-portal`. Fresh CLI/Admin installs select the latest published
runtime cohort pinned by their release, even when tooling has a newer version.
No Docker Hub account is needed to pull them.

Publishing uses the repository's Docker Hub credentials and the explicit
`FH_PUBLICATION_CONFIGURED=true` repository variable. Run the workflow from
`main` with the stamped version and `dry_run=false` to publish. The default
dry run builds and validates without publishing release tags, channel aliases or
release downloads. It can write shared build caches and stage digest-bound
candidate images in Docker Hub; these are candidate evidence, not a release.
No npm bootstrap package or
cross-host publishing bridge is required. Previous local qualification records
remain historical; each public release must pass its own workflow gates.

The persisted literal `fhold` namespace is local-only: activation uses
`--pull never`, ordinary update defaults to no pull, and explicit update `--pull`
is rejected. Missing tags require reviewed local builds. Explicit nonlocal
registry intent retains its pull behavior; this is not a new configuration flag.

## Candidate and published version contract

Develop and functionally validate candidates using their commit SHA and image
digests. Finish intentional dependency updates early; focused fixes need not
include unrelated upgrades. Reserve and stamp the release version near
publication, then qualify the final stamped SHA and artifacts. Do not repeat
completed qualification merely because a newer noncritical dependency appears.

### Select the components to publish

Use `SCOPE=tools VERSION=<new-version> STAMP=true bun scripts/bump-release.mjs`
for CLI/Admin changes, then regenerate `bun.lock` with `bun install --lockfile-only`.
Only the root, library, CLI and Admin versions advance. The Skeleton, Guardian and
Portal package versions each pin that image's last publication; the Claude Desktop package
version pins its last published extension. Fresh installs and updates never refer
to an unpublished image or extension tag.

For an AKM-only upgrade, use `SCOPE=assistant` instead. Other image combinations
use comma-separated names, for example `SCOPE=assistant,portal`. The selected image
manifests and Compose defaults advance alongside CLI/Admin; unselected images and
the extension retain their published versions. Extension changes require `SCOPE=full`.
Do not move an unchanged image's channel alias or invent a new tag for its old bytes.

The release workflow defaults to `scope=auto`: the stamped component package
versions select the images to publish. All scopes publish Linux x64/arm64 CLI and
Admin downloads, standard `latest-linux.yml` / `latest-linux-arm64.yml` update
feeds, checksums and the asset manifest. Tooling releases run library,
CLI, Admin and release-helper checks and native artifact smokes. They do not build,
scan, sign or publish containers, build the unchanged extension, or move Docker
channel tags. Release notes disclose each component's actual version.

PR CI shares the publication classifier, with a separate affected-check plan.
Changes to runtime sources, Skeleton,
plugins, seed inputs or dependency resolution select full gates; unknown inputs
also select full gates. Tooling workspace version/dependency declarations can
reuse already locked packages without full gates. Tooling-only package additions
and rehoisting also use tooling gates when every non-tooling consumer's resolved
dependency graph (including peer/optional edges and integrity) is unchanged.
Runtime resolution changes, unexplained changed lock records and unknown lock
formats still select full qualification.
As required by repository policy, docs/site and lockfile-only changes skip product
CI. This does not waive publication's runtime diff or final release qualification.
Component source/Dockerfile changes run full source tests and that component's native
jobs. Pull requests build on amd64 only, and build AIO without Slim. Release
candidates qualify Assistant AIO and Slim on both architectures (four jobs);
Guardian and Portal each qualify two. Claude-only and Codex-only targets are manual-only. Lockfile changes follow each consumer's resolved graph; shared inputs and
uncertain changes retain the affected images or all eight jobs. CI orchestration
changes exercise native gates even when published runtime bytes are unchanged.
Shared native-pipeline changes retain all eight image jobs on a stamped release
branch, including when publication selects only Assistant or tools. Publication
scope cannot override that validation requirement.
See the [check selection table](../technical/testing-workflow.md).
Publication compares each retained component's source and resolved dependencies
with its pinned release tag. Missing tags and omitted changed components fail
before builds/publication. A full release uses the default `SCOPE=full` stamping.

Draft PRs run source checks but defer image builds, Linux AppImages and native
desktop packaging until ready. For an authorized release, push the final stamped
SHA to `release/*` **before** updating/readying the PR at that same SHA, so PR checks
can wait for and reuse the canonical candidate. An ordinary PR branch can reuse
that evidence too; its current base must already be in the candidate's ancestry.

Unpublished local builds, nonpublishing dry runs and candidate receipts do not
consume a version or monthly counter. They can change under the same provisional
version. Keep evidence by SHA/digest and regenerate local checksums/manifests
after a rebuild; older evidence never qualifies changed content. A local
manifest can be regenerated with `validate-release-assets.mjs --write-manifest`.
CI/development artifact downloads are candidate evidence identified by SHA/digest,
not release publication, and do not reserve a counter.
Read-only validation still rejects stale or mismatched checksums.

A public release Git tag, versioned registry image or release-download asset freezes that version,
even if publication later fails before the GitHub release is visible. Never
overwrite those bytes. An exact-content image retry may reuse its public tag;
changed source or public artifact bytes require a new version. Do not reuse
public partial-publication counters as though they were local dry runs.

Establish final publication intent and carry it across the selected scope's package
manifests, artifacts, filenames, checksums and receipt. Full releases also advance
image and MCPB versions; tooling-only releases retain those published versions.

`VERSION=<release-version> node scripts/bump-release.mjs` previews stamping;
`STAMP=true` explicitly writes. It must preflight every listed input first.
Regenerate the single root lockfile and rebuild all embedded assets after
manifest changes. No automatic release/schema migration registry is needed.

All three CLI build commands disable Bun's compiled dotenv and bunfig autoload
with `--no-compile-autoload-dotenv` and `--no-compile-autoload-bunfig`.
Run the actual compiled-binary regression from a directory containing hostile
`.env` and `bunfig.toml` fixtures; source-level tests alone do not prove this
launch boundary. Earlier releases passed those actual-binary checks and artifact gates;
subsequent source changes do not rebind their artifacts to another revision.

The Assistant image also fixes the distinct Bun helper/AKM workspace-preload
boundary with native `BUN_OPTIONS='--no-env-file --config=/dev/null'`. Verify
that hostile `/work/bunfig.toml` preloads do not execute through managed helpers
using the real-image/native-harness smoke. This is an image runtime option,
not a replacement launcher or configuration service.

### Release version format

Release versions use `X.Y.MMNN[-alpha|-beta|-rc]`, validated by
`scripts/set-version.mjs`. Month selection is UTC. `NN` starts at `01`
each month and runs through `99`, shared by all channels. Examples:
`0.4.1001`, `0.4.1002`, `0.4.1101`, or `0.4.1001-beta`. Promotions consume the
next counter; `0.4.1001-beta` promotes to `0.4.1002-rc` or `0.4.1002`, never a
different channel under the same public counter. No prerelease serial is allowed.

Keep the patch a canonical SemVer integer. For January through September, omit
the leading zero from the complete patch: January counter 01 is **`0.4.101`**,
not `0.4.0101`; September counter 99 is `0.4.999`. The two counter digits stay
present. Counter00, invalid months, `NN=100`, and year-prefixed 0.4 patches are
rejected. Abandoned unpublished candidates do not consume a counter; an
abandoned partial public publication does. Check public tags, releases and
versioned images before choosing the next unused counter. Local candidate
receipts do not reserve versions. Counter gaps are allowed; published counter
reuse is not.

Comparison uses major/minor, numeric month/counter, then channel. The year is
not encoded and the parser does not invent one. At December-to-January rollover,
start a new minor line, for example **`0.4.1299` → `0.5.101`**. January on the
same minor line would be a SemVer downgrade and is refused. After counter 99,
wait for the next UTC month or explicitly review a new minor line; never widen
or wrap the counter. A new minor line takes normal SemVer precedence even when
its patch is numerically smaller.

The first stable release is **0.4.1001**. Published pre-0.4 versions remain
immutable but are not accepted for new stamping.

All stamping, release workflow and artifact validation use the shared parser.
CLI/Admin derive their own, runtime and MCPB versions from the owning manifests;
updates advance only previously managed image defaults, preserving explicit pins.
Download names, native plugin manifests, Compose defaults and release asset
receipts retain the exact release string. No native database, recovery schema,
credentials, instance identity or checkpoint authority depends on the release
version format.

## Linux acceptance

Run [the test gates](../technical/testing-workflow.md), CLI/Admin builds and
[rendered/packaged Admin verification](admin-setup-verification.md), all-profile
Compose, Guardian security, own-backup/history preservation and real-image tests.
Build Assistant/Guardian/Portal from locked dependencies for Linux amd64/arm64,
smoke/scans on native architecture, validate non-root/capability/mount boundaries,
and run real AKM checks in all three harnesses.

Required distribution is Linux x64/arm64 CLI and AppImage Admin, both architecture
update feeds, optional MCPB, checksums and a versioned asset manifest.
`validate-admin-update-feeds.mjs` verifies the exact version, architecture-specific
filename, size and SHA-512 of each generated feed before and after upload.
`validate-release-assets.mjs` rejects
missing/unexpected/empty/symlink/corrupt artifacts. A checksum set is not proof of
runtime readiness. Record live provider/schedule/MCP/portal results separately.

Electron-builder generates GitHub feed metadata but never publishes directly:
packaging commands use `--publish never`; only this release workflow uploads.
GitHub uses `latest-linux*.yml` even for prereleases; electron-updater resolves the
selected release by channel and falls back to that release's standard feed.
Stable is the Admin default regardless of the installed build's suffix. Beta
includes stable; Alpha includes beta and stable. RC remains a valid product tag,
but is not an Admin update channel and is not offered by these preview channels.
PR AppImages carry `fholdPreview: true` build metadata and do not self-update away
from the reviewed PR. Existing updater-free versions require one manual install
of an updater-enabled release. Never add feeds to or replace older public tags.

The separate `admin-desktop-native.yml` workflow produces Windows/macOS previews
without container jobs or release publication. It exercises the NSIS Start menu
shortcut/taskbar ID, macOS bundle/Dock icon, packaged resources and actual renderer
startup on native runners. macOS CI uses ad-hoc preview signing only. Native preview
checks are not public release qualification: signed/notarized distribution, native
update feeds and supported hosting workflows must be verified before adding these
platforms to the required release asset inventory.

The retained local alpha may be qualified for the actual Linux x64 host while
ARM64 runtime qualification remains deferred without native hardware. Cross-build
evidence must verify the extracted ARM64 ELF architecture and be labeled
build-only, not a startup smoke. Future public asset validation still requires
the complete declared Linux inventory before publication.

## Current advisory exceptions

These are the product owner's approved exceptions. `bun run audit` passes each
source advisory to `bun audit --ignore`; the image scans read
`.github/trivy-ignore.yaml`. Raw `bun audit` and the report-only image scan still
show every finding. This is not a clean-audit claim.

Image exceptions expire on their `expired_at` date, after which the image gates
fail. Source-audit ignores have no expiry mechanism: remove each one by hand
when its supported upstream chain is patched, and re-review all of them before
each release. Renewing or adding an exception needs the owner's approval.

On December 10, 2026 the owner renewed every image exception for 30 days past
its previous expiry (January 3 → February 2, January 7 → February 6, 2027).
No supported upstream fix existed for any of them: `@opencode/util` 2.5.1 still
pins cross-spawn, glob and minimatch; electron-builder 26 and node-gyp 12 still
use tar 7; npm 12.2.3 still bundles tar 7.

| ID | Scope (package) | Expiry | Linked doc |
| --- | --- | --- | --- |
| GHSA-ghv9-86vm-4v8m / CVE-2026-137199 | Source audit and images (`cross-spawn`) | Source: none; image: 2027-02-02 | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-m6qr-m48x-3xhh / CVE-2026-137198 | Source audit and images (`cross-spawn`) | Source: none; image: 2027-02-02 | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-w3gc-668g-rf8f / CVE-2026-137197 | Source audit and images (`cross-spawn`) | Source: none; image: 2027-02-06 | [PR 139/143 audit](pr139-pr143-merge-audit-2026-12-08.md) |
| GHSA-3g3m-2fjr-6pw4 | Source audit (`glob`) | Source: none | [issue #63](https://github.com/fwdslsh/fhold/issues/63) |
| GHSA-qxr8-q827-836c | Source audit (`glob`) | Source: none | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-c6wh-w8c3-cv3g | Source audit (`glob`) | Source: none | [PR 139/143 audit](pr139-pr143-merge-audit-2026-12-08.md) |
| GHSA-g3hv-75wg-m249 | Source audit (`minimatch`) | Source: none | [issue #63](https://github.com/fwdslsh/fhold/issues/63) |
| GHSA-c859-jr93-m5j4 | Source audit (`minimatch`) | Source: none | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-25mm-r35j-6hgm / CVE-2026-140252 | Source audit and images (`tar`) | Source: none; image: 2027-02-02 | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-wpwg-r92p-fjjh / CVE-2026-140234 | Source audit and images (`tar`) | Source: none; image: 2027-02-02 | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-rgjp-p5j7-w36x / CVE-2026-140235 | Source audit and images (`tar`) | Source: none; image: 2027-02-02 | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-qv2w-fc3h-pm27 / CVE-2026-140236 | Source audit and images (`tar`) | Source: none; image: 2027-02-02 | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-p96f-8xj2-g85p | Source audit (`tar`) | Source: none | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-mpg7-vg3p-wc3m / CVE-2026-140238 | Source audit and images (`tar`) | Source: none; image: 2027-02-02 | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-mhqm-9wj8-w7r4 / CVE-2026-140244 | Source audit and images (`tar`) | Source: none; image: 2027-02-02 | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-jmj2-9c5q-vw73 / CVE-2026-140245 | Source audit and images (`tar`) | Source: none; image: 2027-02-02 | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-hqgx-p3r3-2cfg / CVE-2026-140246 | Source audit and images (`tar`) | Source: none; image: 2027-02-02 | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-gvrf-jx37-rjv5 / CVE-2026-140247 | Source audit and images (`tar`) | Source: none; image: 2027-02-02 | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-6wwr-g865-f46r / CVE-2026-140248 | Source audit and images (`tar`) | Source: none; image: 2027-02-02 | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-4pf9-5fpx-xmr6 / CVE-2026-140249 | Source audit and images (`tar`) | Source: none; image: 2027-02-02 | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-3wwj-8j6r-q339 / CVE-2026-140250 | Source audit and images (`tar`) | Source: none; image: 2027-02-02 | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-98v3-7xjr-fg83 / CVE-2026-140251 | Source audit and images (`tar`) | Source: none; image: 2027-02-02 | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-ffhw-4r4q-5cwv / CVE-2026-140239 | Source audit and images (`tar`) | Source: none; image: 2027-02-02 | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-7c32-79xj-j3jp / CVE-2026-140240 | Source audit and images (`tar`) | Source: none; image: 2027-02-02 | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-72fp-85cc-g945 / CVE-2026-140241 | Source audit and images (`tar`) | Source: none; image: 2027-02-02 | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-xm6h-2993-3ch9 / CVE-2026-140230 | Source audit and images (`tar`) | Source: none; image: 2027-02-02 | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-9hmx-4f52-v64x / CVE-2026-140231 | Source audit and images (`tar`) | Source: none; image: 2027-02-02 | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-9239-v992-p74f / CVE-2026-140229 | Source audit and images (`tar`) | Source: none; image: 2027-02-06 | [PR 139/143 audit](pr139-pr143-merge-audit-2026-12-08.md) |
| GHSA-5qxq-cgm8-6j7r / CVE-2026-140119 | Source audit and images (`tar`) | Source: none; image: 2027-02-06 | [PR 139/143 audit](pr139-pr143-merge-audit-2026-12-08.md) |
| GHSA-343g-5v7x-x325 / CVE-2026-140118 | Source audit and images (`tar`) | Source: none; image: 2027-02-06 | [PR 139/143 audit](pr139-pr143-merge-audit-2026-12-08.md) |
| GHSA-ph3c-p786-j4rp / CVE-2026-140242 | Assistant image npm bundle (`tar`) | image: 2027-02-02 | [PR 140 audit](pr140-dependency-audit.md) |
| GHSA-mrhx-c7xc-m3w5 | Source audit (`zod`) | Source: none | [issue #63](https://github.com/fwdslsh/fhold/issues/63) |

## Public release gates

The GitHub CI/release workflows reuse `gates.yml` and only build Linux
targets. Release validation reuses a successful canonical `release/*` push CI run for the
exact SHA and scope only while it is less than 24 hours old. It verifies
the successful quality job, all eight native image jobs and final native CLI/Admin
artifact jobs for a full release, plus the complete immutable candidate artifact set.
Scoped releases require both native architectures for each selected image, plus
the complete CLI/Admin artifacts. A partial matrix cannot qualify a full release.
Same-repository PRs reuse that exact-head candidate for native checks and
Linux Admin packaging only when their current base is already in the head.
Base retargets and divergent bases retain PR merge-result validation. Product CI
runs on PRs and `release/*` pushes, not on `main` pushes after merge. Direct pushes
to `main` also do not run product CI; use a PR for pre-merge checks. Publication
still requires exact-SHA candidate qualification, including for a new merge SHA.
Image jobs start only after source quality passes; final binary jobs run alongside
them. Publication requires all selected jobs to pass. Successful image jobs alone do not prove source quality.
Tooling reuse needs explicit tooling-test evidence,
or a complete full candidate with successful Admin renderer evidence.
Partial image matrices, skipped docs/lock-only CI and PR runs cannot qualify a
full release. Exact-commit CI in progress is awaited instead of duplicated;
lookup failure stops publication. Absent or invalid candidate evidence runs the
shared gates in candidate mode. Candidate images include the final version,
revision, SBOM and provenance. A local OCI export binds the graph/rootfs to the
native tested image. Once native checks pass, trusted candidate jobs stage that
graph in the component's Docker Hub repository using a unique SHA/run/attempt/
architecture tag. Staging never moves public version or stable/beta channel tags.
After staging is verified, the local OCI archive is removed. GitHub retains the
image descriptor and sealed receipt, without the image archive.
Final CLI/Admin startup checks run before their actual files are retained.
Publication selects exact run/attempt artifact IDs, verifies receipts/hashes and
the staged digest-addressed index, then uses Buildx to compose the release index
from unchanged manifests/attestations. It signs that index and uploads the
qualified final binaries. It does not rebuild images or application artifacts or
download/re-upload complete candidate image archives.

A run completed with GitHub's **Re-run failed jobs** can be reused. Each gate job
names its artifact after the attempt that built it, and jobs that had already
succeeded are not run again, so such a run holds artifacts from several
attempts. Selection takes the newest artifact of each kind up to the run's final
attempt, and only when the job listed as successful in that attempt built it:
the artifact must have been created during that job's execution. Each receipt is
then verified against the run, commit, version, file hashes and the attempt that
sealed it. Nothing is renamed, relabelled or overwritten, and an artifact whose
receipt names another attempt is refused. The run must still conclude
successfully with every selected job successful, so a failed or cancelled
re-run qualifies nothing. The selection step's summary lists the attempt,
artifact ID and digest of every artifact used.
Checksum, feed, signature and download verification remain publication checks.
A separate dry run is optional. Stamp once before final candidate qualification;
changed stamped bytes require new evidence, while successful eligible checks are
reused. Preserve owner-approved coverage exclusions and close the release as soon
as the bounded public-artifact checklist passes, without adding optional probes.
Read-only CI also runs in contributor forks. Release publishing requires
the exact repository/origin and stamped versions, and refuses live publication
unless explicitly configured. The workflows retain immutable image/tag
retry and upload checksum checks. Source hosting is canonical on GitHub; binary
and image publication is a separate operation. Registry ownership and publishing
credentials must be configured before live publication. Verify signing, real
artifacts and download instructions for every release. The CLI delivers a standalone Linux
executable, not an npm bootstrap package.

Trusted canonical release pushes and dispatches from `main` or `release/*` share a Docker Hub
BuildKit cache per component/native architecture across release branches. PR and
fork builds cannot write registry caches or stage candidates; GitHub Actions
cache remains available as a fallback. Cache hits are build acceleration, never
qualification evidence. Measure successful end-to-end runs before claiming a
release-time improvement.

Release Assistant tests retain native harness/security, browser, core keep-alive,
provider/scheduler, directory/blob recovery and upgrade checks. Extended idle/unload
and historical import cases run in `assistant-endurance.yml` weekly or by manual
dispatch against a published image, on native x64/ARM64, without building an image.
Run these cases before merging changes to their behavior; unrelated dependency
releases do not wait for the weekly job. Failures still need investigation, not
silent suppression. Logs/timings remain downloadable artifacts.

Published bytes/tags must not be overwritten. Matching retries are no-write;
differing content requires a new version. Stable uses `latest`; alpha/beta/rc
use their explicit channels. Starting with **0.4.1001**, the recommended release
is stable and GitHub's `releases/latest` endpoint selects it. The temporary
beta-as-latest recommendation is retired. Preserve an operator's native updater
channel choice; Stable still excludes prereleases. Preserve release/checkpoint evidence and
disclose incomplete live/renderer/platform gates.

## Licensing

Owned product source and new image/extension metadata use MIT. Third-party
dependencies retain their original licenses. Existing immutable images and
artifact receipts are historical bytes; changing source licensing does not
rebuild, relabel or re-certify them. A new artifact build requires a new release
identity and its own verification.
