---
name: copy-down-from-parent-checks
description: Checks for any "copy/apply to cards" or cascade-down button in the Set Builder — child overrides wiped from a parent, stale result notes, container rows in ledgers, catching Stop
metadata:
  type: feedback
---

When a row's attributes can be pushed down to the cards and rows beneath it (NEO-773 Copy to Cards):

- **Set a child-specific value first, then copy from the parent.** Rows are born with stored defaults (e.g. Card Thickness 20), so a parent's "set" value always exists and the copy replaces the child's deliberate value (130pt patch relics went back to 20). The confirm said only "these attributes" and counted cards, not the rows below. Ask whether the confirm should name the values and the rows whose own values change.
- **Result notes go stale.** "Every card already matched" stayed under the button after an attribute was edited. Edit a field after every result line and re-read it.
- **"matched" is reserved vocabulary** in NB (Match Cards pairing); a copy result saying "matched" reads as a pairing claim.
- **Container rows show up in ledgers** as "Insert — no cards yet", which reads as "this insert has no cards".
- **Stop is hard to catch by hand** on a small hand-made set: the run finishes in under a second. Focus parks on the ledger, so `Enter Tab Enter` in one key action is the fastest try; with fewer than ~10 checklists it still loses. Say Stop was not exercised live rather than claim it works.

**Why:** dealers set thickness per insert (patch, booklet, 130pt+) for shipping weight; a parent-level copy for an unrelated field silently undoes it.

**How to apply:** any bulk-apply/cascade feature review. Related: [[derived-value-survival-is-order-dependent]], [[rebuild-and-copy-features-checklist]].
