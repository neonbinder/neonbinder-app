---
name: derived-text-generator-reuses-title-private-helpers-by-export
description: A new short-text generator beside the listing title (sticker caption) ports the title's pieces by adding one additive export to generateListing.ts, never by copying its private helpers
metadata:
  type: reference
---

`convex/features/generateListing.ts` keeps `titleNaming`, `withoutSuffixes`
and the number/print-run tokens private. A sibling generator (NEO-831
`convex/lib/stickerCaption.ts`) gets people/last names through one new
export (`titleSurnames`) placed next to `titleSubjectParts`, and the rest from
already-exported `brandedSetName` / `unnumberedPrintRunText`. Title tests stay
untouched because nothing in a title path calls the new export.

Fit-and-drop loops: check "# alone" before every drop and again at the piece
floor; probe real outputs with a throwaway `zz*.test.ts` (delete it) before
pinning literals, and never write ternary expectations in the final test.
Plain `.ts` is not linted here (baseline "File ignored" warning).
