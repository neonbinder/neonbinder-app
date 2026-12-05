---
name: fake-bsc-unrecorded-reads-look-like-sign-in-failures
description: On a local build, a fake-BSC "unrecorded" 501 shows in the UI as "couldn't sign in to BSC"; verify a fetch's filter from Convex logs instead
metadata:
  type: reference
---

On a per-worktree deployment, BSC is the fake (recorded replies). Any read with no recording
returns HTTP 501 `error="unrecorded"`, and the build ledger reports it as "we couldn't sign in to
BSC". That is the harness, not an app bug, so don't report it as a finding.

To check what a fetch actually asked BSC for (e.g. that a moved insert kept a parallel filter),
stream logs while clicking: `npx convex logs > <worktree>/scratchpad/x.txt &` (macOS has no
`timeout`; kill the process after). Grep for `[fetchCardChecklist] ... filters:` (shows
variantType / variant / variantName) and `raw rows` (row count). Delete the dump afterwards.

Registry sets marked fresh-only/sole-writer are spent once a pass walks them: say so in the report
so the coordinator re-seeds before the spec runs.
