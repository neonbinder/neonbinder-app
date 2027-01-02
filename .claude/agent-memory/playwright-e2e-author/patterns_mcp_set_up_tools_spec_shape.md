---
name: patterns-mcp-set-up-tools-spec-shape
description: NEO-940/941 remote-MCP Set Up specs — mcp-client.ts, lazy session echo, set_setup poll cadence, per-row build steps, tsc-safe plant, never open the wizard before set_fetch, stage screens' vocabulary
metadata:
  type: feedback
---

**Client:** `support/mcp-client.ts` (`mcpClient(await mcpSiteUrl(page), key)`, over Node `fetch`: Playwright's request API prints the key into the reports on a timeout, `mcpSiteUrl(page)`,
`initialize()`, `call`, `toolError`, `toolNames`, `post(body, { anonymous })`). Both
MCP specs use it; never re-inline post/rpc/call.

**A refused tool call may carry no `Mcp-Session-Id`.** The server opens the caller's
Convex session lazily (`ctx.convex()`), so a call the SDK's zod schema refuses (a bad
enum value) answers 200, `isError: true`, `"Input validation error: ..."` and no
session header. `toolError` passes `refusable` so the echo may be absent (one that is
present must still match). A thrown refusal inside `run` is the constant
`"NeonBinder could not run this tool..."` text and does echo the session.

**Polling `set_setup`:** one MCP call is about 0.5 s end to end (key check plus the
query), so poll every 250 ms; a 1 s interval plus a call cut at the deadline missed a
build that was done by 5.7 s. The server builds checklist rows one at a time
(about 2.7–3.0 s each with no marketplace ids), so poll one row at a time, each its own
7 s step (the `followParallelBuild` precedent), not the whole set in one 7 s. For the
fetch, read `fetch.driver.asks` first and wait for `asks + 1` settled, so a no-op
`set_fetch` goes red.

**Plant in `convex/mcp/registry.ts`:** a bare `throw` before code makes the rest
unreachable and `convex dev --once` fails tsc (`picked` possibly null, never-typed),
so the plant phase errors (exit 2) before any spec runs. Use
`if (setId) throw new Error("PLANTED...")`. Expect regex `set_build: NeonBinder could
not run this tool`.

**A slow row with healthy child calls is the action sitting idle.** One red had row 1
at 7.47 s against 2.9 s green: the candidate watch's 1 s poll read came 2.85 s after
the last, and `resolveEntities` started about 2 s after the fence was met, with every
child call at 25–360 ms. Report it as measured (see
[[action-stall-between-child-calls]]); never widen the budget.

**NEO-941 (stages before Build over the MCP, `mcp-set-setup-from-checklist-text-to-build`):**
- **Do not open the wizard before the MCP calls.** Opening it on the Checklist step and leaving races
  the wizard's enter(): some runs it begins the run and ask 0, some it never lands, so a fetch
  precondition flips between runs. Leave it closed and read the steps afterwards by their address,
  `/catalog/set-builder/set-up?set=<id>&step=<key>` (keys: checklist, fetch, base, inserts,
  parallels, group, attributes, build). With no run, set_setup reads `hasRun: false`, driver
  `{ listsState: "running", asks: 0, settledAsk: -1 }`; the first set_fetch is ask 0 (settles at 0/0).
  set_base_map answers `fetchStarted: true` and that ask settles at asks + 1.
- A Base linked only to checklist sections stays `mapped: false` (rail "Map Base, not done"); the
  Map Base screen still shows `option "Checklist base section: BASE CARDS"` aria-selected.
- Reconcile over checklist only: options `kind: "open"`, `dialog.pending.checklist` carries the
  sections with handles; `PROMOTE_SOLO_MANY { source: "checklist", handles }` saves them. Names:
  STARS -> "Stars", BASE CARDS RED (base-child) -> "Base Cards Red" (not "Red").
- Group Parallels screen: group "Group Parallels" > region "Inserts" > group "Top-level inserts" >
  group "<insert>"; region "Parallels by insert" > group 'Parallels of "<insert>"' > group "<child>"
  (checkbox "Select <child>", "2 cards"). A grouped insert leaves Reconcile Inserts' Ready list.
- Rail marks for Group Parallels and Attributes read "not done" unless the admin passed them in the
  page; only checklist, inserts, parallels, build (and a marketplace-mapped base) are data marks.

**NEO-941 BSC-linked fixture (`mcp-set-setup-maps-base-and-reconciles-bsc-sets`, 2026 Topps Now):**
- `fetch.driver` settles (settledAsk = asks) BEFORE the card-list lines finish: poll the driver AND
  `fetch.lines.every(status === "ok")`. Base lines carry no `label`.
- The Variant Types sync gives the Base BSC's `base` variant slot, so the Base reads `mapped: true`
  before any Map Base; `set_base_options` still offers the set listing (`isSetListing`, current
  false). Every recorded Base on the fake has ONE BSC candidate (base facet lists no variant names):
  a "different BSC handle" refusal is unreachable live.
- After the listing is linked the Base's BSC reads send `variant=[base, <set slug>]`: a new shape the
  fake needed recording (`fake-bsc.sh record <deployment>- --yes --max N`, background, kill the node
  child after).
- Production's Set Builder opens "Select Base Set" on every Base with no SportLots slot (so every
  Base while SL is paused): read the link there (options aria-selected), then Cancel.
- Reconcile Inserts' Pending (N) counts a base-child checklist section the column hides
  ("Checklist (0 of 1)"); the MCP's `pending.checklist` leaves it out.
- Group: a `parentRowId: null` drop is per save; the Group screen re-derives the suggestion
  ("<row> Suggested", "1 promotion"). A 1-card insert placed under a 2-card insert builds 2 cards
  (copies of the source; a name-paired line keeps its own number).
- Plants in convex/lib: `if (props) throw` narrows the rest to never and tsc fails the push; use
  `if (Date.now() > 0) throw`. `baseSetPicks` is server-only (BaseSetPicker keeps its own copy) and the
  checklist-step drop spec drops PNG/CSV only; plant those against an MCP spec and a PDF spec.

**NEO-1115 (row added after the build, linkRemaining, variant type, leagues):**
- An insert with no parallel shows NO Parallels column, so a parallel cannot be "+ Custom"ed there. Add
  an insert by hand, then `set_group_save` placements under the source insert: it builds as a copy.
- Proof that built rows were not rebuilt: delete one built card by hand first (the checklist still holds
  it, so a rebuild brings it back), then compare `set_cards` whole, before and after `set_build`. A plant
  that requeues built rows reds exactly there; job counts alone stay green.
- `linkRemaining` on a set with no marketplace id answers "This set has no cards left to link."; the
  "Run set_fetch first" refusal needs a real set with a part whose cards hold no ref. A linked part beside
  an unlinked one needs a real set with Base plus an insert, and the small recorded ones all have an owner.
- A hand-made set has no fetch lines: compact's `lineCounts` is all zero and `lines` is `[]`.
- `set_variant_type_add` titles the type "Parallels"/"Inserts" (a hand-made one is usually "Parallel").
- A Baseball set's `leagues` start as Major League Baseball; `league_list` rows carry `sportId` (NCAA may
  exist in several sports: match the born league's).

**Why:** NEO-940, NEO-941, 2026-12-23. **How to apply:** any spec driving `/mcp` tools that
poll server work. Related: [[patterns-e2e-run-tool-in-practice]], [[reference-planted-break-on-convex-code]].
