---
name: tidy-count-vs-walk-checks
description: Set Up row "N cards left" counts pink only while its Tidy Up walk opens pink AND blue (blue re-shows every open); how to check row-count vs walk agreement fast
metadata:
  type: reference
---

Set Up Build ledger (NEO-681/NEO-906): a row's "N cards left" is pink cards only; the row's
Tidy Up button and Tidy Up All open a walk of pink + blue cards (title cut, caption over 15,
caption that is only "#3"). Blue never clears on Save & next (attention reads live data), so a
row reading "1 card left" can open on an already-walked blue card first. Compare row count to
the walk's PINK cards, not its length; the progress bar has no visible "n of m".

- The count drops the moment an answer writes (Add as new player, No team on this card),
  before Save & next. Check the ledger text behind the dialog via DOM textContent.
- Fast fixture: Baseball > 2024 > + Custom brand > + Custom set > paste BASE list > + Custom
  "Base" (+ "Insert" for a 2nd row) > "Set up this set" > Next x4 / Keep all / Build. Unknown
  names and a teamless row make pink; real names and "A / B" two-player lines auto-link.
- Scripted walks must not click "Add as new player" blindly: a misspelt real name
  ("Mookie Bets") then becomes a junk person and the near-match offer goes unchecked.

Related: [[exploratory_pass_driving_recipe]], [[exploratory-pass-driver-quirks]]
