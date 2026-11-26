---
name: raw-external-json-cache-in-chunks
description: Storing a raw marketplace response for replay — JSON text chunks (not Convex values), UTF-16 slice size that stays under 1 MiB, generation-stamped chunks, and the five pins every new selector-keyed cache table trips
metadata:
  type: reference
---

Pattern settled in the NEO-681 plan (marketplace fetch cache) for keeping a
marketplace's raw answer so later calls replay it byte-identical.

- **Store JSON text, not Convex values.** The marketplace's keys are not ours
  (Convex refuses field names starting with `$` or `_`, and a raw row is
  untyped), so the value is `json: v.string()` slices of `JSON.stringify(raw)`.
  `JSON.stringify` escapes lone surrogates, so the only slicing rule is: never
  cut between a high and a low surrogate.
- **Slice by UTF-16 units, cap by the worst byte case.** 256 Ki units is at most
  768 KiB UTF-8 (3 bytes per unit worst), safely under the 1 MiB document cap.
  Read and write pages of 8 such chunks stay under 6 MiB worst case, well inside
  the 16 MiB transaction/args/return limits; the same 8 is the purge page (a
  delete needs the doc read). Cap the entry by chunk count (64 = 16 Mi units);
  over it, do not store, record `skippedOverCap`, serve live.
- **Generation-stamp the chunks** (`[cacheId, generation, seq]`). Begin bumps the
  header's generation; chunk writes and finish refuse a stale generation; readers
  read only the header's generation and treat a change mid-read as a miss; purge
  deletes `lt(generation, current)`. This makes a crashed or raced writer harmless
  without deleting old chunks inside begin (which could be a 16 MiB read).
- **Key length.** Cap the canonical key (4,096 chars) and make "over the cap"
  mean "not cached, production path", so the cap can never change behaviour.
- **The call domain belongs IN the key** (side, kind, domain, request in one
  sorted-key envelope), not only in a stored column. On a deployment wired to
  the fake BSC the gate key is per test user (`ns:<namespace>`), so the same
  request answers differently per user; a key without the domain replays one
  user's answer to another. Kind too, when the index does not carry it.
- **Reset wiring for a header + chunks family:** one batch, one summed count
  key — chunks first at the byte-sized page (return `hasMore: true` whenever
  chunks were deleted), then one row page filled across headers, child rows,
  parents. Each extra page adds a pass to the zero-budget pass-cap test (30).

**How to apply:** any cache or snapshot table holding a `selectorOptions` id
must also wire the pins in [[transient-side-table-checklist]] in the SAME commit
as the schema (wipe graph, `SELECTOR_DEPENDANT_TABLES`, reset batch + counts +
DEPENDANTS list), or the first commit is red. The chunk table, holding only its
header's id, needs none of them (like `publishedChecklistChunks`), but the reset
must drain it before its headers.
Related: [[character-caps-are-not-byte-caps]], [[edit-counter-allocates-write-once-versions]].
