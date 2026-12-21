---
name: widening-a-name-reader-keeps-team-judgement-on-the-old-text
description: When a trailing-token reader gains tokens, a "not a person" test that keyed on one of them ("Mets TC") flips; judge on the text the old reader left
metadata:
  type: reference
---

Widening the end-of-name reader (the 12 card-type letters joined the tag set) makes "Mets TC" read as the name "Mets", a person: the parser's `isNotAPerson` shape `\bTC$` needed the letters still on. Fix pattern: take the whole run for the name and codes, but judge "not a person" on the text the OLD set would have left (`withoutCardTypeLetters`), re-attaching only the tail up to the first name separator and trimming as `splitNames` does (trailing comma otherwise breaks `\bTC$`). The corpus and golden snapshots catch most of it; a bundle-both-trees diff (esbuild `--packages=external`, symlink node_modules next to the bundles, `git archive origin/main` for the other tree) catches the rest.

Also: a test that builds a set with `STARTING_TAGS.filter((c) => c !== "HC")` silently filters nothing once the starting tags are records; filter on `.token`.
