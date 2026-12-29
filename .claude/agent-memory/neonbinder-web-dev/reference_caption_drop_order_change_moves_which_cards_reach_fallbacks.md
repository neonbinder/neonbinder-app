---
name: caption-drop-order-change-moves-which-cards-reach-fallbacks
description: Changing the sticker caption's drop or refill rule moves captions in tests and E2E specs far from the edit; read born captions, do not work them out by hand
metadata:
  type: reference
---

`stickerCaption.ts` drops pieces and puts back what fits (NEO-1056). When the
2-piece floor is over 20: with number + print run it drops the number and
refills (needs 2 pieces), else the fallbacks run, and those are refilled too
(so a short number-only caption usually gets the year or set back; "#NNO" is
left alone). A number over 20 on its own (no fallback fits) goes the same way,
print run or not. A "number outlasts X" rule needs that exit for a number that
can never fit, or cards main prints turn pink. `isGeneratedStickerCaption` is the one "was this generated or
typed" test (both rules, with and without the print run).

The year and set come back only when the "#" can stay; name and levels may
cost it. The drops themselves may still give up the "#" to keep the year or set,
so "a year never sits beside a bare number" is not a true invariant.

**Why:** NEO-1056 changed the rule four times and each step moved another batch
of unit tests and specs, ones about caption words, short names, print runs,
career tiles and sticker prints that never mention the order. Refill puts the
year back on ordinary short cards (a hand-made 2024 set's "Base #1" becomes
"2024 Base #1"; "Base #1 Ace" stays without it, since "2024 Base #1 Ace" is 16). One spec expectation worked out by hand was wrong: a
quick-added card's "Card name" is a subject, kept whole, never cut to a surname.

**How to apply:** keep the old rule exported beside the new one and compare it
with `git show origin/main:` of the module over a generated set (count cards
non-pink on main, pink on the branch; the card-name input is `subjectName`, and
a generator passing `cardName` is silently nameless). For specs, read
the born caption from a throwaway `convex/*.test.ts` that builds the chain with
`addCustomSelectorOption` + `addCustomCard` (delete it after); vary
ATTEMPT_TOKEN length (7 to 12). E2E resets empty the `captionWords` table, so
no word is droppable there unless the spec adds it. Grepping specs for
"caption" also misses `printed.captions.filter(...)`. A fallback fixture needs
a floor over 20; with a print run it gets there only when no level or name fits
beside the print run alone, so the "all levels + number" steps are all but
unreachable.
