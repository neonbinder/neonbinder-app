---
name: patterns-trait-chip-specs-neo693
description: Card drawer trait-chip specs (NEO-693) - Base-kind fixture, title budget, toast suffix, title save before reload, typecheck-safe convex plant, chip-only cut proof (NEO-746)
metadata:
  type: project
---

Patterns from the NEO-693 card drawer chip specs (`card-trait-chips-drive-title-and-reveal-fields`, `card-autograph-format-appears-with-au-and-saves`).

- **"No Base on a variation" needs a card ON the Base type.** An insert *named* "Base" (the `Insert` › `Base` default of `addCustomCard`/`drillToCustom`) is not the Base kind, so its title keeps "Base" even on a variation. Only a card sitting directly on the `Base` variant type is flagged `base`. Fixture: `drillToCustom(set)`, then `selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" })`, then `addCardViaForm`.
- **Keep fixture words short or chip words get cut.** At 80 characters the builder drops AUTO, Variation and so on into "Left out to fit". A custom sport ("E2E Test Sport N"), an `ATTEMPT_ID` card number and a minted card name used up the budget. Use real Baseball ancestors, a per-attempt set (so card `#1` is unique) and a short constant card name.
- **The drawer's save line can gain ". Description rebuilt".** For 10 s after Regenerate, any description change is appended to the current toast. A toggle soon after a Regenerate can read "Saved Attributes. ... . Description rebuilt", so match `^<text>(\. Description rebuilt)?$`. The toast clears after 6 s. Same for a drawer field cleared or saved soon after a Regenerate ("Cleared Print run (not numbered). Description rebuilt", NEO-714): tightening a substring notice to `exact: true` or `/^X$/` breaks on the appended clause; tighten with the optional suffix instead. A screencast frame in the trace shows the real toast when the ARIA snapshot (taken after it clears) does not.
- **Regenerate stores the title.** Wait for "Saved Card title" before a reload, or the reload reads the old stored title.
- **Planting in convex/:** a bare `throw` at the top of a function fails the push's typecheck (unreachable code). Use `if (Date.now() > 0) throw ...`. A throw in a shared lib such as `cardTraits` takes down set-builder queries ("An error occurred"), so the planted red lands at the drill, not at the chip assertion. A frontend gate plant (for example `traits.autograph &&`) needs no push and reds at the exact assertion.
- **Parallel authors in one worktree:** pass your own `--output` dir to `npx playwright test`, because the default `test-results` is wiped at the start of each run.
- **A chip cut that only drops the chip leaves the born title unchanged (NEO-746).** A card born without Case Hit/SP/RC and regenerated with the chip on, where the chip is the one cut, has the same text as at birth, so `toHaveValue` alone cannot tell Regenerate ran. Wait for the chip's item in the "Title built from" list (the live preview has the trait) before pressing Regenerate; then the value, the one pill and the mark's missing "listing title was cut short" reason are the proof. Plant the old order by moving the step past the Tidy Up line (`caseHit: 23.5`), checked offline first with tsx.
