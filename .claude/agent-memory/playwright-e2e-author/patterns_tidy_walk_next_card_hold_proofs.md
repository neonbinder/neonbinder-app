---
name: tidy-walk-next-card-hold-proofs
description: Which Tidy Up next-card holds (NEO-694 pickHold) an E2E can prove, and why a pasted-checklist re-sync cannot reproduce the folded-duplicate pending name
metadata:
  type: project
---

NEO-694's next-card pick holds off a card that "Apply to all" is resolving ("resolving") or whose waiting names were not checked since the walk's last write ("check").

- **"resolving" is not reachable locally.** Apply to all is a Convex *action*; on a small hand-made set its mutation pages reach the walk's live rows before the action resolves, so Enter right after "Linked N more cards." lands correctly even with `holdFor` forced to null (tried with 3 and 40 cards: plant stayed green).
- **"check" is deterministic.** Answer a name with "Add as new player" on card A, then Enter at once (no Apply to all), with card B printing the same name next: B's name is now a lone match, the hold runs `linkOnOpen` on B first and B drops out. With holds off, B opens already resolved (Jason's symptom). Assert the card after B, and `/^#B · /` toHaveCount(0).
- **Focus is the Enter gate:** after Apply to all, focus sits on the aria-disabled Apply button (it owns Enter) until the action resolves and `answered()` moves focus to Save & next; wait `toBeFocused()` on Save & next before `keyboard.press("Enter")`.
- **Re-sync review:** a spelling-only change (accents) is a pre-ticked "Formatting only" row, so "Skip reviewing changes and continue" asks a "N selections not applied — skip anyway?" confirm ("Skip anyway").
- **The folded-duplicate pending name (Zéphyr vs Zephyr) does not reproduce through a pasted checklist re-sync**, even with two players answering to the plain spelling and both the commit merge fix and the open-pass drop planted out: the commit settles the name itself. It came from a marketplace re-sync; a UI proof needs that path.

**Why:** a plant that stays green means the spec is not proving the hold; know which leg is provable before promising one.
**How to apply:** for any walk "never opens a resolved card" spec, include the answer-then-Enter leg and plant `holdFor` → null; see [[tidy-walk-open-pass-and-second-tab-data]].
