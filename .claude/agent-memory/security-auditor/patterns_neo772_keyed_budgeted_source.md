---
name: neo772-keyed-budgeted-source
description: NEO-772 CFBD college sync: keyed JSON API with a monthly call budget and a staged file-storage blob; what held and where to look on the next keyed source
metadata:
  type: project
---

What held (NEO-772 audit, 2026-12-10):
- Key read from env inside one "use node" internal action; adapter scrubs the trimmed key
  out of every error string (undici's invalid-header TypeError prints the raw header value,
  so split-on-key works); failure logs print timing only; PostHog event is counts only.
- Budget is reserve-before-every-attempt via an injected hook; a missing hook or a throwing
  hook refuses. Grep `reserve:` in non-test code to prove no caller passes `() => true`.
- Staged blob: storage id lives only in internal returns, scheduler carry and the lease row;
  the state reader returns a boolean (`blobStaged`), never the id. Orphan sweep runs only
  after the shared lease is taken.
- Every new module internal; the public widening was behaviour inside an existing
  requireAdmin mutation (Remove Sync Links) and two TESTING_RESET_SECRET-gated seeds.

Where to look next time:
- Upstream strings carried into scheduler args (unmatched team names) were length-capped in
  the history path but not the nightly carry: cap at the adapter, once.
- A new `teams.externalIds` slot rides `teamDocValidator` into signed-in reads (same
  precedent as [[neo771-source-id-side-table]]); say the "no source id in a public return"
  claim is false for team slots rather than pass it.
- Ops docs that say `env set KEY <value>` put the secret in shell history.

**How to apply:** any further keyed or budgeted external source.

Delta (audit-fix round):
- Lease-checked blob record: a stale caller whose lease was taken deletes only its OWN new file
  and returns success; safe because the nightly re-checks the lease at the next step and the
  history path's same-action read throws "blob is gone" into lease-guarded record writes. A
  `{ recorded: false }` return would be the honest contract; check callers if it gains one.
- Moving a step (sweep) from the try-wrapped step switch into `endStep` drops its try/catch:
  a throw there skips `finish`, so the lease idles to expiry and no lastRun is written.
- Month-key budget: "never move backwards" (`prev.month > now`) is safe only while the one
  writer stamps from the server clock; grep writers of the counter field.
