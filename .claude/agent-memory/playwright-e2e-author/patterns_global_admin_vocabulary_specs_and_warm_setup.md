---
name: patterns-global-admin-vocabulary-specs-and-warm-setup
description: Specs on a global admin vocabulary table (caption words), the hub tile heading trap, and e2e-run's setup red on a deployment it did not seed
metadata:
  type: reference
---

- **Admin hub tiles carry the same h2 as the screen they open.** "Heading visible" after clicking a tile is vacuous, and "heading hidden" after Back is always red. Gate on something only the screen has (a region, a list).
- **Focus after a remove goes to the row that took its place**, by index, in a list other workers write to. Give both rows one token prefix that sorts before any other spec's, so nothing lands between or before them.
- **A sticker caption on a card with no team is readable in the Tidy Up walk without changing it**: Skip and Save for later write nothing; any answer rebuilds the caption.
- **`e2e-run` re-runs `setup` when it has no seed record of its own.** On a deployment seeded and set up by another route, setup reds at the cold Manufacturers check: it passes once per seed. It is not the branch. Use the manual `--no-deps` recipe, or `e2e-run seed` first; `run --push` still pushes before that red.
