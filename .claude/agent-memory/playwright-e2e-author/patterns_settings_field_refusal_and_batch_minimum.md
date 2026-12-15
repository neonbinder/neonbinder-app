---
name: settings-field-refusal-and-batch-minimum
description: NEO-831 sticker minimum and caption override specs - refusal by accessible description, Back to a goto'd page, one reason per left-out card, a red leaves the setting behind
metadata:
  type: feedback
---

Patterns from extending the NEO-831 batch sticker specs (Settings -> Price stickers minimum, dealer caption override).

- **Prove a field's refusal or note by `toHaveAccessibleDescription`**, not by text: these fields also mount an
  sr-only live copy of the same words, so `getByText` finds two (and sr-only counts as visible). Pair with
  `aria-invalid` true, and after Escape `not.toHaveAttribute("aria-invalid", "true")`.
- **"Stored unchanged" after a refused Enter**: Escape puts back the *stored* value, and a later print/read of
  that value is the hard proof; no reload needed.
- **Leaving a page to change a setting, then coming back**: `page.goto(settings)` then `page.goBack()` reloads
  the earlier URL (and clears a stubbed print's stuck "Printing..." dialog). Local `useState` filters (the
  checklist's "Show" chip) are lost: click the chip again and assert `toBeChecked`.
- **A left-out list gives each card one reason**: raising the minimum moves a card that was "Caption too long"
  under the minimum line too (the minimum is asked first). Work out every card's price against the new minimum
  before writing the expected array.
- **A spec that saves a per-user setting mid-body and goes red locally leaves it saved** (the NEO-592 failure
  reset is off locally): the next run reads a different screen. Rerun with `--fresh`, and run plants with
  `PW_FAILURE_RESET=1`.
- Count a minted draft's length with an `expect(...).toHaveLength(n)` line beside it: an off-by-one fixture
  shows up as that line's red, not as a product finding.

**Why:** each of these cost a run on NEO-831.
**How to apply:** any settings-field spec with Enter/Escape and a refusal, or a print/listing spec whose left-out
reasons depend on a setting. Related: [[sr-only-counts-as-visible-and-caret-proof]], [[e2e-run-tool-in-practice]].
