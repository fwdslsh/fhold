# PR 140 dependency audit — December 3, 2026

The mandatory audit gate found newly published advisories independently of the
keep-alive changes. On December 3, 2026, the product owner explicitly approved
temporary exceptions for the exact 22 IDs below after reviewing their exposure.
The source audit excludes only those IDs and the three existing approved IDs.
Raw audit remains unfiltered; these are accepted risks, not patched dependencies.

The image gate uses verified CVE aliases for the same approved findings,
restricted to the observed npm package versions through Trivy PURLs. These image
exceptions expire January 3, 2027; do not renew them automatically. Raw image
reporting remains unfiltered, and unapproved findings still block qualification.

## Additional PR 142 approval

On December 3, 2026 (Chicago), the owner separately approved
[GHSA-m6qr-m48x-3xhh / CVE-2026-137198](https://github.com/advisories/GHSA-m6qr-m48x-3xhh)
after PR 142's audit reported it. This is distinct from the previously approved
GHSA-ghv9-86vm-4v8m, not an alias or an extension of its approval.
The new high-severity advisory concerns Windows `cmd.exe` argument injection
through incorrectly escaped backslashes; the maintainer states other platforms
are unaffected. The fix is cross-spawn 7.1.0 (or 6.0.7 on the older line).
Compatible consumers already resolve 7.1.0; OpenCode util 2.2.6 and AKM's util
2.1.4 still pin 7.0.6 exactly. No vendor patch or forced override is introduced.

The source exception names only this GHSA. The image exception names its verified
CVE and only `pkg:npm/cross-spawn@7.0.6`, expiring January 3, 2027. Remove both
when supported upstream pins are patched. This does not assert Windows tooling
is safe or waive other advisories; raw reports and all other gates remain enabled.

## Applied fixes

- Updated cross-spawn 7.1.0 wherever upstream ranges permit it, fast-xml-parser
  5.12.1 (and fast-xml-builder 1.3.2), node-forge 1.4.4 and ws 8.23.0.
- Migrated fhold's own CLI and library archive dependency to tar 8.1.1, using its
  native onEntry callback. Type checks and transfer regressions pass; full build
  and regression qualification accompanies this PR.
- Kept all upstream dependency constraints intact. No blanket overrides, vendor
  patches or unsafe cross-major substitutions.

## Remaining findings and exposure

| Dependency | Why it remains | Exposure and required upstream action |
| --- | --- | --- |
| cross-spawn 7.0.6 | OpenCode util 2.2.6 and the AKM plugin's util 2.1.4 pin this exact version. | Advisory concerns Windows batch-file execution; Assistant images are Linux. Upstream must adopt the supported fixed version. Other compatible consumers already use 7.1.0. |
| glob 13.x | OpenCode pins it; npm utility consumers constrain this major. | Ignore-pattern processing can consume excessive resources. Await supported fixed packages; do not replace all versions with glob 14/15. |
| minimatch 9/10 | OpenCode pins 10.2.5; npm and Electron dependencies constrain older majors. | Escaping can change matching semantics. The documented fix is in 11.0.8 or newer; upstream consumers must migrate. |
| tar 7.5.24 | app-builder-lib, node-gyp and pacote still require tar 7. | Archive parsing/extraction vulnerabilities remain in build/package-installation tooling. Fhold's direct transfer and embedded-asset code now uses 8.1.1. Latest checked node-gyp 13.1.0 and pacote 22.0.2 still require tar 7. Do not force tar 8 into them: v8 replaces the stream API and removes sync/callback options. |

These are mitigations and ownership boundaries, not assertions that vulnerable
transitive code is safe. The held OpenCode upgrade is not silently included in
this behavioral fix, and upgrading the primary OpenCode package alone would not
replace the AKM plugin's separate dependency graph.

## Exact remaining advisory IDs

Before these exceptions, the filtered gate reported 22 advisories after the compatible fixes.
The three pre-existing, separately approved Zod/glob/minimatch exceptions remain
unchanged in package.json. Remove each exception when its owning dependency
chains publish compatible fixes. Re-review before the next release and during
dependency updates; additional advisories require separate review.

- [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) — critical: cross-spawn: Command injection on Windows when spawning batch files (>=7.0.0 <7.1.0)
- [GHSA-qxr8-q827-836c](https://github.com/advisories/GHSA-qxr8-q827-836c) — moderate: Glob : `ignore` patterns lack the braceExpandMax limit applied to `pattern` (>=13.0.5 <=14.0.5)
- [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4) — moderate: minimatch: minimatch.escape() output matches more or less than the literal input (>=7.4.0 <=11.0.7)
- [GHSA-25mm-r35j-6hgm](https://github.com/advisories/GHSA-25mm-r35j-6hgm) — high: node-tar UnpackSync never completes sync-stream extraction after any failing entry (PEND/UNPEND imbalance) (>=7.5.22 <8.0.0)
- [GHSA-wpwg-r92p-fjjh](https://github.com/advisories/GHSA-wpwg-r92p-fjjh) — high: node-tar: Incomplete NUL-byte truncation in ustar, GNU, and PAX names causes name differentials and async crashes (<8.0.0)
- [GHSA-rgjp-p5j7-w36x](https://github.com/advisories/GHSA-rgjp-p5j7-w36x) — high: node-tar parses PAX extended headers by newline-splitting instead of length-delimiting, causing record dropping and forged-field injection (>=7.5.0 <8.0.0)
- [GHSA-qv2w-fc3h-pm27](https://github.com/advisories/GHSA-qv2w-fc3h-pm27) — high: node-tar: Archive framing differential from PAX size still being applied to GNU/PAX meta entries via ReadEntry and related size/precedence inconsistencies (<8.0.0)
- [GHSA-p96f-8xj2-g85p](https://github.com/advisories/GHSA-p96f-8xj2-g85p) — moderate: node-tar: ReadEntry pending PAX size reapplication permits metadata-body file smuggling  (>=7.0.0 <8.0.0)
- [GHSA-mpg7-vg3p-wc3m](https://github.com/advisories/GHSA-mpg7-vg3p-wc3m) — high: node-tar: Newline injection in PAX extended-header records enables entry-attribute forgery (path overwrite → npm postinstall RCE on Windows) (<8.0.0)
- [GHSA-mhqm-9wj8-w7r4](https://github.com/advisories/GHSA-mhqm-9wj8-w7r4) — high: node-tar: Symlink containment bypass via nested symlink + '..' (lexical linkpath check) (<8.0.0)
- [GHSA-jmj2-9c5q-vw73](https://github.com/advisories/GHSA-jmj2-9c5q-vw73) — high: node-tar: Symlink linkpath containment bypass via entry paths ending in '/.' (>=7.5.5 <8.0.0)
- [GHSA-hqgx-p3r3-2cfg](https://github.com/advisories/GHSA-hqgx-p3r3-2cfg) — high: node-tar: SymbolicLink extraction escapes the extraction directory on non-Windows hosts via a backslash separator differential (<8.0.0)
- [GHSA-gvrf-jx37-rjv5](https://github.com/advisories/GHSA-gvrf-jx37-rjv5) — high: node-tar: Symlink linkpath escape check is lexical: '..' after an in-archive symlink creates symlinks outside the extraction directory (<8.0.0)
- [GHSA-6wwr-g865-f46r](https://github.com/advisories/GHSA-6wwr-g865-f46r) — high: node-tar: Nested symlink target can escape node-tar extraction root (>=7.5.22 <8.0.0)
- [GHSA-4pf9-5fpx-xmr6](https://github.com/advisories/GHSA-4pf9-5fpx-xmr6) — high: node-tar: Symlink target escapes the extraction directory through an in-archive symlink chain (>=7.5.5 <8.0.0)
- [GHSA-3wwj-8j6r-q339](https://github.com/advisories/GHSA-3wwj-8j6r-q339) — high: node-tar: Symlink containment bypass via chained symlinks lets tar.x() create links that resolve outside the extraction directory (regression since 7.5.5) (>=7.5.5 <8.0.0)
- [GHSA-98v3-7xjr-fg83](https://github.com/advisories/GHSA-98v3-7xjr-fg83) — high: node-tar async extraction deadlocks permanently when an entry's linkpath is a hierarchical relative of its own path (>=7.5.22 <8.0.0)
- [GHSA-ffhw-4r4q-5cwv](https://github.com/advisories/GHSA-ffhw-4r4q-5cwv) — high: node-tar: Global PAX extended header injects attacker-controlled linkpath into tar.Parser entries, bypassing strict-mode validation (<8.0.0)
- [GHSA-7c32-79xj-j3jp](https://github.com/advisories/GHSA-7c32-79xj-j3jp) — high: node-tar: A small archive exhausts memory or CPU through path-reservation bookkeeping (<8.0.2)
- [GHSA-72fp-85cc-g945](https://github.com/advisories/GHSA-72fp-85cc-g945) — high: node-tar crashes the process with an uncaught exception on a 4-byte zstd magic header when the Node runtime lacks native zstd (>=7.5.22 <8.0.0)
- [GHSA-xm6h-2993-3ch9](https://github.com/advisories/GHSA-xm6h-2993-3ch9) — high: node-tar PathReservations.getDirs() quadratic memory amplification via unbounded symlink linkpath depth — uncatchable OOM process kill (<8.0.0)
- [GHSA-9hmx-4f52-v64x](https://github.com/advisories/GHSA-9hmx-4f52-v64x) — high: node-tar: Decompression within the ratio limit is buffered in memory without backpressure, and zero-size entries queue without bound (<8.0.0)

Upstream tar migration contract:
https://github.com/isaacs/node-tar/releases/tag/v8.0.0

## Additional approved image-only finding

The rebuilt Assistant image also contains npm 12.2.3's bundled tar 7.5.22 at
`usr/local/lib/node_modules/npm/node_modules/tar/package.json`. npm 12.2.3 is
the latest published stable npm checked on December 3. Its bundled dependency
adds [GHSA-ph3c-p786-j4rp / CVE-2026-140242](https://github.com/advisories/GHSA-ph3c-p786-j4rp),
which was not among the approved 22. Malformed non-finite PAX sizes can drop
archive entries and cause an uncaught exception during repacking. Tar 7.5.24
fixes it, but the official npm distribution has not adopted that fix.

Fhold's workspace tar consumers are already patched for this particular finding.
Replacing files inside npm's bundled distribution would be a vendor patch, so
none was made. On December 3, the owner separately approved this additional
temporary exception. It is restricted to that exact npm-bundled path and tar
7.5.22, expires January 3, 2027, and must be removed when the official npm
distribution incorporates the fix. It is not added to the source-audit ignore
list, where fhold's workspace dependencies already resolve patched versions.
